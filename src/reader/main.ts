// The reader page: a shelf (drop zone and recent books) and the PDF viewer with
// its overlay. Which one shows depends on the address:
//   reader.html?book=<hash>           open a stored book
//   reader.html?from=<url>&failed=…   the service worker could not download that URL
//   reader.html?url=<url>             fetch a URL the page may already read, then open it
//   reader.html                       the shelf

import { getBook, listBooks, looksLikePdf, nameFromUrl, putBook, updateBook, type BookMeta } from '../store/books.ts';
import { BoardController } from '../board/controller.ts';
import { loadSettings, saveSettings, type Settings } from '../store/settings.ts';
import { BookAnalysis, type MarkRef } from './analysis.ts';
import { PageOverlays } from './overlay.ts';
import { Reader } from './viewer.ts';
import { fillIcons, icon } from '../ui/icons.ts';
import { mountDemoBoard } from './demo.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

fillIcons();

const shelf = $('shelf');
const container = $<HTMLDivElement>('viewerContainer');
const options = $('reader-options');
const pageInput = $<HTMLInputElement>('page-number');

let settings: Settings = await loadSettings();
let currentBook: BookMeta | null = null;
let analysis: BookAnalysis | null = null;

const overlays = new PageOverlays(
  (pageNumber) => analysis?.view(pageNumber) ?? { marks: [], chip: null },
  (mark) => {
    const ref = mark.ref as MarkRef | undefined;
    if (ref) board.open(ref);
    else if (!settings.apiKey) openSettings();
  },
  (pageNumber) => {
    if (!analysis) return;
    if (analysis.state(pageNumber).kind === 'no-key') openSettings();
    else analysis.request([pageNumber]);
  },
);

const reader = new Reader(container, {
  onPageRendered: (pageDiv, pageNumber) => overlays.attach(pageDiv, pageNumber),
  onPageChanged: (pageNumber, pageCount) => {
    updateNavigation(pageNumber, pageCount);
    rememberPage(pageNumber);
    readAround(pageNumber);
  },
});

const board = new BoardController({
  analysis: () => analysis,
  overlays,
  goToPage: (pageNumber) => reader.goTo(pageNumber),
});

// While the board is open the arrow keys step through the line instead of scrolling the page.
window.addEventListener('keydown', (e) => {
  if (e.target instanceof Element && e.target.closest('input, textarea, select, dialog')) return;
  if (options.matches(':popover-open')) return;
  if (board.handleKey(e)) e.preventDefault();
});

/** Analyze the page being read and the two after it, so turning the page rarely means waiting. */
function readAround(pageNumber: number): void {
  if (analysis && settings.autoAnalyze) analysis.request([pageNumber, pageNumber + 1, pageNumber + 2]);
}

/** A short-lived message for the toolbar, shown in place of the usual status. */
let flash = '';
let flashTimer: ReturnType<typeof setTimeout> | undefined;
function flashStatus(message: string): void {
  flash = message;
  showStatus();
  options.showPopover();
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    flash = '';
    showStatus();
  }, 4000);
}

function showStatus(): void {
  const status = $('status');
  if (!analysis) {
    status.textContent = '';
    $('read-all').hidden = true;
    return;
  }
  const pages = analysis.pagesAnalyzed;
  const spent = `$${analysis.cost.toFixed(analysis.cost > 0 && analysis.cost < 0.01 ? 4 : 2)}`;
  const read = analysis.crawling
    ? `Reading the whole book · ${pages} of ${reader.pageCount} pages · ${spent}`
    : pages
      ? `${pages} page${pages === 1 ? '' : 's'} read · ${spent}`
      : '';
  const problem = flash || analysis.blocked || (!settings.apiKey && !pages ? 'No API key set' : '');
  $('analysis-settings').hidden = !!settings.apiKey && !analysis.blocked;
  $('analysis-settings').textContent = settings.apiKey ? 'Check settings' : 'Add OpenRouter key';
  $('options').classList.toggle('busy', analysis.crawling);
  $('options').classList.toggle('failed', !!analysis.blocked || !!flash);
  const label = 'Reader options and analysis';
  const detail = flash || analysis.blocked || (analysis.crawling ? read : '');
  $('options').title = detail ? `${label} · ${detail}` : label;
  $('options').setAttribute('aria-label', $('options').title);
  status.textContent = problem || read;
  status.classList.toggle('problem', !!analysis.blocked || !!flash);

  const readAll = $<HTMLButtonElement>('read-all');
  readAll.hidden = !settings.apiKey || problem !== '' || (analysis.pagesLeft === 0 && !analysis.crawling);
  readAll.textContent = analysis.crawling ? 'Pause' : 'Read whole book';
}

