// Books the reader has opened, kept in IndexedDB so a book survives the tab
// that opened it (the service worker downloads, the reader page reads).
// A book is identified by the SHA-256 of its bytes: the same file is the same
// book wherever it came from, and its cached analysis follows it.

import type { PreparedPage } from '../perceive/pipeline.ts';
import type { PagePerception } from '../perceive/types.ts';

const DB_NAME = 'inkboard';
const DB_VERSION = 2;

export interface BookMeta {
  hash: string;
  name: string;
  size: number;
  /** Where it was downloaded from, when it was not a dropped file. */
  source: string | null;
  addedAt: number;
  openedAt: number;
  lastPage: number;
  pageCount?: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // Metadata and file bytes are separate so listing books does not load megabytes of PDF.
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'hash' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
      // One record per analyzed page of a book.
      if (!db.objectStoreNames.contains('pages')) db.createObjectStore('pages', { keyPath: ['hash', 'page'] });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** True if the bytes begin like a PDF (the marker may be preceded by a little junk). */
export function looksLikePdf(bytes: ArrayBuffer): boolean {
  const head = new TextDecoder('latin1').decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024)));
  return head.includes('%PDF-');
}

/** Store a book (or refresh one already stored) and return its hash. */
export async function putBook(bytes: ArrayBuffer, name: string, source: string | null): Promise<string> {
  const hash = await sha256(bytes);
  const db = await open();
  const tx = db.transaction(['books', 'files'], 'readwrite');
  const books = tx.objectStore('books');
  const existing = (await done(books.get(hash))) as BookMeta | undefined;
  const now = Date.now();
  const meta: BookMeta = existing
    ? { ...existing, openedAt: now, source: existing.source ?? source }
    : { hash, name, size: bytes.byteLength, source, addedAt: now, openedAt: now, lastPage: 1 };
  books.put(meta);
  if (!existing) tx.objectStore('files').put(bytes, hash);
  await finished(tx);
  db.close();
  return hash;
}

export async function getBook(hash: string): Promise<{ meta: BookMeta; bytes: ArrayBuffer } | null> {
  const db = await open();
  const tx = db.transaction(['books', 'files'], 'readonly');
  const meta = (await done(tx.objectStore('books').get(hash))) as BookMeta | undefined;
  const bytes = (await done(tx.objectStore('files').get(hash))) as ArrayBuffer | undefined;
  db.close();
  return meta && bytes ? { meta, bytes } : null;
}

export async function listBooks(): Promise<BookMeta[]> {
  const db = await open();
  const all = (await done(db.transaction('books', 'readonly').objectStore('books').getAll())) as BookMeta[];
  db.close();
  return all.sort((a, b) => b.openedAt - a.openedAt);
}

export async function updateBook(hash: string, patch: Partial<Pick<BookMeta, 'lastPage' | 'pageCount' | 'openedAt' | 'name'>>): Promise<void> {
  const db = await open();
  const tx = db.transaction('books', 'readwrite');
  const store = tx.objectStore('books');
  const meta = (await done(store.get(hash))) as BookMeta | undefined;
  if (meta) store.put({ ...meta, ...patch });
  await finished(tx);
  db.close();
}

/** A readable name for a book fetched from a URL. */
export function nameFromUrl(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    return last.replace(/\.pdf$/i, '') || 'Untitled';
  } catch {
    return 'Untitled';
  }
}

/** The stored analysis of one page: what was found locally and what the model read. */
export interface PageRecord {
  hash: string;
  page: number;
  /** Pipeline version it was made with; records from other versions are ignored. */
  version: string;
  prepared: PreparedPage;
  perception: PagePerception;
  /** What the model calls for this page cost, in US dollars. */
  cost: number;
  /** Ids of diagrams on this page that have had their second look (see perceive/recheck.ts). */
  rechecked?: string[];
  /** Indices of items on this page that have been read again from a magnified crop. */
  rereadMoves?: number[];
  /** Indices of unplaced moves on this page that the local repair has looked at. */
  repairTried?: number[];
  /** Set once the page's moves have been read a second time whole (see recheckPages). */
  pageReread?: true;
  at: number;
}

export async function putPage(record: PageRecord): Promise<void> {
  const db = await open();
  const tx = db.transaction('pages', 'readwrite');
  tx.objectStore('pages').put(record);
  await finished(tx);
  db.close();
}

/** Every stored page of a book made with the given pipeline version. */
export async function getPages(hash: string, version: string): Promise<PageRecord[]> {
  const db = await open();
  const range = IDBKeyRange.bound([hash, 0], [hash, Number.MAX_SAFE_INTEGER]);
  const all = (await done(db.transaction('pages', 'readonly').objectStore('pages').getAll(range))) as PageRecord[];
  db.close();
  return all.filter((r) => r.version === version);
}
