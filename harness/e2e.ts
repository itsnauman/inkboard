// End-to-end check of the built extension, loaded unpacked into Chrome for
// Testing and driven as a reader would drive it: toolbar button on a PDF tab,
// key entered in Settings, pages read, a move clicked, a piece dragged, a bad
// key, whole-book reading, and the scanned sample opened from a file.
//
//   npm run e2e                                   (builds first)
//   SCREENSHOTS=harness/out/screenshots npm run e2e  (saves the Capablanca test screenshots)
//
// The books are the public-domain samples in tests/fixtures/books. It makes real
// model calls (a dozen pages, roughly 10-20 cents) with OPEN_ROUTER_KEY from .env.
// Chrome for Testing is expected under harness/out/chrome:
//   npx @puppeteer/browsers install chrome@stable --path harness/out/chrome

import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import puppeteer, { type Page } from 'puppeteer-core';
import { BOOKS } from './pdf.ts';

const KEY = process.env.OPEN_ROUTER_KEY;
if (!KEY) throw new Error('OPEN_ROUTER_KEY is not set (expected in .env)');
if (!existsSync('dist/manifest.json')) throw new Error('dist/ is missing: run `npm run build` first');

function findChrome(dir: string): string {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === 'Google Chrome for Testing' && statSync(full).isFile()) return full;
    if (statSync(full).isDirectory()) {
      try {
        return findChrome(full);
      } catch {
        // keep looking in the next directory
      }
    }
  }
  throw new Error(`Chrome for Testing not found under ${dir}`);
}

const results: { step: string; ok: boolean; detail: string }[] = [];
function record(step: string, ok: boolean, detail = ''): void {
  results.push({ step, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? `  (${detail})` : ''}`);
}
async function check(step: string, run: () => Promise<string | void>): Promise<boolean> {
  try {
    record(step, true, (await run()) ?? '');
    return true;
  } catch (e) {
    record(step, false, e instanceof Error ? e.message.split('\n')[0]! : String(e));
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where to save screenshots for the README, if anywhere. */
const SHOTS = process.env.SCREENSHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** Serve the sample PDFs like an ordinary website would: no CORS headers. */
function servePdfs(): Promise<{ url: (book: string) => string; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const book = decodeURIComponent((req.url ?? '').slice(1)).replace(/\.pdf$/, '');
      const file = BOOKS[book];
      if (!file) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': statSync(file).size });
      createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolve({ url: (book) => `http://127.0.0.1:${port}/${book}.pdf`, close: () => server.close() });
    });
  });
}

async function goToPage(page: Page, n: number): Promise<void> {
  await page.click('#page-number', { count: 3 });
  await page.keyboard.type(String(n));
  await page.keyboard.press('Enter');
}

/** Wait until page `n` has been read (its chip no longer says it is working). Returns the chip text and mark counts. */
async function waitForPageRead(page: Page, n: number, timeoutMs = 150_000): Promise<{ chip: string; moves: number; plans: number; diagrams: number; unresolved: number }> {
  const handle = await page.waitForFunction(
    (pageNumber) => {
      const div = document.querySelector(`.page[data-page-number="${pageNumber}"]`);
      const chip = div?.querySelector('.ink-chip')?.textContent ?? '';
      const count = (kind: string) => div?.querySelectorAll(`.ink-${kind}`).length ?? 0;
      const done = (chip !== '' && !chip.includes('…')) || (chip === '' && count('move') > 0);
      return done ? { chip, moves: count('move'), plans: count('plan'), diagrams: count('diagram'), unresolved: count('unresolved') } : false;
    },
    { timeout: timeoutMs, polling: 1000 },
    n,
  ).catch(async (e: unknown) => {
    // Say what the page showed when time ran out.
    const state = await page.evaluate((pageNumber) => ({
      chip: document.querySelector(`.page[data-page-number="${pageNumber}"] .ink-chip`)?.textContent ?? '(no chip)',
      rendered: !!document.querySelector(`.page[data-page-number="${pageNumber}"] canvas`),
      status: document.querySelector('#status')?.textContent ?? '',
      visible: document.visibilityState,
      current: (document.querySelector('#page-number') as HTMLInputElement | null)?.value,
      chips: [...document.querySelectorAll('.page')]
        .map((p) => `${p.getAttribute('data-page-number')}:${p.querySelector('.ink-chip')?.textContent ?? ''}`)
        .filter((c) => !c.endsWith(':'))
        .join(' '),
    }), n);
    throw new Error(`${e instanceof Error ? e.message.split('\n')[0] : e}; page ${n}: ${JSON.stringify(state)}`);
  });
  return (await handle.jsonValue()) as { chip: string; moves: number; plans: number; diagrams: number; unresolved: number };
}

