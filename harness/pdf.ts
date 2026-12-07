// Harness-only page access, using the poppler command-line tools in place of
// PDF.js: render a page to an image, and get word boxes from the text layer or,
// when the page is a bare scan, from OCR.
//
// Every call uses the crop box, the page area PDF.js shows in the extension, so
// that a box means the same thing in the harness and in the reader.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createWorker, type Worker } from 'tesseract.js';
import type { FracBox, GrayImage } from '../src/perceive/diagrams.ts';
import type { PageSource } from '../src/perceive/pipeline.ts';
import type { Token } from '../src/perceive/types.ts';

export const BOOKS: Record<string, string> = {
  // J. R. Capablanca, Chess Fundamentals (1921), public domain. The excerpts are cut from it by
  // harness/make-fixtures.ts and committed; the whole book is downloaded into pdfs/ (not committed).
  // Part II, Games 1-3, with the Internet Archive's OCR text layer, in descriptive notation.
  games: 'tests/fixtures/books/chess-fundamentals-games.pdf',
  // The pawn endings as bare page images, with no text layer: the OCR path.
  scan: 'tests/fixtures/books/chess-fundamentals-endings-scan.pdf',
  // Made by harness/make-sample.ts: born-digital, figurine characters in the text, solid-shaded diagrams.
  digital: 'tests/fixtures/books/digital-sample.pdf',
  capablanca: 'pdfs/chessfundamental00capa.pdf',
};

export interface PageTokens {
  source: 'text-layer' | 'ocr';
  /** Page size in PDF points. */
  width: number;
  height: number;
  tokens: Token[];
  ocrMs?: number;
}

/** Render one page so its longer side is `longSide` pixels. Returns the file written. */
export function renderPage(pdf: string, page: number, longSide: number, outBase: string, format: 'jpeg' | 'png'): string {
  const args = ['-cropbox', '-f', String(page), '-l', String(page), '-scale-to', String(longSide), '-singlefile'];
  if (format === 'jpeg') args.push('-jpeg', '-jpegopt', 'quality=88');
  else args.push('-png', '-gray');
  execFileSync('pdftoppm', [...args, pdf, outBase]);
  return `${outBase}.${format === 'jpeg' ? 'jpg' : 'png'}`;
}

/**
 * Render just one region of a page (a diagram) at high resolution.
 * `box` is [x0, y0, x1, y1] in 0-1000 page units; `margin` widens it by that
 * fraction of its size on every side, since the box is only approximate.
 */
export function renderCrop(
  pdf: string,
  page: number,
  pageSize: { width: number; height: number },
  box: [number, number, number, number],
  outBase: string,
  targetPx = 900,
  margin = 0.1,
): string {
  const w = (box[2] - box[0]) / 1000;
  const h = (box[3] - box[1]) / 1000;
  const x0 = Math.max(0, box[0] / 1000 - margin * w);
  const y0 = Math.max(0, box[1] / 1000 - margin * h);
  const x1 = Math.min(1, box[2] / 1000 + margin * w);
  const y1 = Math.min(1, box[3] / 1000 + margin * h);
  const widthInches = ((x1 - x0) * pageSize.width) / 72;
  const dpi = Math.min(600, Math.round(targetPx / Math.max(widthInches, 0.1)));
  const px = (fraction: number, points: number) => Math.round((fraction * points * dpi) / 72);
  execFileSync('pdftoppm', [
    '-cropbox', '-f', String(page), '-l', String(page), '-r', String(dpi), '-singlefile',
    '-x', String(px(x0, pageSize.width)), '-y', String(px(y0, pageSize.height)),
    '-W', String(px(x1 - x0, pageSize.width)), '-H', String(px(y1 - y0, pageSize.height)),
    '-jpeg', '-jpegopt', 'quality=90', pdf, outBase,
  ]);
  return `${outBase}.jpg`;
}

/** Render a page to grayscale pixels (via PGM) for local image analysis. */
export function renderGray(pdf: string, page: number, longSide: number, outBase: string): GrayImage {
  execFileSync('pdftoppm', ['-cropbox', '-f', String(page), '-l', String(page), '-scale-to', String(longSide), '-singlefile', '-gray', pdf, outBase]);
  const buf = readFileSync(`${outBase}.pgm`);
  // P5 header: "P5\n<width> <height>\n<maxval>\n" followed by raw bytes.
  const header = buf.subarray(0, 64).toString('latin1').match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/);
  if (!header) throw new Error(`unexpected PGM header in ${outBase}.pgm`);
  const width = Number(header[1]);
  const height = Number(header[2]);
  return { width, height, data: new Uint8Array(buf.subarray(header[0].length, header[0].length + width * height)) };
}

