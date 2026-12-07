// OCR for scanned pages, run in a worker with everything loaded from the
// extension's own files. Started only when a page without a text layer turns up.

import { createWorker, type Worker } from 'tesseract.js';
import type { FracBox } from '../perceive/diagrams.ts';
import type { Token } from '../perceive/types.ts';

const BASE = new URL('./tesseract/', document.baseURI).href;

let worker: Promise<Worker> | null = null;

function engine(): Promise<Worker> {
  worker ??= createWorker('eng', 1, {
    workerPath: `${BASE}worker.min.js`,
    corePath: `${BASE}core/`,
    langPath: `${BASE}lang/`,
    // An extension page may not start a worker from a blob URL.
    workerBlobURL: false,
    gzip: true,
  });
  return worker;
}

/** Words on a rendered page (or one region of it), with boxes as fractions of the page. */
export async function ocrWords(canvas: OffscreenCanvas, region?: FracBox): Promise<Token[]> {
  const { width, height } = canvas;
  const rectangle = region && {
    left: Math.round(region[0] * width),
    top: Math.round(region[1] * height),
    width: Math.round((region[2] - region[0]) * width),
    height: Math.round((region[3] - region[1]) * height),
  };
  const image = await canvas.convertToBlob({ type: 'image/png' });
  // Since tesseract.js v6 only plain text is returned unless blocks are requested.
  const { data } = await (await engine()).recognize(image, rectangle ? { rectangle } : {}, { blocks: true });
  const tokens: Token[] = [];
  for (const block of data.blocks ?? []) {
    for (const para of block.paragraphs) {
      for (const line of para.lines) {
        for (const w of line.words) {
          if (!w.text.trim()) continue;
          tokens.push({ id: 0, text: w.text, box: [w.bbox.x0 / width, w.bbox.y0 / height, w.bbox.x1 / width, w.bbox.y1 / height] });
        }
      }
    }
  }
  return tokens;
}
