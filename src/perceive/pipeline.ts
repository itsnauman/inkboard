// The whole perception stage for one page, written once and driven by a
// PageSource: poppler and files in the Node harness, PDF.js and canvases in the
// extension. Everything that decides what the model is asked, and how its
// answers are checked, lives here so the two cannot drift apart.

import { findDiagrams, occupancy, type FracBox, type GrayImage } from './diagrams.ts';
import { findGutter, orderTokens, pageRenderSize, withDiagramMarkers, type PlacedDiagram } from './layout.ts';
import { readDiagram, readMove, readPage, type CallOptions, type ReasoningEffort, type Usage } from './openrouter.ts';
import { DIAGRAM_PROMPT_VERSION, PAGE_PROMPT_VERSION, type MoveContext } from './prompt.ts';
import { applyColours, readDiagramChecked } from './read-diagram.ts';
import type { PagePerception, PerceivedDiagram, PerceivedItem, Token } from './types.ts';

/** Bump the suffix when preparation changes in a way that moves token ids or diagram boxes. */
export const PREPARE_VERSION = 'prep6';
/** Cached readings are only valid for the prompts and preparation they were made with. */
export const PIPELINE_VERSION = `${PREPARE_VERSION}.${PAGE_PROMPT_VERSION}.${DIAGRAM_PROMPT_VERSION}`;

/** Access to one page. Boxes are fractions of the page as it is displayed: [x0, y0, x1, y1]. */
export interface PageSource {
  /** Width divided by height. */
  aspect(): Promise<number>;
  /** Words of the PDF text layer with their boxes; empty for a bare scan. */
  textTokens(): Promise<Token[]>;
  /** OCR words with their boxes, for the whole page or one region of it. */
  ocr(region?: FracBox): Promise<Token[]>;
  /** The page as grayscale pixels, longer side `longSide`. */
  gray(longSide: number): Promise<GrayImage>;
  /** The page as a JPEG data URL, longer side `longSide`. */
  jpeg(longSide: number): Promise<string>;
  /** One region as a JPEG data URL about `targetPx` wide; `margin` widens the region by that fraction on each side. */
  crop(box: FracBox, targetPx: number, margin: number): Promise<string>;
}

export interface PreparedDiagram extends PlacedDiagram {
  /** Which squares hold a piece according to the pixels; null if that could not be measured. */
  occupied: string[] | null;
}

/** Everything about a page that needs no model. */
export interface PreparedPage {
  source: 'text-layer' | 'ocr';
  tokens: Token[];
  diagrams: PreparedDiagram[];
  /** Longer side, in pixels, of the image the page call should be given. */
  imageSize: number;
  /** False when nothing on the page looks like a move or a diagram, so no model call is needed. */
  mayHaveChess: boolean;
  ocrMs: number;
  detectMs: number;
}

const SQUARE = /(^|[^a-z])[a-h][1-8]/;
/** Descriptive notation names no squares: "P-K4", "Kt-KB3", "BxKtP", "QxP", "R-Q1". */
const DESCRIPTIVE = /(^|[^A-Za-z])(P|Kt|N|B|R|Q|K)[-x×]([KQ]?(Kt|[NBRP])|[KQ][1-8])/;
const CASTLING = /^(\d+\.*)?(castles|[O0]-[O0])/i;
const looksLikeMove = (text: string): boolean => SQUARE.test(text.replace(/l/g, '1')) || DESCRIPTIVE.test(text) || CASTLING.test(text);

/** Whether a page could hold chess at all: a diagram, or a word that looks like a move in any notation. */
export function pageMayHaveChess(tokens: Token[], diagramCount: number): boolean {
  return diagramCount > 0 || tokens.some((t) => looksLikeMove(t.text));
}

