// The PDF.js viewer: document loading, page navigation and zoom, and the hook
// that tells the overlay when a page has been (re)rendered.

import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';

// The viewer components read the core library from a global rather than importing it,
// so it has to be in place before they load.
(globalThis as any).pdfjsLib = pdfjsLib;
const { EventBus, PDFLinkService, PDFViewer } = await import('pdfjs-dist/web/pdf_viewer.mjs');

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

// Run-time assets copied into the build by scripts/copy-pdfjs.mjs. Nothing may come from a CDN.
const ASSETS = new URL('./pdfjs/', document.baseURI).href;

export interface ReaderEvents {
  onPageRendered(pageDiv: HTMLElement, pageNumber: number): void;
  onPageChanged(pageNumber: number, pageCount: number): void;
}

export class Reader {
  readonly eventBus = new EventBus();
  private readonly viewer: InstanceType<typeof PDFViewer>;
  private readonly linkService: InstanceType<typeof PDFLinkService>;
  private pdf: PDFDocumentProxy | null = null;
  private task: PDFDocumentLoadingTask | null = null;
  /**
   * The fit mode in force, or null once the reader has zoomed by hand. 'auto' is PDF.js's
   * comfortable default: the page width, but never enlarged past 125%.
   */
  private fitMode: 'auto' | 'page-width' | null = 'auto';
  /**
   * The page asked for while page sizes are still arriving. PDF.js first lays every page out at
   * the first page's size and corrects each one as it loads, so a page jumped to early drifts
   * as the pages above it change height; it is jumped to again once all sizes are known.
   */
  private requested: number | null = null;
  private sized = false;

  constructor(container: HTMLDivElement, events: ReaderEvents) {
    this.linkService = new PDFLinkService({ eventBus: this.eventBus });
    this.viewer = new PDFViewer({
      container,
      eventBus: this.eventBus,
      linkService: this.linkService,
      imageResourcesPath: `${ASSETS}images/`,
    });
    this.linkService.setViewer(this.viewer);

    // The board can change the available page width without resizing the browser.
    let width = container.clientWidth;
    new ResizeObserver(() => {
      const next = container.clientWidth;
      if (next === width) return;
      width = next;
      if (width && this.viewer.pagesCount && this.fitMode) this.setFit(this.fitMode);
    }).observe(container);

    // Fires for the first render of a page and again after every zoom or re-render.
    this.eventBus.on('pagerendered', (e: { source: { div: HTMLElement }; pageNumber: number }) => {
      events.onPageRendered(e.source.div, e.pageNumber);
    });
    this.eventBus.on('pagesloaded', () => {
      this.sized = true;
      if (this.requested !== null && this.viewer.currentPageNumber !== this.requested) this.viewer.currentPageNumber = this.requested;
      this.requested = null;
    });
    this.eventBus.on('pagechanging', (e: { pageNumber: number }) => {
      // Scanned books often mix page sizes. PDF.js sizes a fit mode from the page it was
      // set on, so re-apply it when the page changes or wider pages overflow the window.
      if (this.fitMode) this.viewer.currentScaleValue = this.fitMode;
      events.onPageChanged(e.pageNumber, this.viewer.pagesCount);
    });
  }

  get document(): PDFDocumentProxy | null {
    return this.pdf;
  }

  async open(bytes: ArrayBuffer, startPage: number): Promise<PDFDocumentProxy> {
    await this.task?.destroy();
    this.sized = false;
    this.requested = null;
    this.task = pdfjsLib.getDocument({
      // PDF.js takes ownership of the buffer it is given; keep the caller's copy intact.
      data: new Uint8Array(bytes.slice(0)),
      fontExtraProperties: true, // Keep font names so the score can be distinguished from notes.
      cMapUrl: `${ASSETS}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${ASSETS}standard_fonts/`,
      wasmUrl: `${ASSETS}wasm/`,
      iccUrl: `${ASSETS}iccs/`,
    });
    const pdf = await this.task.promise;
    this.pdf = pdf;

    const ready = new Promise<void>((resolve) => this.eventBus.on('pagesinit', () => resolve(), { once: true }));
    this.viewer.setDocument(pdf);
    this.linkService.setDocument(pdf, null);
    await ready;
    // Scale first: changing it afterwards would scroll back to the top. The fit is
    // re-applied for the start page's own size when the page change fires.
    this.setFit('auto');
    this.goTo(startPage);
    return pdf;
  }

  get page(): number {
    return this.viewer.currentPageNumber;
  }

  get pageCount(): number {
    return this.viewer.pagesCount;
  }

  goTo(pageNumber: number): void {
    const clamped = Math.min(Math.max(1, Math.round(pageNumber) || 1), this.viewer.pagesCount);
    this.viewer.currentPageNumber = clamped;
    if (!this.sized) this.requested = clamped;
  }

  zoomIn(): void {
    this.fitMode = null;
    this.viewer.increaseScale();
  }

  zoomOut(): void {
    this.fitMode = null;
    this.viewer.decreaseScale();
  }

  fitWidth(): void {
    this.setFit('page-width');
  }

  private setFit(mode: 'auto' | 'page-width'): void {
    this.fitMode = mode;
    this.viewer.currentScaleValue = mode;
  }
}
