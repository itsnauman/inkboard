// Analysis of the open book: a queue that perceives pages as they are read,
// the cache it fills, the game trees assembled from everything read so far,
// and the highlights that follow from them.

import { assemble, continuesEarlierPage, type Assembly, type Link } from '../assemble/assemble.ts';
import { lineTo } from '../assemble/line.ts';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { OpenRouterError } from '../perceive/openrouter.ts';
import {
  PIPELINE_VERSION,
  emptyPage,
  needsModel,
  localPreview,
  pageMayHaveChess,
  preparePage,
  readPreparedPage,
  rereadDiagram,
  rereadMove,
  rereadPageItems,
  type PreparedPage,
} from '../perceive/pipeline.ts';
import { MOVE_REREADS_PER_PASS, recheckDiagrams, recheckMoves, recheckPages, repairLocally } from '../perceive/recheck.ts';
import type { PagePerception, Token } from '../perceive/types.ts';
import { getPages, putPage, type PageRecord } from '../store/books.ts';
import type { Settings } from '../store/settings.ts';
import type { Chip, Mark, PageView } from './overlay.ts';
import { pdfjsSource } from './page-source.ts';

export type PageState =
  | { kind: 'idle' }
  | { kind: 'queued' }
  | { kind: 'looking' } // local work: rendering, finding diagrams, OCR
  | { kind: 'reading' } // waiting for the model
  | { kind: 'done' }
  | { kind: 'no-key' }
  | { kind: 'error'; message: string };

/** What a highlight points back to: one item of one page's reading. */
export interface MarkRef {
  page: number;
  index: number;
}

/** Pages worked on at once. Each page is itself one page call plus a call per diagram. */
const CONCURRENCY = 3;
/** How far back to read, unasked, to find where the game on the current page began. */
const MAX_BACKFILL = 3;

type Box = Token['box'];

/** Boxes covering a move's tokens: one per printed line, since a move can break across lines. */
function lineBoxes(tokens: Token[]): Box[] {
  const boxes: Box[] = [];
  for (const t of [...tokens].sort((a, b) => a.id - b.id)) {
    const last = boxes[boxes.length - 1];
    const overlap = last ? Math.min(last[3], t.box[3]) - Math.max(last[1], t.box[1]) : 0;
    if (last && overlap > 0.5 * (t.box[3] - t.box[1]) && t.box[0] >= last[0]) {
      last[2] = Math.max(last[2], t.box[2]);
      last[1] = Math.min(last[1], t.box[1]);
      last[3] = Math.max(last[3], t.box[3]);
    } else {
      boxes.push([...t.box]);
    }
  }
  return boxes;
}

export class BookAnalysis {
  private readonly hash: string;
  private readonly pdf: PDFDocumentProxy;
  private readonly settings: () => Settings;
  private readonly onChange: () => void;

  private readonly records = new Map<number, PageRecord>();
  /** Pages looked at locally but not read by the model (no key yet). */
  private readonly prepared = new Map<number, PreparedPage>();
  private readonly previews = new Map<number, PagePerception>();
  private readonly states = new Map<number, PageState>();
  private readonly backfillDepth = new Map<number, number>();
  private queue: number[] = [];
  /** Pages still to read when the whole book was asked for, in the order they will be taken. */
  private backlog: number[] = [];
  private running = 0;
  private stopped = false;
  /** Diagrams ("page:id") that have already had their second look. */
  private readonly rechecked = new Set<string>();
  /** Moves ("page:index") that have already been read again. */
  private readonly rereadMoves = new Set<string>();
  /** Unplaced moves the local repair has already looked at, as "page:index". */
  private readonly repairTried = new Set<string>();
  /** The same for the cautious pass made before the closer looks; not kept between sessions. */
  private readonly repairTriedEarly = new Set<string>();
  /** Pages whose moves have been read a second time whole. */
  private readonly rereadPages = new Set<number>();
  private rechecking = false;
  private recheckWanted = false;

  private assembly: Assembly = { nodes: [], fragments: [], links: [] };
  private linksByPage = new Map<number, Link[]>();
  /** Set when the key is rejected or out of credit; nothing more is sent until settings change. */
  blocked: string | null = null;