export async function preparePage(src: PageSource): Promise<PreparedPage> {
  const detectStarted = Date.now();
  const boxes = findDiagrams(await src.gray(1400));
  const detectMs = Date.now() - detectStarted;

  let tokens = await src.textTokens();
  const scanned = tokens.length < 5;
  let ocrMs = 0;
  if (scanned) {
    const started = Date.now();
    tokens = await src.ocr();
    // OCR tends to read straight across a two-column page; read each column again by itself.
    const gutter = findGutter(tokens);
    if (gutter !== null) {
      const [left, right] = await Promise.all([src.ocr([0, 0, gutter, 1]), src.ocr([gutter, 0, 1, 1])]);
      tokens = [...left, ...right];
    }
    tokens = orderTokens(tokens);
    ocrMs = Date.now() - started;
  }

  const marked = withDiagramMarkers(tokens, boxes, scanned);
  // Squares need to be about 50 pixels wide for the occupancy analysis.
  const large = marked.diagrams.length ? await src.gray(2400) : null;
  const diagrams = marked.diagrams.map((d) => ({ ...d, occupied: large && occupancy(large, d.box) }));

  return {
    source: scanned ? 'ocr' : 'text-layer',
    tokens: marked.tokens,
    diagrams,
    imageSize: pageRenderSize(marked.tokens, await src.aspect()),
    mayHaveChess: pageMayHaveChess(marked.tokens, diagrams.length),
    ocrMs,
    detectMs,
  };
}

export interface ReadOptions extends CallOptions {
  diagramModel?: string;
  diagramReasoningEffort?: ReasoningEffort;
}

export interface DiagramCheck {
  id: string;
  attempts: number;
  /** Squares where the final reading still disagrees with the pixels; null if not measured. */
  mismatches: number | null;
  /** Pieces whose colour was taken from the pixels instead of the model. */
  corrected: number;
  problems: string[];
}

export interface PageResult {
  perception: PagePerception;
  usage: Usage;
  /** Wall-clock time of the page call and of the slowest diagram call; they run side by side. */
  pageMs: number;
  diagramMs: number;
  checks: DiagramCheck[];
}

const addUsage = (a: Usage, b: Usage): Usage => ({
  promptTokens: a.promptTokens + b.promptTokens,
  completionTokens: a.completionTokens + b.completionTokens,
  reasoningTokens: a.reasoningTokens + b.reasoningTokens,
  cost: a.cost + b.cost,
});

/** The model stage: one call for the page's moves, and one per diagram on a close crop, side by side. */
export async function readPreparedPage(src: PageSource, prepared: PreparedPage, pageNumber: number, opts: ReadOptions): Promise<PageResult> {
  const pageCall = src.jpeg(prepared.imageSize).then((image) => readPage(prepared.tokens, image, opts));
  const diagramCalls = prepared.diagrams.map(async (d) => {
    const crop = await src.crop(d.box, 900, 0.12);
    return readDiagramChecked(crop, d.occupied, {
      ...opts,
      model: opts.diagramModel ?? opts.model,
      reasoningEffort: opts.diagramReasoningEffort ?? opts.reasoningEffort,
    });
  });
  const [page, ...read] = await Promise.all([pageCall, ...diagramCalls]);

  // Diagrams are the ones found locally and nothing else: drop any the model claims beyond those.
  const known = new Set(prepared.diagrams.map((d) => d.id));
  const items = page.value.items.filter((i) => i.k !== 'diagram' || known.has(i.m));

  // Side to move: what the crop shows wins; otherwise what the page call read from a caption.
  const captionSide = new Map(items.filter((i) => i.k === 'diagram').map((i) => [i.m, i.s]));
  const diagrams: PerceivedDiagram[] = prepared.diagrams.map((d, i) => ({
    id: d.id,
    box: d.box,
    rows: read[i]!.reading.rows,
    bottom: read[i]!.reading.bottom,
    to_move: read[i]!.reading.to_move ?? captionSide.get(d.id) ?? null,
    ...(read[i]!.mismatches || read[i]!.problems.length ? { doubtful: true as const } : {}),
  }));

  return {
    perception: { page: pageNumber, page_kind: page.value.page_kind, items, diagrams },
    usage: read.reduce((u, r) => addUsage(u, r.usage), page.usage),
    pageMs: page.ms,
    diagramMs: Math.max(0, ...read.map((r) => r.ms)),
    checks: prepared.diagrams.map((d, i) => ({
      id: d.id,
      attempts: read[i]!.attempts,
      mismatches: read[i]!.mismatches,
      corrected: read[i]!.corrected,
      problems: read[i]!.problems,
    })),
  };
}

