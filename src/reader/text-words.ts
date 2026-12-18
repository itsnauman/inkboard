import type { PDFPageProxy } from 'pdfjs-dist';
import type { Token } from '../perceive/types.ts';

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  fontName: string;
}

/**
 * Words of the page's text layer. PDF.js reports runs of text, each with a
 * position and a total width; a run is split into words by measuring where
 * each word falls in the run with a comparable font and scaling to the run's
 * true width.
 */
export async function textLayerWords(page: PDFPageProxy, measurer: Pick<OffscreenCanvasRenderingContext2D, 'font' | 'measureText'>, Util: typeof import('pdfjs-dist').Util): Promise<Token[]> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const tokens: Token[] = [];
  // Rendering populates the shared font objects. Some embedded fonts omit their weight.
  const bold = new Set<string>();
  const italic = new Set<string>();
  for (const id of Object.keys(content.styles)) {
    if (!page.commonObjs.has(id)) continue;
    const font = page.commonObjs.get(id);
    if (font?.bold || /bold|black|heavy/i.test(font?.name ?? '')) bold.add(id);
    if (font?.italic || /italic|oblique/i.test(font?.name ?? '')) italic.add(id);
  }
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
        ...(bold.has(item.fontName) ? { bold: true } : {}),
        ...(italic.has(item.fontName) ? { italic: true } : {}),
        box: [x0 / viewport.width, top / viewport.height, x1 / viewport.width, (top + fontHeight) / viewport.height],
      });
    }
  }
  return tokens;
}
