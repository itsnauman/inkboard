// Put OCR words into reading order using only their boxes.
//
// OCR engines often read straight across a two-column page, interleaving the
// columns. The vision model can cope with wrong words but is helped a lot by
// tokens arriving in the order a person would read them.

import type { FracBox } from './diagrams.ts';
import { diagramMarker } from './prompt.ts';
import type { Token } from './types.ts';

type Box = Token['box'];

const midX = (b: Box) => (b[0] + b[2]) / 2;
const midY = (b: Box) => (b[1] + b[3]) / 2;

/** x position of the gutter between two text columns, or null for a single-column page. */
export function findGutter(tokens: Token[]): number | null {
  if (tokens.length < 40) return null;
  let best: { x: number; crossing: number } | null = null;
  for (let x = 0.38; x <= 0.62; x += 0.005) {
    const crossing = tokens.filter((t) => t.box[0] < x && t.box[2] > x).length;
    if (!best || crossing < best.crossing) best = { x, crossing };
  }
  if (!best || best.crossing > tokens.length * 0.02) return null;
  const left = tokens.filter((t) => midX(t.box) < best.x).length;
  const right = tokens.length - left;
  return Math.min(left, right) > tokens.length * 0.25 ? best.x : null;
}

/** Sort one column's tokens top to bottom, then left to right within each printed line. */
function byLines(tokens: Token[]): Token[] {
  const sorted = [...tokens].sort((a, b) => midY(a.box) - midY(b.box));
  const lines: Token[][] = [];
  for (const t of sorted) {
    const line = lines[lines.length - 1];
    const ref = line?.[0];
    if (line && ref && Math.abs(midY(t.box) - midY(ref.box)) < 0.5 * Math.max(ref.box[3] - ref.box[1], t.box[3] - t.box[1])) {
      line.push(t);
    } else {
      lines.push([t]);
    }
  }
  return lines.flatMap((line) => line.sort((a, b) => a.box[0] - b.box[0]));
}

/**
 * Reorder tokens into reading order and renumber them. Words that straddle the
 * gutter (running heads, full-width headings) are read first when they sit
 * above the columns and last when they sit below.
 */
export function orderTokens(tokens: Token[]): Token[] {
  const gutter = findGutter(tokens);
  let ordered: Token[];
  if (gutter === null) {
    ordered = byLines(tokens);
  } else {
    const spanning = tokens.filter((t) => t.box[0] < gutter && t.box[2] > gutter);
    const rest = tokens.filter((t) => !spanning.includes(t));
    const left = rest.filter((t) => midX(t.box) < gutter);
    const right = rest.filter((t) => midX(t.box) >= gutter);
    const columnsTop = Math.min(...rest.map((t) => t.box[1]));
    // A running head is usually set as separate words on either side of the gutter;
    // treat everything on the first line as a heading when it stands clear of the columns.
    const above = spanning.filter((t) => midY(t.box) <= columnsTop + 0.02);
    const below = spanning.filter((t) => !above.includes(t));
    ordered = [...byLines(above), ...byLines(left), ...byLines(right), ...byLines(below)];
  }
  return ordered.map((t, id) => ({ ...t, id }));
}

export interface PlacedDiagram {
  id: string;
  box: FracBox;
  /** Id of the marker token that stands for this diagram in the token stream. */
  token: number;
}

/**
 * Replace whatever words lie inside each diagram (OCR turns pieces into junk)
 * with a single marker token, so the model sees "[DIAGRAM D1]" where the board is.
 * With `reorder`, the tokens are also put into reading order from their boxes;
 * otherwise their existing order is kept and each marker is slotted in by position.
 */
export function withDiagramMarkers(tokens: Token[], boxes: FracBox[], reorder: boolean): { tokens: Token[]; diagrams: PlacedDiagram[] } {
  const inside = (t: Token, b: FracBox) => midX(t.box) > b[0] && midX(t.box) < b[2] && midY(t.box) > b[1] && midY(t.box) < b[3];
  const kept = tokens.filter((t) => !boxes.some((b) => inside(t, b)));
  const markers: Token[] = boxes.map((box) => ({ id: -1, text: '', box }));

  let merged: Token[];
  if (reorder) {
    merged = orderTokens([...kept, ...markers]);
  } else {
    // In some PDFs the page number is physically last but is the first
    // text object. Don't insert every board ahead of the entire score.
    const footer = kept.filter((t) => t.box[1] > 0.9 && /^\d+$/.test(t.text));
    merged = [...kept.filter((t) => !footer.includes(t)), ...footer];
    // On a two-column page a diagram belongs among the words of its own column.
    const gutter = findGutter(kept);
    const sameColumn = (t: Token, marker: Token) => gutter === null || midX(t.box) < gutter === midX(marker.box) < gutter;
    for (const marker of markers) {
      let at = merged.findIndex((t) => sameColumn(t, marker) && midY(t.box) > midY(marker.box));
      if (at < 0) {
        // Nothing below it in its column: it goes after that column's last word.
        const last = merged.findLastIndex((t) => t.text !== '' && sameColumn(t, marker));
        at = last < 0 ? merged.length : last + 1;
      }
      merged.splice(at, 0, marker);
    }
    merged = merged.map((t, id) => ({ ...t, id }));
  }

  const diagrams: PlacedDiagram[] = [];
  for (const t of merged) {
    if (t.text !== '') continue;
    const id = `D${diagrams.length + 1}`;
    t.text = diagramMarker(id);
    diagrams.push({ id, box: t.box, token: t.id });
  }
  return { tokens: merged, diagrams };
}

/**
 * How many pixels the page's longer side needs so that body text is tall enough
 * for small figurine symbols to be told apart (a knight from a bishop). Books
 * differ a lot in type size relative to the page, so a fixed size either wastes
 * money on large print or misreads small print.
 */
export function pageRenderSize(tokens: Token[], pageAspect: number, targetLinePx = 28): number {
  const heights = tokens.map((t) => t.box[3] - t.box[1]).filter((h) => h > 0).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)];
  if (!median) return 1800;
  // Token heights are fractions of the page height; convert when the page is wider than tall.
  const heightPx = targetLinePx / median;
  const longSide = pageAspect > 1 ? heightPx * pageAspect : heightPx;
  return Math.round(Math.min(3000, Math.max(1400, longSide)) / 100) * 100;
}