  constructor(hash: string, pdf: PDFDocumentProxy, settings: () => Settings, onChange: () => void) {
    this.hash = hash;
    this.pdf = pdf;
    this.settings = settings;
    this.onChange = onChange;
  }

  /** Bring back everything analyzed in earlier sessions. */
  async load(): Promise<void> {
    for (const record of await getPages(this.hash, PIPELINE_VERSION)) {
      // A page once skipped as having no chess (descriptive notation used to be missed) is read again.
      if (!record.prepared.mayHaveChess && pageMayHaveChess(record.prepared.tokens, record.prepared.diagrams.length)) continue;
      this.records.set(record.page, record);
      this.states.set(record.page, { kind: 'done' });
      for (const id of record.rechecked ?? []) this.rechecked.add(`${record.page}:${id}`);
      for (const index of record.rereadMoves ?? []) this.rereadMoves.add(`${record.page}:${index}`);
      for (const index of record.repairTried ?? []) this.repairTried.add(`${record.page}:${index}`);
      if (record.pageReread) this.rereadPages.add(record.page);
    }
    this.reassemble();
    this.onChange();
  }

  /** Stop all work; used when another book is opened. */
  dispose(): void {
    this.stopped = true;
    this.queue = [];
    this.backlog = [];
  }

  get pagesAnalyzed(): number {
    return this.records.size;
  }

  get cost(): number {
    let total = 0;
    for (const r of this.records.values()) total += r.cost;
    return total;
  }

  get tree(): Assembly {
    return this.assembly;
  }

  perception(page: number): PagePerception | undefined {
    return this.records.get(page)?.perception ?? this.previews.get(page);
  }

  /** What became of the item a highlight points at. */
  link(ref: MarkRef): Link | undefined {
    return this.linksByPage.get(ref.page)?.find((l) => l.index === ref.index);
  }

  /** Which way up a fragment's board should be shown: as its opening diagram was printed. */
  orientation(fragment: number): 'white' | 'black' {
    const root = this.assembly.fragments[fragment]?.root;
    const link = this.assembly.links.find((l) => l.kind === 'diagram' && l.status === 'root' && l.node === root);
    if (!link) return 'white';
    const perception = this.perception(link.page);
    const id = perception?.items[link.index]?.m;
    return perception?.diagrams.find((d) => d.id === id)?.bottom ?? 'white';
  }

  state(page: number): PageState {
    return this.states.get(page) ?? { kind: 'idle' };
  }

  /** Ask for pages to be analyzed, most wanted first. They jump ahead of anything already waiting. */
  request(pages: number[]): void {
    const wanted = pages.filter((p) => {
      if (p < 1 || p > this.pdf.numPages) return false;
      const kind = this.state(p).kind;
      return kind === 'idle' || kind === 'queued' || kind === 'error' || (kind === 'no-key' && !!this.settings().apiKey);
    });
    this.queue = [...wanted, ...this.queue.filter((p) => !wanted.includes(p))];
    for (const p of wanted) this.states.set(p, { kind: 'queued' });
    if (wanted.length) this.onChange();
    this.pump();
  }

  // --- the whole book ----------------------------------------------------------------

  /** Pages of the book not yet analyzed. */
  get pagesLeft(): number {
    return this.pdf.numPages - this.records.size;
  }

  /** Whether the rest of the book is being read in the background. */
  get crawling(): boolean {
    return this.backlog.length > 0;
  }

  /**
   * What reading the rest of the book would cost, judged from the pages read so
   * far (which include the ones that needed no model call). Null until a few
   * pages have been read, since one page is no basis for an estimate.
   */
  estimateRest(): { pages: number; perPage: number; total: number } | null {
    if (this.records.size < 3) return null;
    const perPage = this.cost / this.records.size;
    return { pages: this.pagesLeft, perPage, total: perPage * this.pagesLeft };
  }