/**
 * Read a page's moves again, with a fresh page call and the diagrams left as they are: for a page
 * whose first reading went wrong in many places at once. Diagram items are kept to the ones found
 * locally, as in `readPreparedPage`.
 */
export async function rereadPageItems(src: PageSource, prepared: PreparedPage, opts: CallOptions): Promise<{ items: PerceivedItem[]; usage: Usage }> {
  const page = await readPage(prepared.tokens, await src.jpeg(prepared.imageSize), opts);
  const known = new Set(prepared.diagrams.map((d) => d.id));
  return { items: page.value.items.filter((i) => i.k !== 'diagram' || known.has(i.m)), usage: page.usage };
}

/**
 * Read one diagram again, more carefully, with the moves the book prints after
 * it as evidence. Returns the new reading in the page's terms; the caller
 * decides whether it is an improvement (see recheck.ts).
 */
export async function rereadDiagram(
  src: PageSource,
  diagram: PreparedDiagram,
  previous: PerceivedDiagram,
  continuation: string,
  opts: ReadOptions,
): Promise<{ diagram: PerceivedDiagram; usage: Usage }> {
  const crop = await src.crop(diagram.box, 900, 0.12);
  const result = await readDiagram(
    crop,
    { occupied: diagram.occupied, continuation },
    { ...opts, model: opts.diagramModel ?? opts.model, reasoningEffort: 'medium' },
  );
  const { reading } = applyColours(result.value, diagram.occupied);
  return {
    diagram: { ...previous, rows: reading.rows, bottom: reading.bottom, to_move: reading.to_move ?? previous.to_move },
    usage: result.usage,
  };
}

/**
 * Read one move again from a magnified crop of where it is printed. Returns
 * null when the move has no place on the page to crop.
 */
export async function rereadMove(
  src: PageSource,
  prepared: PreparedPage,
  item: PerceivedItem,
  context: MoveContext,
  opts: ReadOptions,
): Promise<{ m: string; usage: Usage } | null> {
  const byId = new Map(prepared.tokens.map((t) => [t.id, t]));
  const tokens = item.t.map((id) => byId.get(id)).filter((t): t is Token => t !== undefined);
  const last = tokens[tokens.length - 1];
  if (!last) return null;
  // A move can break across lines (its number at one line's end); crop the line that holds the move itself.
  const sameLine = tokens.filter((t) => Math.min(t.box[3], last.box[3]) - Math.max(t.box[1], last.box[1]) > 0.5 * (last.box[3] - last.box[1]));
  const box: FracBox = [
    Math.min(...sameLine.map((t) => t.box[0])),
    Math.min(...sameLine.map((t) => t.box[1])),
    Math.max(...sameLine.map((t) => t.box[2])),
    Math.max(...sameLine.map((t) => t.box[3])),
  ];
  // Wide enough to show the neighbouring words, and large enough that a line of print is about 64 pixels tall.
  const margin = 0.8;
  const pixelAspect = ((box[2] - box[0]) / (box[3] - box[1])) * (await src.aspect());
  const targetPx = Math.round(Math.min(1400, Math.max(240, 64 * (1 + 2 * margin) * pixelAspect)));
  const crop = await src.crop(box, targetPx, margin);
  const result = await readMove(crop, context, { ...opts, reasoningEffort: 'low' });
  return { m: result.value, usage: result.usage };
}

/** The result for a page that needs no model call. */
export function emptyPage(pageNumber: number): PagePerception {
  return { page: pageNumber, page_kind: 'prose', items: [], diagrams: [] };
}
