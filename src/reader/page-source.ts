// One PDF page as the perception pipeline sees it, backed by PDF.js.

import { Util, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import type { PageSource } from '../perceive/pipeline.ts';
import { renderPage, renderRegion, toDataUrl, toGray } from '../perceive/raster.ts';
import type { Token } from '../perceive/types.ts';
import { ocrWords } from './ocr.ts';

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  fontName: string;
}

const measurer = new OffscreenCanvas(1, 1).getContext('2d')!;

/**
 * Words of the page's text layer. PDF.js reports runs of text, each with a
 * position and a total width; a run is split into words by measuring where
 * each word falls in the run with a comparable font and scaling to the run's
 * true width.
 */
async function textLayerWords(page: PDFPageProxy): Promise<Token[]> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const tokens: Token[] = [];
  for (const raw of content.items) {
    const item = raw as TextItem;
    if (!item.str?.trim()) continue;
    const tx = Util.transform(viewport.transform, item.transform);
    // Skip text that is not set horizontally (margin notes, rotated captions).
    if (Math.abs(Math.atan2(tx[1], tx[0])) > 0.1) continue;
    const fontHeight = Math.hypot(tx[2], tx[3]);
    const style = content.styles[item.fontName];
    const ascent = style?.ascent ? style.ascent : style?.descent ? 1 + style.descent : 0.8;
    const top = tx[5] - fontHeight * ascent;

    measurer.font = `${fontHeight}px ${style?.fontFamily ?? 'serif'}`;
    const full = measurer.measureText(item.str).width || 1;
    for (const m of item.str.matchAll(/\S+/g)) {
      const x0 = tx[4] + (item.width * measurer.measureText(item.str.slice(0, m.index)).width) / full;
      const x1 = tx[4] + (item.width * measurer.measureText(item.str.slice(0, m.index + m[0].length)).width) / full;
      tokens.push({
        id: tokens.length,
        text: m[0],
        box: [x0 / viewport.width, top / viewport.height, x1 / viewport.width, (top + fontHeight) / viewport.height],
      });
    }
  }
  return tokens;
}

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
    textTokens: async () => textLayerWords(await page()),
    ocr: async (region) => ocrWords(await (ocrCanvas ??= page().then((p) => renderPage(p, 3000))), region),
    gray: async (longSide) => toGray(await renderPage(await page(), longSide)),
    jpeg: async (longSide) => toDataUrl(await renderPage(await page(), longSide)),
    crop: async (box, targetPx, margin) => toDataUrl(await renderRegion(await page(), box, targetPx, margin)),
  };
}