  /**
   * Read every remaining page in the background, starting from `fromPage` and
   * wrapping round to the front of the book. Pages the reader turns to still
   * jump the queue.
   */
  readWholeBook(fromPage: number): void {
    const order: number[] = [];
    for (let i = 0; i < this.pdf.numPages; i++) order.push(((fromPage - 1 + i) % this.pdf.numPages) + 1);
    this.backlog = order.filter((p) => {
      const kind = this.state(p).kind;
      return kind === 'idle' || kind === 'error' || kind === 'no-key';
    });
    this.onChange();
    this.pump();
  }

  pauseWholeBook(): void {
    this.backlog = [];
    this.onChange();
  }

  /** The key changed: forget the block and anything that failed for want of a key. */
  settingsChanged(): void {
    this.blocked = null;
    for (const [page, state] of this.states) {
      if (state.kind === 'no-key' || state.kind === 'error') this.states.set(page, { kind: 'idle' });
    }
    this.onChange();
    // Pages asked for while blocked are still waiting in the queue.
    this.pump();
  }

  private pump(): void {
    while (!this.stopped && !this.blocked && this.running < CONCURRENCY) {
      // Pages the reader asked for come first; the whole-book backlog fills the remaining capacity.
      let page = this.queue.shift();
      while (page === undefined && this.backlog.length) {
        const next = this.backlog.shift()!;
        const kind = this.state(next).kind;
        if (kind === 'idle' || kind === 'error' || kind === 'no-key') page = next;
      }
      if (page === undefined) return;
      this.running++;
      void this.process(page).finally(() => {
        this.running--;
        this.pump();
        // Second looks wait until no page is being read: a page still missing (one read backwards
        // for context arrives after the page that needs it) leaves gaps that make sound readings
        // look wrong and wrong readings look right.
        if (this.running === 0 && this.queue.length === 0) void this.recheck();
      });
    }
  }

  private setState(page: number, state: PageState): void {
    this.states.set(page, state);
    this.onChange();
  }

  private async process(page: number): Promise<void> {
    let keyUsed = '';
    try {
      this.setState(page, { kind: 'looking' });
      const src = pdfjsSource(this.pdf, page);
      const prepared = this.prepared.get(page) ?? (await preparePage(src));
      this.prepared.set(page, prepared);
      if (this.stopped) return;

      if (!prepared.mayHaveChess) {
        await this.finish(page, prepared, emptyPage(page), 0);
        return;
      }
      const { apiKey } = this.settings();
      const remote = needsModel(prepared);
      if (remote && !this.previews.has(page)) {
        const partial = localPreview(prepared, page);
        if (partial) {
          this.previews.set(page, partial);
          this.reassemble();
          if (prepared.score) this.backfill(page);
        }
      }
      if (!apiKey && remote) {
        this.setState(page, { kind: 'no-key' });
        return;
      }
      keyUsed = apiKey;
      if (remote) this.setState(page, { kind: 'reading' });
      const result = await readPreparedPage(src, prepared, page, { apiKey, reasoningEffort: 'low' });
      if (this.stopped) return;
      await this.finish(page, prepared, result.perception, result.usage.cost);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // A failure with a key that has since been replaced says nothing about the new one.
      if (e instanceof OpenRouterError && e.fatal && keyUsed === this.settings().apiKey) {
        // A bad key or an empty balance will fail every page the same way; stop asking.
        this.blocked =
          e.status === 402 ? 'OpenRouter is out of credit' : e.status === 403 ? 'Your OpenRouter key has reached its spending limit' : 'OpenRouter rejected the API key';
        for (const p of this.queue) this.states.set(p, { kind: 'idle' });
        this.queue = [];
        this.backlog = [];
      }
      this.setState(page, { kind: 'error', message });
    }
  }

  private async finish(page: number, prepared: PreparedPage, perception: PagePerception, cost: number): Promise<void> {
    const record: PageRecord = { hash: this.hash, page, version: PIPELINE_VERSION, prepared, perception, cost, at: Date.now() };
    this.records.set(page, record);
    this.prepared.delete(page);
    this.previews.delete(page);
    await putPage(record);
    this.states.set(page, { kind: 'done' });
    this.reassemble();
    this.backfill(page);
    this.onChange();
  }