// --- reading the whole book --------------------------------------------------------

const wholeBook = $<HTMLDialogElement>('whole-book');

$('read-all').onclick = () => {
  if (!analysis) return;
  if (analysis.crawling) return analysis.pauseWholeBook();
  const estimate = analysis.estimateRest();
  const left = analysis.pagesLeft;
  $('whole-book-estimate').textContent = estimate && estimate.total > 0
    ? `${left} pages are left to read. The pages read so far cost about ${(estimate.perPage * 100).toFixed(1)} cents each, so the rest would come to roughly $${estimate.total.toFixed(2)}.`
    : `${left} pages are left to read. There isn’t enough paid analysis yet to estimate the cost. Local analysis is free. Uncertain pages and diagrams may incur OpenRouter charges.`;
  options.hidePopover();
  wholeBook.returnValue = '';
  wholeBook.showModal();
};
wholeBook.addEventListener('close', () => {
  if (wholeBook.returnValue === 'start') analysis?.readWholeBook(reader.page);
});

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function rememberPage(pageNumber: number): void {
  if (!currentBook) return;
  const book = currentBook;
  book.lastPage = pageNumber;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    void updateBook(book.hash, { lastPage: pageNumber });
  }, 500);
}

async function flushPage(): Promise<void> {
  if (!saveTimer || !currentBook) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  await updateBook(currentBook.hash, { lastPage: currentBook.lastPage });
}

function updateNavigation(page: number, count: number): void {
  pageInput.value = String(page);
  pageInput.max = String(count);
  $<HTMLButtonElement>('prev').disabled = page <= 1;
  $<HTMLButtonElement>('next').disabled = page >= count;
}

// --- opening books ---------------------------------------------------------------

async function openBook(hash: string): Promise<boolean> {
  await flushPage();
  options.hidePopover();
  const book = await getBook(hash);
  if (!book) return false;
  currentBook = book.meta;
  board.close();
  analysis?.dispose();
  analysis = null;
  overlays.clear();
  shelf.hidden = true;
  container.hidden = false;
  document.body.classList.add('reading');
  $('title').textContent = $('title').title = book.meta.name;
  document.title = `${book.meta.name} · Inkboard`;
  const pdf = await reader.open(book.bytes, book.meta.lastPage);
  $('page-count').textContent = `/ ${reader.pageCount}`;
  updateNavigation(reader.page, reader.pageCount);
  void updateBook(hash, { openedAt: Date.now() });

  analysis = new BookAnalysis(
    hash,
    pdf,
    () => settings,
    () => {
      overlays.refresh();
      showStatus();
      board.treeChanged();
    },
  );
  await analysis.load();
  readAround(reader.page);
  return true;
}

async function addAndOpen(bytes: ArrayBuffer, name: string, source: string | null): Promise<void> {
  if (!looksLikePdf(bytes)) {
    // Report the error without replacing the open book.
    if (currentBook) return flashStatus('That file is not a PDF.');
    return showShelf('That file is not a PDF.');
  }
  const hash = await putBook(bytes, name, source);
  history.replaceState(null, '', `?book=${hash}`);
  await openBook(hash);
}

async function showShelf(notice?: string): Promise<void> {
  await flushPage();
  options.hidePopover();
  currentBook = null;
  board.close();
  analysis?.dispose();
  analysis = null;
  showStatus();
  document.body.classList.remove('reading');
  container.hidden = true;
  shelf.hidden = false;
  $('title').textContent = '';
  document.title = 'Inkboard';
  $('notice').hidden = !notice;
  $('notice-text').textContent = notice ?? '';
  $('grant').hidden = true;
  $('key-nudge').hidden = settings.apiKey !== '';

  const books = await listBooks();
  $('recent').hidden = books.length === 0;
  $('sample').hidden = books.length > 0 || !!notice;
  if (!$('sample').hidden && !$('sample-moves').childElementCount) mountDemoBoard($('demo-board'));
  $('recent-list').replaceChildren(
    ...books.map((b) => {
      const li = document.createElement('li');
      const link = document.createElement('a');
      link.href = `?book=${b.hash}`;
      link.textContent = b.name;
      const detail = document.createElement('span');
      detail.className = 'recent-detail';
      detail.textContent = `Page ${b.lastPage}`;
      link.title = `${b.name} · ${(b.size / 1e6).toFixed(1)} MB`;
      link.setAttribute('aria-label', `${b.name}, page ${b.lastPage}`);
      li.append(icon('book', 18), link, detail, icon('chevron-right', 16));
      return li;
    }),
  );
}

