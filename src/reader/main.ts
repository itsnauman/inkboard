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
import { PageOverlays } from './overlay.tsx';
import { Reader } from './viewer.ts';
import { createShell } from './shell.tsx';

const container = document.querySelector<HTMLDivElement>('#viewerContainer')!;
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

const shell = createShell(settings, {
  home() {
    history.replaceState(null, '', location.pathname);
    void showShelf();
  },
  go: (page) => reader.goTo(page),
  zoomIn: () => reader.zoomIn(),
  zoomOut: () => reader.zoomOut(),
  fit: () => reader.fitWidth(),
  read: requestWholeBook,
  start: () => analysis?.readWholeBook(reader.page),
  save: applySettings,
});

function openSettings(): void {
  shell.update({ options: false, dialog: 'settings' });
}

window.addEventListener('keydown', (e) => {
  if (e.target instanceof Element && e.target.closest('input, textarea, select, dialog')) return;
  if (shell.busy) return;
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
  shell.update({ options: true });
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    flash = '';
    showStatus();
  }, 4000);
}

function showStatus(): void {
  if (!analysis) return;
  const pages = analysis.pagesAnalyzed;
  const spent = `$${analysis.cost.toFixed(analysis.cost > 0 && analysis.cost < 0.01 ? 4 : 2)}`;
  const read = analysis.crawling
    ? `Reading the whole book · ${pages} of ${reader.pageCount} pages · ${spent}`
    : pages
      ? `${pages} page${pages === 1 ? '' : 's'} read · ${spent}`
      : '';
  const problem = flash || analysis.blocked || (!settings.apiKey && !pages ? 'No API key set' : '');
  shell.update({
    status: problem || read,
    needsKey: !settings.apiKey || !!analysis.blocked,
    failed: !!analysis.blocked || !!flash,
    crawling: analysis.crawling,
    canRead: !!settings.apiKey && !problem && (analysis.pagesLeft > 0 || analysis.crawling),
  });
}

function requestWholeBook(): void {
  if (!analysis) return;
  if (analysis.crawling) return analysis.pauseWholeBook();
  const estimate = analysis.estimateRest();
  const left = analysis.pagesLeft;
  const message = estimate && estimate.total > 0
    ? `${left} pages are left to read. The pages read so far cost about ${(estimate.perPage * 100).toFixed(1)} cents each, so the rest would come to roughly $${estimate.total.toFixed(2)}.`
    : `${left} pages are left to read. There isn’t enough paid analysis yet to estimate the cost. Local analysis is free. Uncertain pages and diagrams may incur OpenRouter charges.`;
  shell.update({ options: false, dialog: 'whole-book', estimate: message });
}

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
  shell.update({ page, count });
}

// --- opening books ---------------------------------------------------------------

async function openBook(hash: string): Promise<boolean> {
  await flushPage();
  clearTimeout(flashTimer);
  flash = '';
  const book = await getBook(hash);
  if (!book) return false;
  currentBook = book.meta;
  board.close();
  analysis?.dispose();
  analysis = null;
  overlays.clear();
  container.hidden = false;
  document.body.classList.add('reading');
  board.setSideBySide(settings.boardLayout === 'side-by-side');
  shell.update({
    title: book.meta.name,
    options: false,
    dialog: null,
    page: 1,
    count: 0,
    status: '',
    failed: false,
    crawling: false,
    canRead: false,
    needsKey: false,
  });
  document.title = `${book.meta.name} · Inkboard`;
  const pdf = await reader.open(book.bytes, book.meta.lastPage);
  updateNavigation(reader.page, reader.pageCount);
  void updateBook(hash, { openedAt: Date.now(), pageCount: reader.pageCount });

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
  clearTimeout(flashTimer);
  flash = '';
  currentBook = null;
  board.close();
  analysis?.dispose();
  analysis = null;
  overlays.clear();
  document.body.classList.remove('reading');
  container.hidden = true;
  document.title = 'Inkboard';
  const books = await listBooks();
  shell.update({ title: null, notice, grant: undefined, books, status: '', options: false, dialog: null });
}

/** The service worker could not download `from`. Say why, and offer what can be done about it. */
async function explainFailure(from: string, reason: string): Promise<void> {
  if (from.startsWith('file:')) {
    if (await chrome.extension.isAllowedFileSchemeAccess()) {
      await showShelf(
        `Could not read ${decodeURIComponent(from.split('/').pop() ?? from)} (${reason}). Drop the file here instead.`,
      );
      return;
    }
    await showShelf(
      'To open PDFs from your disk, switch on "Allow access to file URLs" on Inkboard\'s page in Chrome\'s extension settings, then go back to the PDF tab and click the Inkboard button again. Or simply drop the file here.',
    );
    shell.update({
      grant: {
        label: 'Open Inkboard’s extension settings',
        run: () => void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }),
      },
    });
    return;
  }
  const origin = new URL(from).origin;
  await showShelf(
    `Could not download the PDF from ${origin} (${reason}). You can allow Inkboard to read from that site, or drop the file here.`,
  );
  shell.update({
    grant: {
      label: `Allow access to ${origin} and try again`,
      run: async () => {
        // Must run inside the click: Chrome only shows the permission prompt in response to a user gesture.
        const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
        if (!granted) return;
        try {
          const res = await fetch(from, { credentials: 'include' });
          if (!res.ok) throw new Error(`the server answered ${res.status}`);
          shell.update({ grant: undefined });
          await addAndOpen(await res.arrayBuffer(), nameFromUrl(from), from);
        } catch (e) {
          shell.update({
            notice: `Still could not download it (${e instanceof Error ? e.message : e}). Drop the file here instead.`,
          });
        }
      },
    },
  });
}

async function applySettings(next: Settings) {
  const layoutChanged = settings.boardLayout !== next.boardLayout;
  const analysisChanged = settings.apiKey !== next.apiKey || settings.autoAnalyze !== next.autoAnalyze;
  settings = next;
  if (currentBook && layoutChanged) board.setSideBySide(settings.boardLayout === 'side-by-side');
  shell.update({ settings });
  await saveSettings(settings);
  if (!analysisChanged) return;
  analysis?.settingsChanged();
  showStatus();
  if (analysis) readAround(reader.page);
}

const fileInput = document.querySelector<HTMLInputElement>('#file')!;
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