  /** Every page read so far, in order, marked where one does not follow on from the one before. */
  private orderedPerceptions(includePreviews = false): PagePerception[] {
    const pages = [...this.records.keys(), ...(includePreviews ? this.previews.keys() : [])].sort((a, b) => a - b);
    let previous = -10;
    return pages.map((p) => {
      const perception = { ...this.perception(p)!, gapBefore: p !== previous + 1 };
      previous = p;
      return perception;
    });
  }

  /**
   * Second look at diagrams whose following moves did not replay: read each
   * once more with those moves as evidence, and keep the reading if it makes
   * more of them legal. Runs in the background after pages arrive.
   */
  private async recheck(): Promise<void> {
    this.recheckWanted = true;
    if (this.rechecking) return;
    this.rechecking = true;
    try {
      while (this.recheckWanted && !this.stopped && !this.blocked) {
        this.recheckWanted = false;
        const passStart = performance.now();
        const { apiKey } = this.settings();
        const touched = new Set<number>();
        if (!apiKey) {
          await this.repairLocallyAndKeep(touched, true);
          for (const page of touched) await putPage(this.records.get(page)!);
          if (touched.size) {
            this.reassemble();
            this.onChange();
          }
          return;
        }
        const result = await recheckDiagrams(this.orderedPerceptions(), this.rechecked, async (suspect) => {
          const record = this.records.get(suspect.page)!;
          const again = await rereadDiagram(
            pdfjsSource(this.pdf, suspect.page),
            record.prepared.diagrams.find((d) => d.id === suspect.diagramId)!,
            record.perception.diagrams.find((d) => d.id === suspect.diagramId)!,
            suspect.continuation,
            { apiKey },
          );
          // Recorded only once the call has succeeded: a failed call is retried on a later pass.
          touched.add(suspect.page);
          record.rechecked = [...(record.rechecked ?? []), suspect.diagramId];
          record.cost += again.usage.cost;
          return { diagram: again.diagram, cost: again.usage.cost };
        });
        if (this.stopped) return;
        for (const { page, diagram } of result.improved) {
          const record = this.records.get(page)!;
          record.perception = { ...record.perception, diagrams: record.perception.diagrams.map((d) => (d.id === diagram.id ? diagram : d)) };
        }

        // Moves that do not replay because one a little before them was misread legally, or a
        // bracket was put a move early: corrected locally, with no model call, before any closer
        // look, so the closer looks are not spent on moves that fail only because of them.
        await this.repairLocallyAndKeep(touched, false);
        if (this.stopped) return;

        // Then single moves that still do not replay: read each again from a magnified crop.
        const moves = await recheckMoves(this.orderedPerceptions(), this.rereadMoves, async (suspect) => {
          const record = this.records.get(suspect.page)!;
          // A clean digital SAN has already been read verbatim. Looking at
          // its pixels again can't resolve an ambiguous branch in the notes.
          if (record.perception.verbatim) return null;
          const again = await rereadMove(pdfjsSource(this.pdf, suspect.page), record.prepared, record.perception.items[suspect.index]!, suspect, { apiKey });
          // Recorded only once the call has succeeded (or found nothing to crop, which will not change).
          touched.add(suspect.page);
          record.rereadMoves = [...(record.rereadMoves ?? []), suspect.index];
          if (!again) return null;
          record.cost += again.usage.cost;
          return { m: again.m, cost: again.usage.cost };
        });
        if (this.stopped) return;
        // New readings, and any local corrections made together with them.
        for (const changed of moves.pages) {
          const record = this.records.get(changed.page)!;
          if (record.perception.items !== changed.items) {
            record.perception = { ...record.perception, items: changed.items };
            touched.add(changed.page);
          }
        }
        // Again once every suspect has had its closer look, for what the new readings uncovered.
        if (moves.reread < MOVE_REREADS_PER_PASS) {
          await this.repairLocallyAndKeep(touched, true);
          if (this.stopped) return;

          // Last, a page still replaying badly after all that was most likely read badly as a whole:
          // read it once more, and if the new reading is kept, give it its own second looks.
          const whole = await recheckPages(this.orderedPerceptions(), this.rereadPages, async (page) => {
            const record = this.records.get(page)!;
            if (record.perception.verbatim && !this.linksByPage.get(page)?.some((l) => l.kind === 'main' && l.status !== 'placed')) return null;
            const again = await rereadPageItems(pdfjsSource(this.pdf, page), record.prepared, { apiKey, reasoningEffort: 'low' });
            touched.add(page);
            record.pageReread = true;
            record.cost += again.usage.cost;
            return { items: again.items, cost: again.usage.cost };
          });
          if (this.stopped) return;
          if (whole.reread) console.debug(`Inkboard: pages read again whole ${whole.reread}, kept ${whole.improved.join(',') || 'none'}`);
          for (const page of whole.improved) {
            const record = this.records.get(page)!;
            record.perception = { ...record.perception, verbatim: undefined, items: whole.pages.find((p) => p.page === page)!.items };
            // The items are new, so what was tried on the old ones says nothing about them.
            record.rereadMoves = [];
            record.repairTried = [];
            for (const set of [this.rereadMoves, this.repairTried, this.repairTriedEarly]) {
              for (const key of [...set]) if (key.startsWith(`${page}:`)) set.delete(key);
            }
            this.recheckWanted = true;
          }
        }

        // A pass that used its whole allowance may have left suspects untried: go round again.
        // Each move is read again at most once, so this ends.
        if (moves.reread >= MOVE_REREADS_PER_PASS) this.recheckWanted = true;
        console.debug(`Inkboard: second looks ${moves.reread} re-read, ${moves.improved.length} improved, ${Math.round((performance.now() - passStart) / 1000)}s`);
        for (const page of touched) await putPage(this.records.get(page)!);
        if (touched.size) {
          this.reassemble();
          this.onChange();
        }
      }
    } catch (e) {
      // A second look that fails leaves the readings as they were; say why, rather than nothing.
      console.warn('Inkboard: second look at the readings failed', e);
    } finally {
      this.rechecking = false;
    }
  }