/** The service worker could not download `from`. Say why, and offer what can be done about it. */
async function explainFailure(from: string, reason: string): Promise<void> {
  const grant = $<HTMLButtonElement>('grant');
  if (from.startsWith('file:')) {
    if (await chrome.extension.isAllowedFileSchemeAccess()) {
      await showShelf(`Could not read ${decodeURIComponent(from.split('/').pop() ?? from)} (${reason}). Drop the file here instead.`);
      return;
    }
    await showShelf(
      'To open PDFs from your disk, switch on "Allow access to file URLs" on Inkboard\'s page in Chrome\'s extension settings, then go back to the PDF tab and click the Inkboard button again. Or simply drop the file here.',
    );
    grant.hidden = false;
    grant.textContent = 'Open Inkboard’s extension settings';
    // Extension pages may open chrome:// pages through the tabs API, though not through a link.
    grant.onclick = () => void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
    return;
  }
  const origin = new URL(from).origin;
  await showShelf(`Could not download the PDF from ${origin} (${reason}). You can allow Inkboard to read from that site, or drop the file here.`);
  grant.hidden = false;
  grant.textContent = `Allow access to ${origin} and try again`;
  grant.onclick = async () => {
    // Must run inside the click: Chrome only shows the permission prompt in response to a user gesture.
    const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
    if (!granted) return;
    try {
      const res = await fetch(from, { credentials: 'include' });
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      grant.hidden = true;
      await addAndOpen(await res.arrayBuffer(), nameFromUrl(from), from);
    } catch (e) {
      $('notice-text').textContent = `Still could not download it (${e instanceof Error ? e.message : e}). Drop the file here instead.`;
    }
  };
}

// --- toolbar and shelf controls ----------------------------------------------------

$('prev').onclick = () => reader.goTo(reader.page - 1);
$('next').onclick = () => reader.goTo(reader.page + 1);
$('zoom-in').onclick = () => reader.zoomIn();
$('zoom-out').onclick = () => reader.zoomOut();
$('zoom-fit').onclick = () => reader.fitWidth();
pageInput.onfocus = () => pageInput.select();
pageInput.onchange = () => {
  reader.goTo(Number(pageInput.value) || reader.page);
  updateNavigation(reader.page, reader.pageCount);
};
$('home').onclick = () => {
  history.replaceState(null, '', location.pathname);
  void showShelf();
};

// --- settings ----------------------------------------------------------------------

const dialog = $<HTMLDialogElement>('settings');

function openSettings(): void {
  $<HTMLInputElement>('set-key').value = settings.apiKey;
  $<HTMLInputElement>('set-auto').checked = settings.autoAnalyze;
  options.hidePopover();
  dialog.returnValue = '';
  dialog.showModal();
}

$('open-settings').onclick = openSettings;
$('add-key').onclick = openSettings;
$('analysis-settings').onclick = openSettings;
dialog.addEventListener('close', async () => {
  if (dialog.returnValue !== 'save') return;
  settings = {
    apiKey: $<HTMLInputElement>('set-key').value.trim(),
    autoAnalyze: $<HTMLInputElement>('set-auto').checked,
  };
  await saveSettings(settings);
  $('key-nudge').hidden = settings.apiKey !== '';
  analysis?.settingsChanged();
  showStatus();
  if (analysis) readAround(reader.page);
});

const fileInput = $<HTMLInputElement>('file');
$('pick').onclick = () => fileInput.click();
fileInput.onchange = async () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file) await addAndOpen(await file.arrayBuffer(), file.name.replace(/\.pdf$/i, ''), null);
};

// A PDF can be dropped anywhere, including on top of a book that is already open.
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('dragging');
});
window.addEventListener('dragleave', () => document.body.classList.remove('dragging'));
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  const file = e.dataTransfer?.files[0];
  if (file) await addAndOpen(await file.arrayBuffer(), file.name.replace(/\.pdf$/i, ''), null);
});

// --- start -------------------------------------------------------------------------

const params = new URLSearchParams(location.search);
const book = params.get('book');
const from = params.get('from');
const url = params.get('url');
if (book && (await openBook(book))) {
  // reading
} else if (url) {
  // A URL this page is already allowed to read (same origin, or a site access was granted for).
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    await addAndOpen(await res.arrayBuffer(), nameFromUrl(new URL(url, location.href).href), null);
  } catch (e) {
    await showShelf(`Could not open ${url} (${e instanceof Error ? e.message : e}).`);
  }
} else if (from) {
  await explainFailure(from, params.get('failed') ?? 'unknown error');
} else {
  await showShelf(book ? 'That book is no longer stored. Open it again.' : undefined);
}