async function setKey(page: Page, key: string): Promise<void> {
  await page.click('#open-settings');
  await page.waitForSelector('#settings[open]');
  await page.$eval('#set-key', (el) => (el as HTMLInputElement).select());
  await page.type('#set-key', key);
  await page.click('#set-save');
  await page.waitForSelector('#settings[open]', { hidden: true });
}

const statusText = (page: Page) => page.$eval('#status', (el) => el.textContent ?? '');

async function main(): Promise<void> {
  const pdfs = await servePdfs();
  const browser = await puppeteer.launch({
    executablePath: findChrome('harness/out/chrome'),
    headless: true,
    enableExtensions: [path.resolve('dist')],
    defaultViewport: { width: 1440, height: 900, deviceScaleFactor: SHOTS ? 2 : 1 },
  });

  try {
    // The browser registers the extension a moment after it starts.
    const find = async () => [...(await browser.extensions()).values()].find((e) => e.name === 'Inkboard');
    let extension = await find();
    for (let i = 0; !extension && i < 20; i++) {
      await sleep(500);
      extension = await find();
    }
    if (!extension) throw new Error('the extension did not load');
    // The toolbar click is only heard once the service worker has registered its listeners.
    await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().includes(extension.id), { timeout: 15_000 });
    record('extension loads unpacked', true, `id ${extension.id}`);

    // --- A. toolbar button on a tab showing a PDF --------------------------------------
    const pdfTab = await browser.newPage();
    await pdfTab.goto(pdfs.url('games'), { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    // Going from Chrome's PDF viewer to an extension page can move the tab to a new target, which
    // leaves pdfTab pointing at nothing; the reader is found by its address instead.
    let page = pdfTab;
    await check('toolbar button downloads the PDF and opens the reader', async () => {
      await pdfTab.triggerExtensionAction(extension);
      const reader = await browser
        .waitForTarget((t) => t.type() === 'page' && t.url().includes('reader.html?'), { timeout: 30_000 })
        .catch(() => {
          throw new Error(`reader did not open; tab is at ${pdfTab.url().slice(0, 120)}`);
        });
      page = (await reader.page())!;
      page.on('pageerror', (e) => console.log(`  page error: ${e instanceof Error ? e.message : e}`));
      if (!page.url().includes('book=')) {
        // The reader is explaining a failed download.
        const notice = await page.$eval('#notice', (el) => el.textContent).catch(() => '');
        throw new Error(`reader did not open the book: ${page.url().slice(0, 120)} | notice: ${notice}`);
      }
      await page.waitForFunction(() => document.querySelectorAll('.pdfViewer .page').length >= 15, { timeout: 30_000 });
      return `${await page.$eval('#page-count', (el) => el.textContent)} pages, ${page.url().slice(0, 60)}…`;
    });

    await check('with no key, the reader says so and reads nothing', async () => {
      await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'No API key set', { timeout: 15_000 });
    });

    // --- B. key through the Settings dialog, kept in extension storage ---------------------
    await check('key entered in Settings is stored in chrome.storage.local and survives a reload', async () => {
      await setKey(page, KEY!);
      // Saving happens just after the dialog closes; give it a moment.
      let stored = false;
      for (let i = 0; i < 20 && !stored; i++) {
        await sleep(100);
        stored = await page.evaluate(async () => {
          const all = await chrome.storage.local.get('inkboard.settings');
          return Boolean((all['inkboard.settings'] as { apiKey?: string } | undefined)?.apiKey);
        });
      }
      if (!stored) throw new Error('key not found in chrome.storage.local');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelectorAll('.pdfViewer .page').length >= 15, { timeout: 30_000 });
      await sleep(1500);
      if ((await statusText(page)) === 'No API key set') throw new Error('key lost on reload');
    });

    // --- C. pages are read and highlighted --------------------------------------------------
    // Page 4 is the end of Game 1 (Marshall - Capablanca), with a diagram after 16...Nd7.
    const GAME_PAGE = 4;
    await goToPage(page, GAME_PAGE);
    let read = { chip: '', moves: 0, plans: 0, diagrams: 0, unresolved: 0 };
    await check('a page with moves and diagrams is read and highlighted (text-layer book)', async () => {
      read = await waitForPageRead(page, GAME_PAGE);
      // The earlier pages of the game are fetched for context, which can change this page's result; give that time to land.
      await sleep(25_000);
      read = await waitForPageRead(page, GAME_PAGE);
      if (read.moves < 15) throw new Error(`only ${read.moves} moves highlighted (chip "${read.chip}")`);
      return `chip "${read.chip}", ${read.moves} moves, ${read.plans} ideas, ${read.diagrams} diagrams, ${read.unresolved} unplaced; ${await statusText(page)}`;
    });

    // --- D. the board, the engine, stepping, dragging ----------------------------------------
    const boardOpened = await check('clicking a move opens the board at that position', async () => {
      const title = await page.evaluate((n) => {
        const mark = [...document.querySelectorAll<HTMLElement>(`.page[data-page-number="${n}"] .ink-move`)].find((m) => m.title.endsWith('17.Bf5 Rfc8'));
        if (!mark) return null;
        mark.scrollIntoView({ block: 'center' });
        mark.click();
        return mark.title;
      }, GAME_PAGE);
      if (!title) throw new Error(`the move "17...Rfc8" is not highlighted on page ${GAME_PAGE}`);
      await page.waitForSelector('.ib-window:not([hidden]) .ib-current', { timeout: 5000 });
      const current = await page.$eval('.ib-current', (el) => el.textContent);
      const pieces = await page.$$eval('.ib-window cg-board piece', (els) => els.length);
      if (current !== 'Rfc8') throw new Error(`strip shows "${current}" as current`);
      return `current "${current}", ${pieces} pieces on the board`;
    });

    if (boardOpened) {
      await check('the engine evaluates the position (Stockfish under the extension\'s content security policy)', async () => {
        await page.waitForFunction(() => /depth \d+/.test(document.querySelector('.ib-engine')?.textContent ?? ''), { timeout: 30_000 });
        await sleep(2500);
        await shot(page, 'board');
        return (await page.$eval('.ib-engine', (el) => el.textContent)) ?? '';
      });

      await check('arrow keys step through the line and the page highlight follows', async () => {
        await page.keyboard.press('ArrowRight');
        await sleep(400);
        const state = await page.evaluate(() => ({
          current: document.querySelector('.ib-current')?.textContent,
          active: document.querySelector<HTMLElement>('.ink-active')?.title,
        }));
        if (state.current !== '18.Bxd7' || !state.active?.endsWith('18.Bxd7')) throw new Error(JSON.stringify(state));
        return `current "${state.current}", highlighted "${state.active}"`;
      });

      await check('dragging a piece with the mouse starts a line of the reader\'s own, and Esc returns to the book', async () => {
        // After 18.Bxd7 it is Black to move; drag the h7 pawn to h6, which is not the book move.
        const square = async (name: string) => {
          const box = await (await page.$('.ib-window cg-board'))!.boundingBox();
          const file = name.charCodeAt(0) - 97;
          const rank = Number(name[1]);
          return { x: box!.x + ((file + 0.5) * box!.width) / 8, y: box!.y + ((8 - rank + 0.5) * box!.height) / 8 };
        };
        const from = await square('h7');
        const to = await square('h6');
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
        await page.mouse.move(to.x, to.y, { steps: 4 });
        await page.mouse.up();
        await sleep(500);
        const exploring = await page.evaluate(() => ({
          title: document.querySelector('.ib-title')?.textContent ?? '',
          own: [...document.querySelectorAll('.ib-own')].map((el) => el.textContent),
        }));
        if (!exploring.title.startsWith('Your moves') || exploring.own.join() !== '18...h6') throw new Error(JSON.stringify(exploring));
        await shot(page, 'exploring');
        await page.keyboard.press('Escape');
        await sleep(300);
        const back = await page.evaluate(() => ({
          title: document.querySelector('.ib-title')?.textContent ?? '',
          current: document.querySelector('.ib-current')?.textContent,
          open: !document.querySelector<HTMLElement>('.ib-window')!.hidden,
        }));
        if (!back.open || back.current !== '18.Bxd7' || back.title.startsWith('Your moves')) throw new Error(JSON.stringify(back));
        return `own move ${exploring.own.join(' ')}; back at "${back.current}"`;
      });
      await page.keyboard.press('Escape');
    }

    // --- E. a bad key ---------------------------------------------------------------------------
    await check('a rejected key is reported in the toolbar and stops further requests', async () => {
      await setKey(page, 'sk-or-v1-this-key-does-not-exist');
      await goToPage(page, 13); // not read yet
      await page.waitForFunction(() => /rejected the API key/.test(document.querySelector('#status')?.textContent ?? ''), { timeout: 60_000 });
      const status = await statusText(page);
      await setKey(page, KEY!);
      // Requests sent with the bad key may still be failing; they must not bring the block back.
      await sleep(8000);
      const after = await statusText(page);
      if (/rejected/.test(after)) throw new Error(`block still shown after fixing the key: "${after}"`);
      return `"${status}", then with the key fixed: "${after}"`;
    });

    // --- F. whole-book reading: estimate, start, pause -------------------------------------------
    await check('"Read whole book" shows a cost estimate, starts reading in the background, and pauses', async () => {
      await page.click('#options');
      await page.waitForSelector('#read-all', { visible: true, timeout: 5000 });
      await page.click('#read-all');
      await page.waitForSelector('#whole-book[open]');
      const estimate = (await page.$eval('#whole-book-estimate', (el) => el.textContent)) ?? '';
      if (!/pages are left/.test(estimate)) throw new Error(`estimate text: ${estimate}`);
      await page.click('#whole-book-start');
      await page.waitForFunction(() => document.querySelector('#status')?.textContent?.startsWith('Reading the whole book'), { timeout: 5000 });
      const before = await statusText(page);
      await sleep(12_000);
      await page.click('#options');
      await page.waitForSelector('#read-all', { visible: true, timeout: 5000 });
      await page.click('#read-all'); // now labelled "Pause"
      await sleep(500);
      const after = await statusText(page);
      if (after.startsWith('Reading the whole book')) throw new Error('still reading after Pause');
      const label = await page.$eval('#read-all', (el) => el.textContent);
      return `estimate: "${estimate}" | ${before} -> ${after} | button now "${label}"`;
    });

    // --- G. the scanned sample, opened from a file -------------------------------------------------
    const scanned = await browser.newPage();
    scanned.on('pageerror', (e) => console.log(`  page error: ${e instanceof Error ? e.message : e}`));
    await scanned.goto(`chrome-extension://${extension.id}/reader.html`, { waitUntil: 'domcontentloaded' });
    await check('the shelf lists the book already opened, and a file can be opened from disk', async () => {
      await scanned.waitForSelector('#recent-list a', { timeout: 10_000 });
      const recent = await scanned.$$eval('#recent-list a', (els) => els.map((el) => el.textContent));
      const input = await scanned.$('#file');
      await (input as unknown as { uploadFile(file: string): Promise<void> }).uploadFile(path.resolve(BOOKS.scan!));
      await scanned.waitForFunction(() => document.querySelectorAll('.pdfViewer .page').length >= 5, { timeout: 30_000 });
      return `recent: ${recent.join(', ')}; opened ${await scanned.$eval('#page-count', (el) => el.textContent)} pages`;
    });
    // Page 2 holds the notes to Example 7, whose diagram is on page 1, and the diagram of Example 8.
    await goToPage(scanned, 2);
    await check('a scanned page is read through OCR and highlighted (OCR under the extension\'s content security policy)', async () => {
      await waitForPageRead(scanned, 2);
      // The page before it is fetched for the diagram; let it arrive.
      await sleep(40_000);
      const result = await waitForPageRead(scanned, 2);
      if (result.moves < 15) throw new Error(`only ${result.moves} moves highlighted (chip "${result.chip}")`);
      await shot(scanned, 'scan');
      return `chip "${result.chip}", ${result.moves} moves, ${result.plans} ideas, ${result.diagrams} diagrams, ${result.unresolved} unplaced; ${await statusText(scanned)}`;
    });

    // --- H. a PDF open in a file:// tab ------------------------------------------------------------
    const localPdf = `file://${path.resolve(BOOKS.scan!).split('/').map(encodeURIComponent).join('/')}`;
    const local = await browser.newPage();
    await local.goto(localPdf, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await check('toolbar button on a local file:// PDF opens it (file access on)', async () => {
      // As in A, the tab may move to a new target: the reader is this tab, or a tab that was not there before.
      const before = new Set(browser.targets());
      await local.triggerExtensionAction(extension);
      const reader = await browser
        .waitForTarget((t) => (t === local.target() || !before.has(t)) && t.type() === 'page' && t.url().includes('reader.html?'), { timeout: 30_000 })
        .catch(() => {
          throw new Error(`reader did not open; tab is at ${local.url().slice(0, 100)}`);
        });
      const url = reader.url();
      if (!url.includes('book=')) throw new Error(`reader did not open the book: ${url.slice(0, 160)}`);
      return url.slice(0, 60) + '…';
    });

    // Switching file access off in the test browser leaves the extension disabled rather than
    // reloaded (real Chrome reloads it), so the reader is told access is off instead.
    await check('with file access off, the reader explains and offers to open the extension settings', async () => {
      const explain = await browser.newPage();
      await explain.evaluateOnNewDocument(() => {
        chrome.extension.isAllowedFileSchemeAccess = (async () => false) as typeof chrome.extension.isAllowedFileSchemeAccess;
      });
      const query = new URLSearchParams({ from: localPdf, failed: 'no access to local files' });
      await explain.goto(`chrome-extension://${extension.id}/reader.html?${query}`, { waitUntil: 'domcontentloaded' });
      await explain.waitForFunction(() => document.querySelector('#grant') !== null, { timeout: 10_000 });
      const button = await explain.$eval('#grant', (el) => el.textContent);
      await explain.click('#grant');
      const settingsTab = await browser.waitForTarget((t) => t.url().startsWith('chrome://extensions/?id='), { timeout: 10_000 });
      return `button "${button}" opened ${settingsTab.url()}`;
    });
  } finally {
    await browser.close();
    pdfs.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