  /**
   * Run the local repair over every page read, and keep what it changed and looked at. The cautious
   * pass before the closer looks keeps its own record in memory, so the thorough pass after them
   * still looks at every suspect.
   */
  private async repairLocallyAndKeep(touched: Set<number>, thorough: boolean): Promise<void> {
    const tried = thorough ? this.repairTried : this.repairTriedEarly;
    const before = new Set(this.repairTried);
    const local = await repairLocally(this.orderedPerceptions(), tried, () => new Promise((r) => setTimeout(r, 0)), thorough);
    if (this.stopped) return;
    for (const key of this.repairTried) {
      if (before.has(key)) continue;
      const [page, index] = key.split(':').map(Number) as [number, number];
      const record = this.records.get(page)!;
      record.repairTried = [...(record.repairTried ?? []), index];
      touched.add(page);
    }
    for (const repaired of local.pages) {
      const record = this.records.get(repaired.page)!;
      if (record.perception.items !== repaired.items) {
        record.perception = { ...record.perception, items: repaired.items };
        touched.add(repaired.page);
      }
    }
  }

  /** Rebuild the trees from every page read so far. Cheap, and a new page can change how its neighbours resolve. */
  private reassemble(): void {
    this.assembly = assemble(this.orderedPerceptions(true));
    this.linksByPage = new Map();
    for (const link of this.assembly.links) {
      const list = this.linksByPage.get(link.page);
      if (list) list.push(link);
      else this.linksByPage.set(link.page, [link]);
    }
  }

  /**
   * A page opened in the middle of a game has moves with nothing to start from.
   * Read backwards a few pages, unasked, to find the game's start or a diagram.
   */
  private backfill(page: number): void {
    const depth = this.backfillDepth.get(page) ?? 0;
    const orphaned = continuesEarlierPage(this.linksByPage.get(page) ?? []);
    // While the whole book is being read, the earlier pages are coming anyway.
    if (!orphaned || depth >= MAX_BACKFILL || page <= 1 || this.records.has(page - 1) || this.crawling) return;
    if (!this.settings().autoAnalyze) return;
    this.backfillDepth.set(page - 1, depth + 1);
    this.request([page - 1]);
  }

