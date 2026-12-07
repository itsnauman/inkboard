// Builds the sample PDFs in tests/fixtures/books from a public-domain book:
// J. R. Capablanca, Chess Fundamentals (1921), as scanned by the Internet Archive
// (https://archive.org/details/chessfundamental00capa, marked "not in copyright").
//
//   node harness/make-fixtures.ts
//
// The whole book (12 MB) is downloaded once into pdfs/, which git ignores. Two
// excerpts are cut from it and committed:
//
//   chess-fundamentals-games.pdf        Part II, Games 1-3 (book pp. 159-173), with the
//                                       Archive's OCR text layer: a book read from its text.
//   chess-fundamentals-endings-scan.pdf The pawn endings (book pp. 13-17) as bare page
//                                       images, the way a scanned book arrives: read by OCR.
//
// It needs the poppler tools (pdfseparate, pdfunite, pdftoppm) and Chrome for Testing
// under harness/out/chrome (see harness/e2e.ts).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { BOOKS } from './pdf.ts';

const SOURCE_URL = 'https://archive.org/download/chessfundamental00capa/chessfundamental00capa.pdf';
const OUT = 'tests/fixtures/books';

/** PDF page ranges (not printed page numbers) of each excerpt. */
const GAMES = { first: 175, last: 189 };
const ENDINGS = { first: 29, last: 33 };

function findChrome(dir: string): string {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === 'Google Chrome for Testing' && statSync(full).isFile()) return full;
    if (statSync(full).isDirectory()) {
      try {
        return findChrome(full);
      } catch {
        // keep looking
      }
    }
  }
  throw new Error(`Chrome for Testing not found under ${dir}`);
}

async function source(): Promise<string> {
  const file = BOOKS.capablanca!;
  if (existsSync(file)) return file;
  console.log(`downloading ${SOURCE_URL}`);
  const res = await fetch(SOURCE_URL);
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

/** Copy a page range as it is, text layer and all. */
function cutPages(pdf: string, first: number, last: number, out: string): void {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'inkboard-'));
  try {
    execFileSync('pdfseparate', ['-f', String(first), '-l', String(last), pdf, `${tmp}/p-%03d.pdf`]);
    const parts = readdirSync(tmp).sort().map((f) => `${tmp}/${f}`);
    execFileSync('pdfunite', [...parts, out]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Re-make a page range from page images alone, so no text layer survives. */
async function scanPages(pdf: string, first: number, last: number, out: string): Promise<void> {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'inkboard-'));
  try {
    execFileSync('pdftoppm', ['-f', String(first), '-l', String(last), '-r', '200', '-gray', '-jpeg', '-jpegopt', 'quality=70', pdf, `${tmp}/p`]);
    const images = readdirSync(tmp).filter((f) => f.endsWith('.jpg')).sort();
    // The page size of the source, in points.
    const info = execFileSync('pdfinfo', ['-f', String(first), '-l', String(first), pdf], { encoding: 'utf8' });
    const [, w, h] = info.match(/Page\s+\d+ size:\s+([\d.]+) x ([\d.]+)/)!;
    const html = `<!doctype html><style>@page { size: ${w}pt ${h}pt; margin: 0 } body { margin: 0 }
      img { display: block; width: ${w}pt; height: ${h}pt; break-after: page }</style>
      ${images.map((f) => `<img src="data:image/jpeg;base64,${readFileSync(`${tmp}/${f}`).toString('base64')}">`).join('\n')}`;
    const browser = await puppeteer.launch({ executablePath: findChrome('harness/out/chrome'), headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      await page.pdf({ path: out, preferCSSPageSize: true });
    } finally {
      await browser.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const pdf = await source();
mkdirSync(OUT, { recursive: true });
cutPages(pdf, GAMES.first, GAMES.last, BOOKS.games!);
await scanPages(pdf, ENDINGS.first, ENDINGS.last, BOOKS.scan!);
for (const file of [BOOKS.games!, BOOKS.scan!]) console.log(`wrote ${file} (${Math.round(statSync(file).size / 1024)} KB)`);
