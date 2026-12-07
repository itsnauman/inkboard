// Entry points: the toolbar button and the right-click menu. Both download the
// PDF here, while the click's temporary access to the tab's site is still
// valid (it ends as soon as the tab navigates), store it, and only then send
// the tab to the reader.

import { looksLikePdf, nameFromUrl, putBook } from '../store/books.ts';

const MENU_ID = 'open-in-inkboard';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: MENU_ID, title: 'Open in Inkboard', contexts: ['page', 'frame', 'link'] });
});

chrome.action.onClicked.addListener((tab) => void openInReader(tab.url, tab).catch(reportFailure));

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID) void openInReader(info.linkUrl ?? info.frameUrl ?? info.pageUrl ?? tab?.url, tab).catch(reportFailure);
});

/** Nothing else would hear about a failure here: the click handler has long returned. */
function reportFailure(e: unknown): void {
  console.error('Inkboard could not open the reader:', e);
}

function readerUrl(params: Record<string, string> = {}): string {
  const query = new URLSearchParams(params).toString();
  return chrome.runtime.getURL(`reader.html${query ? `?${query}` : ''}`);
}

async function show(url: string, tab: chrome.tabs.Tab | undefined): Promise<void> {
  if (tab?.id !== undefined) await chrome.tabs.update(tab.id, { url });
  else await chrome.tabs.create({ url });
}

async function openInReader(url: string | undefined, tab: chrome.tabs.Tab | undefined): Promise<void> {
  // Already in the reader: leave the open book alone.
  if (url?.startsWith(chrome.runtime.getURL(''))) return;
  // Not on a document we could download (a new tab, a browser page, the reader itself): just show the shelf.
  if (!url || !/^(https?|file):/.test(url)) return show(readerUrl(), tab);

  // Local files need a switch the user flips by hand. Explain that in a new tab and
  // leave the PDF where it is, so the button can simply be clicked again afterwards.
  if (url.startsWith('file:') && !(await chrome.extension.isAllowedFileSchemeAccess())) {
    await chrome.tabs.create({ url: readerUrl({ from: url, failed: 'no access to local files' }), index: tab ? tab.index + 1 : undefined });
    return;
  }

  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    const bytes = await res.arrayBuffer();
    if (!looksLikePdf(bytes)) throw new Error('this page is not a PDF');
    const hash = await putBook(bytes, nameFromUrl(url), url);
    return show(readerUrl({ book: hash }), tab);
  } catch (e) {
    // The reader explains what went wrong and offers the ways around it:
    // granting access to that one site, or dropping the file in.
    const reason = e instanceof Error ? e.message : String(e);
    return show(readerUrl({ from: url, failed: reason }), tab);
  }
}