  // --- what to draw ---------------------------------------------------------------

  view(page: number): PageView {
    return { marks: this.marks(page), chip: this.chip(page) };
  }

  private marks(page: number): Mark[] {
    const prepared = this.records.get(page)?.prepared ?? this.prepared.get(page);
    const perception = this.perception(page);
    if (!prepared) return [];
    // A partial local preview can already have clickable moves beside
    // an unread diagram. Keep the outline for that diagram too.
    const title = this.settings().apiKey ? 'Diagram awaiting analysis' : 'Add an OpenRouter key to analyze this diagram';
    const marks: Mark[] = prepared.diagrams.filter((d) => !perception?.diagrams.some((r) => r.id === d.id))
      .map((d) => ({ kind: 'diagram', box: d.box, title }));
    if (!perception) return marks;
    const byId = new Map(prepared.tokens.map((t) => [t.id, t]));
    for (const link of this.linksByPage.get(page) ?? []) {
      const item = perception.items[link.index]!;
      if (item.k === 'game') continue;
      const tokens = item.t.map((id) => byId.get(id)).filter((t): t is Token => t !== undefined);
      const ref: MarkRef = { page, index: link.index };
      const kind = item.k === 'diagram' ? 'diagram' : link.status === 'plan' ? 'plan' : link.status === 'unresolved' ? 'unresolved' : 'move';
      for (const box of lineBoxes(tokens)) marks.push({ kind, box, title: this.describe(link, item.m), ref });
    }
    return marks;
  }

  private describe(link: Link, text: string): string {
    switch (link.status) {
      case 'placed':
        return lineTo(this.assembly, link.node!);
      case 'repaired':
        if (link.reason) return `${lineTo(this.assembly, link.node!)}\n(${link.reason})`;
        return `${lineTo(this.assembly, link.node!)}\n(printed move read as "${text}"; corrected to the only legal reading)`;
      case 'plan':
        return link.plan?.arrows.length ? `Idea: ${text}` : `Idea: ${text} (could not be placed on the board)`;
      case 'unresolved':
        return `"${text}" could not be placed: ${link.reason ?? 'unknown reason'}`;
      case 'checkpoint':
        return 'Diagram: matches the position reached in the text';
      case 'misread':
        return 'Diagram: read with one square in doubt; the position from the moves is used';
      case 'root':
        return 'Diagram: start of the line that follows';
      case 'invalid':
        return `Diagram could not be read: ${link.reason ?? ''}`;
      default:
        return 'Diagram';
    }
  }

  private chip(page: number): Chip | null {
    const state = this.state(page);
    switch (state.kind) {
      case 'queued':
        return { text: 'Waiting…', tone: 'busy' };
      case 'looking':
        return { text: 'Looking at page…', tone: 'busy' };
      case 'reading':
        return { text: 'Reading moves…', tone: 'busy' };
      case 'no-key':
        return { text: 'Add key to finish this page', tone: 'ok', clickable: true };
      case 'error':
        return { text: 'Could not read this page. Retry', tone: 'error', title: state.message, clickable: true };
      case 'done': {
        // Read: a check mark and nothing more. Moves that could not be placed are already
        // underlined on the page; the tooltip says so.
        const links = this.linksByPage.get(page) ?? [];
        const unresolved = links.filter((l) => l.status === 'unresolved').length;
        const title = !links.length
          ? 'Page read: no moves on it.'
          : unresolved
            ? `Page read. ${unresolved} ${unresolved === 1 ? 'move' : 'moves'} could not be replayed legally and ${unresolved === 1 ? 'is' : 'are'} underlined in grey.`
            : 'Page read. Every move on it was replayed legally.';
        return { text: unresolved ? `Page read, ${unresolved} not placed` : 'Page read', tone: 'ok', iconOnly: true, title };
      }
      case 'idle':
        return this.settings().autoAnalyze ? null : { text: 'Read this page', tone: 'ok', clickable: true };
    }
  }
}