const unescapeXml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Words of the page's text layer with boxes as page fractions. Empty when the page is a bare scan. */
export function textLayerTokens(pdf: string, page: number): PageTokens {
  const xml = execFileSync('pdftotext', ['-cropbox', '-f', String(page), '-l', String(page), '-bbox', pdf, '-'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const size = xml.match(/<page width="([\d.]+)" height="([\d.]+)"/);
  const width = Number(size?.[1] ?? 1);
  const height = Number(size?.[2] ?? 1);
  const tokens: Token[] = [];
  const word = /<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([^<]*)<\/word>/g;
  for (const m of xml.matchAll(word)) {
    tokens.push({
      id: tokens.length,
      text: unescapeXml(m[5]!),
      box: [Number(m[1]) / width, Number(m[2]) / height, Number(m[3]) / width, Number(m[4]) / height],
    });
  }
  return { source: 'text-layer', width, height, tokens };
}

let ocrWorker: Promise<Worker> | null = null;

async function ocrWords(pngPath: string, cachePath: string, region?: FracBox): Promise<Token[]> {
  ocrWorker ??= createWorker('eng', 1, { cachePath });
  const worker = await ocrWorker;
  const png = readFileSync(pngPath);
  const pxW = png.readUInt32BE(16);
  const pxH = png.readUInt32BE(20);
  const rectangle = region && {
    left: Math.round(region[0] * pxW),
    top: Math.round(region[1] * pxH),
    width: Math.round((region[2] - region[0]) * pxW),
    height: Math.round((region[3] - region[1]) * pxH),
  };
  // Since tesseract.js v6 only plain text is returned unless blocks are requested.
  const { data } = await worker.recognize(png, rectangle ? { rectangle } : {}, { blocks: true });
  const tokens: Token[] = [];
  for (const block of data.blocks ?? []) {
    for (const para of block.paragraphs) {
      for (const line of para.lines) {
        for (const w of line.words) {
          if (!w.text.trim()) continue;
          tokens.push({ id: 0, text: w.text, box: [w.bbox.x0 / pxW, w.bbox.y0 / pxH, w.bbox.x1 / pxW, w.bbox.y1 / pxH] });
        }
      }
    }
  }
  return tokens;
}

/**
 * One page of a sample book as the pipeline sees it. Renders are written under
 * `outDir` and reused; `jpegPath` says where the page image for a given size is,
 * so the report can show it.
 */
export function popplerSource(book: string, page: number, outDir: string): PageSource & { jpegPath(longSide: number): string } {
  const pdf = BOOKS[book]!;
  const base = `${outDir}/pages/${book}-${page}`;
  let layer: PageTokens | undefined;
  const textLayer = () => (layer ??= textLayerTokens(pdf, page));
  let ocrPng: string | undefined;
  const jpegPath = (longSide: number) => `${base}-${longSide}.jpg`;
  const dataUrl = (file: string) => `data:image/jpeg;base64,${readFileSync(file).toString('base64')}`;

  return {
    jpegPath,
    aspect: async () => textLayer().width / textLayer().height,
    textTokens: async () => textLayer().tokens,
    ocr: async (region) => {
      ocrPng ??= renderPage(pdf, page, 3000, `${base}-ocr`, 'png');
      return ocrWords(ocrPng, `${outDir}/tess`, region);
    },
    gray: async (longSide) => renderGray(pdf, page, longSide, `${base}-gray-${longSide}`),
    jpeg: async (longSide) => {
      if (!existsSync(jpegPath(longSide))) renderPage(pdf, page, longSide, `${base}-${longSide}`, 'jpeg');
      return dataUrl(jpegPath(longSide));
    },
    crop: async (box, targetPx, margin) => {
      const units = box.map((v) => v * 1000) as [number, number, number, number];
      const name = `${outDir}/crops/${book}-${page}-${units.map(Math.round).join('_')}`;
      return dataUrl(renderCrop(pdf, page, textLayer(), units, name, targetPx, margin));
    },
  };
}

export async function stopOcr(): Promise<void> {
  if (ocrWorker) await (await ocrWorker).terminate();
  ocrWorker = null;
}
