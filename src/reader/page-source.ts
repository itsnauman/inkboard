// One PDF page as the perception pipeline sees it, backed by PDF.js.

import { Util, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import type { PageSource } from '../perceive/pipeline.ts';
import { renderPage, renderRegion, toDataUrl, toGray } from '../perceive/raster.ts';
import { textLayerWords } from './text-words.ts';
import { ocrWords } from './ocr.ts';

const measurer = new OffscreenCanvas(1, 1).getContext('2d')!;

export function pdfjsSource(pdf: PDFDocumentProxy, pageNumber: number): PageSource {
  let pagePromise: Promise<PDFPageProxy> | undefined;
  const page = () => (pagePromise ??= pdf.getPage(pageNumber));
  // The OCR render is large; make it once and reuse it for the whole-page and per-column passes.
  let ocrCanvas: Promise<OffscreenCanvas> | undefined;

  return {
    aspect: async () => {
      const v = (await page()).getViewport({ scale: 1 });
      return v.width / v.height;
    },
    textTokens: async () => textLayerWords(await page(), measurer, Util),
    ocr: async (region) => ocrWords(await (ocrCanvas ??= page().then((p) => renderPage(p, 3000))), region),
    gray: async (longSide) => toGray(await renderPage(await page(), longSide)),
    jpeg: async (longSide) => toDataUrl(await renderPage(await page(), longSide)),
    crop: async (box, targetPx, margin) => toDataUrl(await renderRegion(await page(), box, targetPx, margin)),
  };
}
