// Browser side of page access: render PDF pages (or regions of them) off-screen
// with PDF.js and hand the pixels to the pipeline.

import type { PDFPageProxy } from 'pdfjs-dist';
import type { FracBox, GrayImage } from './diagrams.ts';

/** Render the whole page so its longer side is `longSide` pixels. */
export async function renderPage(page: PDFPageProxy, longSide: number): Promise<OffscreenCanvas> {
  const base = page.getViewport({ scale: 1 });
  return render(page, longSide / Math.max(base.width, base.height), [0, 0, 1, 1]);
}

/**
 * Render one region of the page about `targetPx` wide, without rendering the
 * rest. `margin` widens the region by that fraction of its size on each side.
 */
export async function renderRegion(page: PDFPageProxy, box: FracBox, targetPx: number, margin: number): Promise<OffscreenCanvas> {
  const base = page.getViewport({ scale: 1 });
  const w = box[2] - box[0];
  const h = box[3] - box[1];
  const region: FracBox = [
    Math.max(0, box[0] - margin * w),
    Math.max(0, box[1] - margin * h),
    Math.min(1, box[2] + margin * w),
    Math.min(1, box[3] + margin * h),
  ];
  // Beyond about 600 dpi there is nothing more in a scan to see.
  const scale = Math.min(600 / 72, targetPx / ((region[2] - region[0]) * base.width));
  return render(page, scale, region);
}

async function render(page: PDFPageProxy, scale: number, region: FracBox): Promise<OffscreenCanvas> {
  const full = page.getViewport({ scale });
  const viewport = page.getViewport({ scale, offsetX: -region[0] * full.width, offsetY: -region[1] * full.height });
  const canvas = new OffscreenCanvas(Math.round((region[2] - region[0]) * full.width), Math.round((region[3] - region[1]) * full.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // PDF.js types name only the DOM canvas types; an OffscreenCanvas works the same way.
  await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
  return canvas;
}

export function toGray(canvas: OffscreenCanvas): GrayImage {
  const { width, height } = canvas;
  const rgba = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) {
    data[i] = Math.round(0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!);
  }
  return { width, height, data };
}

export async function toDataUrl(canvas: OffscreenCanvas, type: 'image/jpeg' | 'image/png' = 'image/jpeg'): Promise<string> {
  const blob = await canvas.convertToBlob({ type, quality: 0.88 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

/** Render a page so its longer side is `longSide` pixels and return it as grayscale. */
export async function pageToGray(page: PDFPageProxy, longSide: number): Promise<GrayImage> {
  return toGray(await renderPage(page, longSide));
}
