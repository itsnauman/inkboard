// Stage 2: turn per-page perception into game trees.
//
// Pure and deterministic: no network, no DOM. It can be re-run over a whole book
// in milliseconds whenever the rules below improve.
//
// A book becomes a list of fragments. A fragment is a tree of positions rooted
// either at the initial position (a full game) or at a diagram. Every move the
// vision model reported is replayed with chess rules; a move that cannot be
// played legally anywhere sensible is left unresolved rather than guessed.

import type { ItemKind, PagePerception, PerceivedItem, Side } from '../perceive/types.ts';
import {
  START_PLACEMENT,
  cleanSan,
  diagramPlacement,
  makeFen,
  placementDistance,
  placementOf,
  plyOf,
  tryMove,
  turnOf,
  withTurn,
  type Played,
} from './board.ts';
import { descriptiveMatches, parseDescriptive, type DescriptiveMove } from './descriptive.ts';
import { resolvePlan, type PlanShape } from './plan.ts';

export interface ItemRef {
  page: number;
  index: number;
}

export interface TreeNode {
  id: number;
  fragment: number;
  parent: number | null;
  children: number[];
  /** Position after `san` was played (for a root: the starting position). */
  fen: string;
  san: string | null;
  /** Squares the move went from and to (for a root: null). */
  move: [string, string] | null;
  /** Half-moves from the fragment root. */
  depth: number;
  main: boolean;
  /** Where on the pages this move is printed. A move can be printed more than once. */
  refs: ItemRef[];
}

export interface Fragment {
  id: number;
  root: number;
  origin: 'start' | 'diagram';
  /** Half-moves played before the root position; null until a numbered move fixes it. */
  rootPly: number | null;
  page: number;
}

export type LinkStatus =
  | 'placed' // move replayed legally
  | 'repaired' // corrected a confusable character or a misprinted move number
  | 'unresolved' // move could not be placed
  | 'plan' // idea move, drawn as arrows
  | 'checkpoint' // diagram equals a position already in the tree
  | 'misread' // diagram is one square off a position in the tree
  | 'root' // diagram or game heading that started a fragment
  | 'unused' // diagram or game heading nothing was attached to
  | 'invalid'; // diagram the model returned in an unusable form

/** What became of one perceived item: the bridge from a place on the page to the tree. */
export interface Link extends ItemRef {
  kind: ItemKind;
  status: LinkStatus;
  node?: number;
  reason?: string;
  plan?: PlanShape;
  /** For an unplaced move with more than one legal correction: those corrections, to choose between. */
  candidates?: string[];
}

export interface Assembly {
  nodes: TreeNode[];
  fragments: Fragment[];
  links: Link[];
}

interface PendingRoot {
  kind: 'start' | 'diagram';
  placement: string;
  turn: Side | null;
  link: Link;
  page: number;
  /** Moves placed in the fragment being read since this root appeared. */
  age: number;
  /** Bracket depth it was printed at. */
  depth?: number;
}

/**
 * A diagram that opens a new position is followed at once by its own moves. If
 * the text has carried on with the old line instead, the diagram belongs to that
 * line (printed ahead of the text, or misread) and must not capture a later move.
 */
const ROOT_EXPIRES_AFTER = 2;

type Attachment =
  | { type: 'node'; parent: TreeNode; played: Played; target: number | null }
  | { type: 'root'; pending: PendingRoot; rootFen: string; rootPly: number | null; played: Played };

type Context = { node: TreeNode } | { pending: PendingRoot } | null;

/** A move to place: as converted to SAN, and for a book in descriptive notation, as printed. */
interface MoveSpec {
  san: string;
  printed: DescriptiveMove | null;
}

/**
 * Play the move in `fen`, if it means a legal move there. A move printed in descriptive
 * notation is read against the position; the SAN it was converted to only chooses
 * between readings that are all legal.
 */
function playIn(fen: string, spec: MoveSpec): Played | null {
  if (!spec.printed) return tryMove(fen, spec.san);
  const matches = descriptiveMatches(fen, spec.printed);
  if (matches.length === 0) return null;
  const asConverted = tryMove(fen, spec.san);
  const san = asConverted && matches.includes(asConverted.san) ? asConverted.san : matches.length === 1 ? matches[0]! : null;
  return san ? tryMove(fen, san) : null;
}

export const otherFile: Record<string, string> = { b: 'h', h: 'b', c: 'e', e: 'c' };

/**
 * Other readings of `san` worth trying when it is illegal as read: a commonly
 * confused file letter in the destination square, or a different piece (small
 * figurine symbols are easy to mistake for one another).
 */
export function confusableVariants(san: string): string[] {
  const out: string[] = [];
  const m = san.match(/^(.*)([a-h])([1-8])([^a-h1-8]*)$/);
  const swap = m && otherFile[m[2]!];
  if (m && swap) out.push(`${m[1]}${swap}${m[3]}${m[4]}`);
  // In scans the descender of a g is often lost. King moves are very
  // constrained: require a unique legal correction before using it.
  if (/^Kx?e[1-8]$/.test(san)) out.push(san.replace('e', 'g'));
  // The same in the file that says which of two pieces moved: "25.Red3" read as "25.Rcd3".
  const from = san.match(/^([KQRBN])([a-h])(x?[a-h][1-8].*)$/);
  const fromSwap = from && otherFile[from[2]!];
  if (from && fromSwap) out.push(`${from[1]}${fromSwap}${from[3]}`);
  if (/^[KQRBN]/.test(san)) {
    for (const piece of 'KQRBN') if (piece !== san[0]) out.push(piece + san.slice(1));
  } else if (/^[a-h][1-8]/.test(san)) {
    // A figurine that was not seen at all leaves what looks like a pawn move.
    for (const piece of 'KQRBN') out.push(piece + san);
  }
  // A capture sign read where there is none, or missed where there is one.
  if (san.includes('x')) out.push(san.replace('x', ''));
  else if (/^[KQRBN][a-h1-8]?[a-h][1-8]/.test(san)) out.push(san.replace(/([a-h][1-8][+#]?)$/, 'x$1'));
  out.push(...wingVariants(san));
  return [...new Set(out)].filter((v) => v !== san);
}

/** The same file on the other wing: a and h, b and g, c and f, d and e. */
const mirrorFile = (file: string): string => String.fromCharCode(201 - file.charCodeAt(0));

/**
 * Old books name files by the piece that starts on them ("P-B5", "K-Kt3"), which
 * leaves open whether the queen's or the king's side is meant: B5 is c5 or f5.
 * A conversion to algebraic notation made without the position in mind often
 * picks the wrong wing. These are the readings with the other wing chosen.
 */
function wingVariants(san: string): string[] {
  const m = san.match(/^([KQRBN]?)([a-h]?)([1-8]?)(x?)([a-h])([1-8])(.*)$/);
  if (!m) return [];
  const [, piece, fromFile, fromRank, takes, toFile, toRank, rest] = m as unknown as [string, string, string, string, string, string, string, string];
  const build = (from: string, to: string) => `${piece}${from}${fromRank}${takes}${to}${toRank}${rest}`;
  const out = [build(fromFile, mirrorFile(toFile))];
  if (fromFile) out.push(build(mirrorFile(fromFile), toFile), build(mirrorFile(fromFile), mirrorFile(toFile)));
  return out;
}

/**
 * A note about a position the text has not reached yet ("27.Kf1 (after 28...e4 29.fxe4 ...)
 * Rg8 28.Bf2"): its moves wait until the line gets there.
 */
interface HeldNote {
  entries: { item: PerceivedItem; link: Link }[];
  /** Plies of the position the note's first move is played from (both sides when its number gives no side). */
  targets: number[];
  depth: number;
}

/** How far past a held note's position the line may go before the note is given up. */
const HELD_NOTE_SLACK = 8;

interface SavedLine {
  cursor: TreeNode | null;
  frag: Fragment | null;
  mainTip: TreeNode | null;
  /** Set when the bracketed line reached a diagram printed before it: the text goes on from there. */
  toDiagram?: true;
}
/** How far back along the line a move mentioned again without its number is looked for. */
const RECENT_MOVES = 6;
/** How many squares a diagram whose reading is in doubt may differ from the position just reached. */
const DOUBTFUL_DIAGRAM_SLACK = 6;

class Builder {
  nodes: TreeNode[] = [];
  fragments: Fragment[] = [];
  links: Link[] = [];

  private frag: Fragment | null = null;
  private cursor: TreeNode | null = null;
  private mainTip: TreeNode | null = null;
  /** Diagrams and game headings seen but not yet used as a root, oldest first. */
  private pending: PendingRoot[] = [];
  /** The position most recently shown or reached; plan moves refer to it. */
  private context: Context = null;
  private curDepth = 0;
  /**
   * saved[d] is where the line stood when the text went from depth d into a bracket, with the
   * fragment and main line it was in: a bracket can start a different game ("(1 d4 Nf6 2 c4 c5
   * ...)"), and leaving it returns to the game being read.
   */
  private saved: SavedLine[] = [];
  private planChain: string | null = null;
  private currentPage = 0;
  private held: HeldNote[] = [];
  /** The note whose moves are being set aside as they are read. */
  private holding: HeldNote | null = null;
  private replaying = false;
  /**
   * Set while reading moves tagged main that branch off the main line (another game cited in the
   * text, which the model may tag main because it was really played): they continue each other,
   * but the main line is where the book's own main moves resume.
   */
  private offMain = false;
  /** The last node placed by a main-tagged move: where a run of them that left the main line has got to. */
  private runTip: TreeNode | null = null;
  /** Where the line being read stood before the last move that did not continue it. */
  private previousLine: TreeNode | null = null;
  /** The threat just shown as an idea, which the text may go on to play out. */
  private threat: { at: TreeNode; san: string; mover: Side } | null = null;
  /**
   * The move before could not be placed. The next one then most likely continues that broken
   * line, so it is not taken for a threat (which would hide the misreading behind it).
   */
  private afterFailure = false;

  run(pages: PagePerception[]): Assembly {
    for (const page of pages) {
      this.currentPage = page.page;
      const offset = this.links.length;
      if (page.gapBefore) this.reset();
      page.items.forEach((item, index) => {
        const link: Link = { page: page.page, index, kind: item.k, status: 'unresolved' };
        this.links.push(link);
        if (item.k === 'game') this.onGame(page, link);
        else if (item.k === 'diagram') this.onDiagram(page, item, link);
        else if (item.k === 'plan') this.onPlan(item, link);
        else this.onMove(item, link, page.items);
        if (item.k === 'main' || item.k === 'var') this.afterFailure = link.status === 'unresolved';
        else if (item.k !== 'plan') this.afterFailure = false;
      });
      // A game introduction may mention a later move before the score
      // begins. Link only an exact number, side and SAN in that same game.
      const start = page.items.findIndex((item) => item.k === 'game');
      if (start > 0 && page.page === 1) {
        for (let i = 0; i < start; i++) {
          const link = this.links[offset + i];
          const item = page.items[i];
          if (link.status !== 'unresolved' || item.k !== 'var' || !item.n || !item.s) continue;
          for (let j = start + 1; j < page.items.length; j++) {
            const candidate = page.items[j];
            if (candidate.k === 'game' || candidate.k === 'diagram') break;
            if (candidate.k !== 'main' || candidate.m !== item.m || candidate.n !== item.n || candidate.s !== item.s) continue;
            const played = this.links[offset + j];
            if (played.status === 'placed') {
              link.node = played.node;
              link.status = 'placed';
              link.reason = undefined;
            }
            break;
          }
        }
      }
    }
    return { nodes: this.nodes, fragments: this.fragments, links: this.links };
  }

  private reset(): void {
    this.frag = null;
    this.cursor = null;
    this.mainTip = null;
    this.offMain = false;
    this.previousLine = null;
    this.threat = null;
    this.afterFailure = false;
    this.pending = [];
    this.context = null;
    this.curDepth = 0;
    this.saved = [];
    this.planChain = null;
    this.held = [];
    this.holding = null;
  }

  private node(id: number): TreeNode {
    return this.nodes[id]!;
  }

  private plyAt(n: TreeNode): number | null {
    return this.frag?.rootPly == null ? null : this.frag.rootPly + n.depth;
  }

  // --- game headings and diagrams -------------------------------------------------

  private onGame(page: PagePerception, link: Link): void {
    link.status = 'unused';
    const root: PendingRoot = { kind: 'start', placement: START_PLACEMENT, turn: 'w', link, page: page.page, age: 0 };
    this.pending.push(root);
    this.context = { pending: root };
    this.planChain = null;
  }

  private onDiagram(page: PagePerception, item: PerceivedItem, link: Link): void {
    this.planChain = null;
    const diagram = page.diagrams.find((d) => d.id === item.m);
    const placement = diagram ? diagramPlacement(diagram) : null;
    if (!diagram || !placement) {
      link.status = 'invalid';
      link.reason = diagram ? 'board is not 8 rows of 8 squares' : `no diagram with id ${item.m}`;
      return;
    }
    const match = this.closestNode(placement, diagram.doubtful ? DOUBTFUL_DIAGRAM_SLACK : 1);
    if (match) {
      link.status = match.distance === 0 ? 'checkpoint' : 'misread';
      link.node = match.node.id;
      this.context = { node: match.node };
      // Diagrams are never printed inside brackets. One outside them that shows where a bracketed
      // line ended (a game cited in brackets, then a diagram of where it led) closes the bracket,
      // and the text goes on from it as its main line.
      if (item.d < this.curDepth) {
        this.curDepth = item.d;
        this.saved.length = item.d;
        this.frag = this.fragments[match.node.fragment]!;
        this.cursor = match.node;
        match.node.main = true;
        this.mainTip = match.node;
        this.offMain = false;
      }
      return;
    }
    link.status = 'unused';
    const root: PendingRoot = { kind: 'diagram', placement, turn: diagram.to_move, link, page: page.page, age: 0, depth: item.d };
    this.pending.push(root);
    this.context = { pending: root };
  }

  /**
   * A node of the current fragment showing this placement exactly, or failing
   * that one square off. One square off means a misread diagram: a legal move
   * always changes at least two squares. A diagram whose reading is in doubt may
   * be up to `slack` squares off the position the text has just reached.
   */
  private closestNode(placement: string, slack: number): { node: TreeNode; distance: number } | null {
    if (!this.frag) return null;
    const inFragment = this.nodes.filter((n) => n.fragment === this.frag!.id).reverse();
    const runTip = this.offMain && this.runTip?.fragment === this.frag.id ? this.runTip : null;
    const reached = [this.mainTip, runTip, this.cursor].filter((n): n is TreeNode => n !== null);
    const ordered = [...reached, ...inFragment];
    let near: { node: TreeNode; distance: number } | null = null;
    for (const n of ordered) {
      const distance = placementDistance(placementOf(n.fen), placement);
      if (distance === 0) return { node: n, distance };
      const allowed = reached.includes(n) ? slack : 1;
      if (distance <= allowed && (!near || distance < near.distance)) near = { node: n, distance };
    }
    return near;
  }

  // --- moves ---------------------------------------------------------------------

  /**
   * A note can omit the ellipsis or print an adjacent move number.
   * Keep the printed SAN. Only continue the active note if the next
   * printed number confirms the correction and all three moves replay
   * without any other repairs.
   */
  private misnumbered(item: PerceivedItem, index: number, items: PerceivedItem[], usual: Attachment | null): Attachment | null {
    if (item.k !== 'var' || !item.n || !item.s || item.p || !this.cursor || this.afterFailure || usual?.type === 'root') return null;
    // Ideas in a parenthetical aside draw arrows without advancing the variation.
    let previous = index - 1;
    while (items[previous]?.k === 'plan' && items[previous].d > item.d) previous--;
    if (items[previous]?.k !== 'var') return null;
    const target = this.plyAt(this.cursor);
    if (target === null || Math.abs(plyOf(item.n, item.s) - target) > 2 || target === plyOf(item.n, item.s)) return null;
    const next = items[index + 1], last = items[index + 2];
    if (next?.k !== 'var' || last?.k !== 'var' || next.d !== item.d || last.d !== item.d || next.p || last.p) return null;
    if (!next.n || !next.s || plyOf(next.n, next.s) !== target + 1 || (last.n && !this.targetsOf(last).includes(target + 2))) return null;
    const continues = (first: Played) => {
      const second = tryMove(first.fen, cleanSan(next.m));
      return second && tryMove(second.fen, cleanSan(last.m));
    };
    if (usual && continues(usual.played)) return null;
    const played = tryMove(this.cursor.fen, cleanSan(item.m));
    return played && continues(played) ? { type: 'node', parent: this.cursor, played, target } : null;
  }

  /**
   * A long digression can leave the line an author returns to several
   * branches back. Where the move number fixes a ply, compare the following
   * printed replies at that ply. Switch only for a unique longer legal run,
   * never on a single move that happens to fit.
   */
  private resumeVariation(item: PerceivedItem, index: number, items: PerceivedItem[], usual: Attachment | null): Attachment | null {
    if (!this.frag || this.frag.rootPly === null || !item.n || !item.s || item.k !== 'var' || item.p || usual?.type === 'root') return usual;
    // Closing a bracket explicitly restores the outer line. Respect it
    // whenever legal. For nested notes printed at the same italic depth,
    // require at least four legal plies to override a failed return.
    const closed = index > 0 && items[index - 1].d > item.d;
    if (closed && usual) return usual;
    const target = plyOf(item.n, item.s);
    // A threat is a move one ply ahead of the current position. Let
    // asThreat and fromThreat handle it before searching unrelated lines.
    if (!usual && this.cursor && target === this.plyAt(this.cursor)! + 1) return usual;
    const depth = target - this.frag.rootPly;
    const line: string[] = [];
    for (let i = index; i < items.length && line.length < 8; i++) {
      const move = items[i];
      if (move.d !== item.d || move.k !== 'var' || move.p || (move.n && !this.targetsOf(move).includes(target + line.length))) break;
      line.push(cleanSan(move.m));
    }
    if (line.length < 2) return usual;
    const candidates: TreeNode[] = [];
    for (let i = this.nodes.length - 1; i >= this.frag.root && i >= this.nodes.length - 80; i--) {
      const n = this.nodes[i];
      if (n.fragment === this.frag.id && n.depth === depth && n !== usual?.parent && n.san !== '--') candidates.push(n);
    }
    if (!candidates.length) return usual;
    const length = (first: Played) => {
      let played = first;
      for (let i = 1; i < line.length; i++) {
        const next = tryMove(played.fen, line[i]);
        if (!next) return i;
        played = next;
      }
      return line.length;
    };
    const original = usual ? length(usual.played) : 0;
    if (original === line.length) return usual;
    let best = Math.max(closed ? 3 : 1, original);
    let selected = usual;
    for (const parent of candidates) {
      const played = tryMove(parent.fen, line[0]);
      if (!played) continue;
      const count = length(played);
      if (count > best) {
        best = count;
        selected = { type: 'node', parent, played, target };
      } else if (count === best) selected = usual;
    }
    return selected;
  }

  private onMove(item: PerceivedItem, link: Link, items?: PerceivedItem[]): void {
    this.enterDepth(item.d);
    if (this.holdWithNote(item, link)) return;
    const san = cleanSan(item.m);
    const spec: MoveSpec = { san, printed: item.p ? parseDescriptive(item.p) : null };

    const usual = this.findAttachment(spec, item, true);
    const exact = items ? this.resumeVariation(item, link.index, items, usual) : usual;
    const corrected = items && this.misnumbered(item, link.index, items, exact);
    if (corrected) {
      link.reason = 'Move number corrected from the following replies';
      return this.commit(corrected, item, link, 'repaired');
    }
    // "1.Nf3" right after a diagram that fitted nothing, and legal only as another first move of the
    // game before: a new game whose heading was missed, with the diagram showing a position from it.
    if (exact && this.newGameAfterDiagram(exact, item)) {
      const opening = this.asUnmarkedGameStart(spec, item);
      if (opening) return this.commit(opening, item, link, 'placed');
    }
    if (exact) return this.commit(exact, item, link, 'placed');
    const afterThreat = this.fromThreat(spec, item);
    if (afterThreat) return this.commit(afterThreat, item, link, 'placed');

    // Readings that take the move as printed come before any that alter it.
    if (this.asThreat(san, item, link, false)) return;
    const opening = this.asUnmarkedGameStart(spec, item);
    if (opening) return this.commit(opening, item, link, 'placed');

    // Corrections work on the SAN: a descriptive move that fits nowhere may have been misread itself.
    const repairs = confusableVariants(san)
      .map((v) => this.findAttachment({ san: v, printed: null }, item))
      .filter((a): a is Attachment => a !== null);
    if (repairs.length === 1) return this.commit(repairs[0]!, item, link, 'repaired');
    // Several corrections are legal, so none can be chosen here; a closer look at the print can.
    if (repairs.length > 1) link.candidates = [...new Set(repairs.map((r) => r.played.san))];
    // Last, a threat the opponent's last move has just parried: a correction comes first, since a
    // misread move is far more common than a note about what the last move prevented.
    else if (this.asThreat(san, item, link, true)) return;

    // An unnumbered move that continues nothing is usually an idea mentioned in passing ("...d6 and ...e5").
    if (item.n === null && this.context) {
      this.onPlan(item, link);
      if (link.plan && link.plan.arrows.length > 0) {
        link.reason = 'not a continuation; shown as an idea';
        return;
      }
      link.plan = undefined;
      link.node = undefined;
    }

    // A move the line has just played, named again in a comment on it ("...f5 was a mistake"):
    // show the position it made.
    // Only with its side given ("..."): an unnumbered move in a run of them is a reply, not a mention.
    // And only while the line is sound: after a failure it is more likely a reply that failed too.
    if (item.n === null && item.s && this.cursor && !this.afterFailure) {
      const earlier = this.recentMove(san, item.s);
      if (earlier) {
        link.status = 'placed';
        link.node = earlier.id;
        return;
      }
    }

    link.status = 'unresolved';
    link.reason = !this.frag && this.pending.length === 0 ? 'no position to start from' : 'not legal in any candidate position';
    this.holdIfAhead(item, link);
  }

  /**
   * Only a bracketed note is held. Books without a marked main line read every move as a
   * side line; holding those would swallow the rest of the text after one misread move.
   */
  private inNote(item: PerceivedItem): boolean {
    return item.k !== 'main' && item.d > 0;
  }

  private targetsOf(item: PerceivedItem): number[] {
    if (item.n == null) return [];
    return item.s ? [plyOf(item.n, item.s)] : [plyOf(item.n, 'w'), plyOf(item.n, 'b')];
  }

  /** A numbered note move that could not be placed and lies beyond the next move: wait for the line to get there. */
  private holdIfAhead(item: PerceivedItem, link: Link): void {
    if (this.replaying || !this.cursor || !this.inNote(item)) return;
    const at = this.plyAt(this.cursor);
    const targets = this.targetsOf(item);
    if (at == null || targets.length === 0 || Math.min(...targets) <= at + 1) return;
    link.reason = 'about a position later in the text, which was never reached';
    this.holding = { entries: [{ item, link }], targets, depth: item.d };
    this.held.push(this.holding);
  }

  /** While a note is held, the moves continuing it are held with it rather than read against the current line. */
  private holdWithNote(item: PerceivedItem, link: Link): boolean {
    const note = this.holding;
    if (!note) return false;
    const at = this.cursor && this.plyAt(this.cursor);
    const targets = this.targetsOf(item);
    // Leaving the note's bracket, returning to the main line, or a move about the
    // position at hand all end the note.
    const aboutNow = at != null && targets.length > 0 && Math.min(...targets) <= at + 1;
    if (item.d < note.depth || !this.inNote(item) || aboutNow) {
      this.holding = null;
      return false;
    }
    link.status = 'unresolved';
    link.reason = 'continues a note about a position later in the text, which was never reached';
    note.entries.push({ item, link });
    return true;
  }

  /** The line has just reached `node`: play any held note that starts from it, then return to where the line was. */
  private releaseHeld(node: TreeNode): void {
    const at = this.plyAt(node);
    if (at == null || this.replaying) return;
    this.held = this.held.filter((note) => Math.min(...note.targets) + HELD_NOTE_SLACK > at);
    for (const note of [...this.held]) {
      if (!note.targets.includes(at)) continue;
      // Pending roots are not restored: a replay never consumes one (see fromPendingRoot), and a
      // diagram it matched as a checkpoint must stay matched.
      const saved = { frag: this.frag, cursor: this.cursor, mainTip: this.mainTip, context: this.context, curDepth: this.curDepth, saved: this.saved, planChain: this.planChain, holding: this.holding };
      this.replaying = true;
      this.cursor = node;
      this.curDepth = note.depth;
      this.saved = Array.from({ length: note.depth }, () => ({ cursor: node, frag: this.frag, mainTip: this.mainTip }));
      for (const { item, link } of note.entries) {
        link.reason = undefined;
        link.candidates = undefined;
        this.onMove(item, link);
      }
      this.replaying = false;
      Object.assign(this, saved);
      if (note.entries[0]!.link.status === 'placed' || note.entries[0]!.link.status === 'repaired') {
        this.held = this.held.filter((h) => h !== note);
      }
    }
  }

  /**
   * "1.b7 (threatening 2.b8=Q)": a numbered move by the side that has just moved
   * is a threat, not part of the line. Show it as an arrow on the current position.
   */
  private asThreat(san: string, item: PerceivedItem, link: Link, parried: boolean): boolean {
    if (!this.cursor || item.n == null || this.afterFailure) return false;
    // A threat by the side that just moved, or (`parried`) one the opponent's last move has just
    // parried (a note that the opponent's last move stopped a capture the text then names), shown in
    // the position it was made in.
    const at = !parried ? this.cursor : this.cursor.parent === null ? null : this.node(this.cursor.parent);
    const ply = at && this.plyAt(at);
    if (!at || ply == null) return false;
    const mover: Side = turnOf(at.fen) === 'w' ? 'b' : 'w';
    if ((item.s && item.s !== mover) || plyOf(item.n, mover) !== ply + 1) return false;
    const shape = resolvePlan(at.fen, san, mover);
    if (shape.arrows.length === 0) return false;
    link.status = 'plan';
    link.reason = 'threat';
    link.plan = shape;
    link.node = at.id;
    this.threat = { at, san, mover };
    return true;
  }

  /**
   * "1.e4" that fits nowhere else but is legal from the initial position starts
   * a game, even when nothing on the page marked it as one.
   */
  private newGameAfterDiagram(att: Attachment, item: PerceivedItem): boolean {
    if (item.n !== 1 || item.s === 'b' || att.type !== 'node') return false;
    if (!this.context || !('pending' in this.context) || this.context.pending.kind !== 'diagram') return false;
    return att.parent.parent === null && this.frag?.origin === 'start';
  }

  private asUnmarkedGameStart(spec: MoveSpec, item: PerceivedItem): Attachment | null {
    if (item.n !== 1 || item.s === 'b') return null;
    const rootFen = makeFen(START_PLACEMENT, 'w');
    const played = playIn(rootFen, spec);
    if (!played) return null;
    const link: Link = { page: -1, index: -1, kind: 'game', status: 'unused' };
    const pending: PendingRoot = { kind: 'start', placement: START_PLACEMENT, turn: 'w', link, page: -1, age: 0 };
    return { type: 'root', pending, rootFen, rootPly: 0, played };
  }

  /** The move `san` by `side` among the last few moves of the line being read. */
  private recentMove(san: string, side: Side): TreeNode | null {
    for (let n: TreeNode | null = this.cursor, steps = 0; n?.san && steps < RECENT_MOVES; n = n.parent === null ? null : this.node(n.parent), steps++) {
      const mover: Side = turnOf(n.fen) === 'w' ? 'b' : 'w';
      if (cleanSan(n.san) === san && side === mover) return n;
    }
    return null;
  }

  /** Track bracket nesting: leaving a bracket returns the line to where it was when the bracket opened. */
  private enterDepth(d: number): void {
    if (d > this.curDepth) {
      for (let level = this.curDepth; level < d; level++) this.saved[level] = { cursor: this.cursor, frag: this.frag, mainTip: this.mainTip };
    } else if (d < this.curDepth) {
      const back = this.saved[d];
      if (back?.cursor) {
        this.cursor = back.cursor;
        // The bracket started another game: back to the one being read, and its main line.
        if (back.frag && back.frag !== this.frag) {
          this.frag = back.frag;
          this.mainTip = back.mainTip;
        }
        // Or it led to a diagram printed before it, from which the text goes on as its main line.
        if (back.toDiagram) {
          this.mainTip = back.mainTip;
          this.offMain = false;
        }
      }
      this.saved.length = d;
    }
    this.curDepth = d;
  }

  /** `exactOnly`: the move as printed, not a correction of it, which may also go back to the previous line. */
  private findAttachment(spec: MoveSpec, item: PerceivedItem, exactOnly = false): Attachment | null {
    const targets: (number | null)[] =
      item.n == null ? [null] : item.s ? [plyOf(item.n, item.s)] : [plyOf(item.n, 'w'), plyOf(item.n, 'b')];

    for (const target of targets) {
      const direct = () => this.inFragment(spec, item, target, true);
      const walked = () => this.inFragment(spec, item, target, false);
      const roots = () => this.fromPendingRoot(spec, item, target);
      const back = () => (exactOnly ? this.inPreviousLine(spec, target) : null);

      let order: (() => Attachment | null)[];
      if (target === null) {
        // An unnumbered move continues the line, unless a diagram was just shown.
        order = this.context && 'pending' in this.context ? [roots, direct] : [direct];
      } else if (item.n === 1) {
        // Numbering restarted: a fresh diagram or game heading is the likelier start.
        order = [roots, direct, walked, back];
      } else {
        // Otherwise the line being read comes first, including alternatives to its earlier moves.
        order = [direct, walked, roots, back];
      }
      for (const attempt of order) {
        const found = attempt();
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * Places in the current fragment where this move could go.
   * direct: straight continuation of the line being read (or of the main line).
   * walked: an alternative to a move played earlier, found by walking back up
   * the line to the position with the right move number.
   */
  private inFragment(spec: MoveSpec, item: PerceivedItem, target: number | null, direct: boolean): Attachment | null {
    if (!this.frag || !this.cursor) return null;
    const cursor = this.cursor;
    const mainTip = this.mainTip && this.mainTip !== cursor ? this.mainTip : null;
    const isMain = item.k === 'main';

    const attempt = (parent: TreeNode): Attachment | null => {
      const played = playIn(parent.fen, spec);
      return played ? { type: 'node', parent, played, target } : null;
    };
    const firstLegal = (parents: TreeNode[]): Attachment | null => {
      for (const parent of parents) {
        const found = attempt(parent);
        if (found) return found;
      }
      return null;
    };

    // A main move normally continues the main line. Inside a run of main-tagged moves that left
    // it, the run itself comes first, then the main line.
    // The run goes on from its own last move, not from an alternative to it mentioned in passing
    // since then (a game move, a sentence naming another move at the same turn, then the reply).
    const runTip = this.runTip && this.runTip.fragment === this.frag.id ? this.runTip : null;
    const mainStarts = (): TreeNode[] => {
      if (!mainTip) return [cursor];
      const starts = this.offMain ? [runTip ?? cursor, mainTip, cursor] : [mainTip, cursor];
      return [...new Set(starts)];
    };

    if (target === null || this.frag.rootPly === null) {
      // No numbering to steer by: only a plain continuation is trustworthy.
      if (!direct) return null;
      const side: Side | null = target === null ? item.s : target % 2 ? 'b' : 'w';
      const starts = isMain ? mainStarts() : [cursor];
      return firstLegal(starts.filter((n) => !side || turnOf(n.fen) === side));
    }

    const atTarget = (n: TreeNode) => this.plyAt(n) === target;
    /** Positions with the right move number on the way back up from `start`. */
    const above = (start: TreeNode, includeStart: boolean): TreeNode[] => {
      const out: TreeNode[] = [];
      for (let p: TreeNode | null = start; p; p = p.parent === null ? null : this.node(p.parent)) {
        if (atTarget(p) && (includeStart || p !== start)) out.push(p);
      }
      return out;
    };

    if (direct) {
      const starts = isMain ? mainStarts() : [cursor];
      return firstLegal(starts.filter(atTarget));
    }
    // A note's move is first looked for along the note itself, and only then along the main line.
    const walked = isMain
      ? [...(mainTip ? above(mainTip, false) : []), ...above(cursor, false)]
      : [...above(cursor, false), ...(mainTip ? above(mainTip, true) : [])];
    return firstLegal(walked);
  }

  /**
   * A numbered move that fits nowhere along the line being read may continue the line read just
   * before it, or be an alternative to one of its last moves: a move, a comparison naming another
   * line in between, then a bracket about the first move rather than the one compared with.
   */
  private inPreviousLine(spec: MoveSpec, target: number | null): Attachment | null {
    const end = this.previousLine;
    if (target === null || !end || !this.frag || end.fragment !== this.frag.id) return null;
    // At the line's end, or an alternative to one of its last few moves (a reply, a sentence
    // comparing it with another line, then a second reply to the same move).
    for (let n: TreeNode | null = end, steps = 0; n && steps < 6; n = n.parent === null ? null : this.node(n.parent), steps++) {
      if (this.plyAt(n) !== target) continue;
      const played = playIn(n.fen, spec);
      return played ? { type: 'node', parent: n, played, target } : null;
    }
    return null;
  }

  /**
   * The first move of a line that plays out a threat just mentioned, to show why it is no real
   * threat. The threat was made with the other side to move, so the line goes through a pass ("--")
   * and then the threat itself.
   */
  private fromThreat(spec: MoveSpec, item: PerceivedItem): Attachment | null {
    const t = this.threat;
    if (!t || !this.frag || t.at.fragment !== this.frag.id) return null;
    const ply = this.plyAt(t.at);
    if (ply == null) return null;
    const passFen = withTurn(t.at.fen, t.mover);
    const threatPlayed = tryMove(passFen, t.san);
    if (!threatPlayed) return null;
    const replier = turnOf(threatPlayed.fen);
    if (item.s && item.s !== replier) return null;
    const target = item.n == null ? null : plyOf(item.n, replier);
    if (target !== null && target !== ply + 2) return null;
    const played = playIn(threatPlayed.fen, spec);
    if (!played) return null;
    const pass = this.childNode(t.at, passFen, '--', null);
    const threatNode = this.childNode(pass, threatPlayed.fen, threatPlayed.san, [threatPlayed.from, threatPlayed.to]);
    return { type: 'node', parent: threatNode, played, target };
  }

  /** The child of `parent` reached by `san`, made if it is not there yet. */
  private childNode(parent: TreeNode, fen: string, san: string, move: [string, string] | null): TreeNode {
    const existing = parent.children.map((id) => this.node(id)).find((c) => c.san === san);
    if (existing) return existing;
    const node: TreeNode = { id: this.nodes.length, fragment: parent.fragment, parent: parent.id, children: [], fen, san, move, depth: parent.depth + 1, main: false, refs: [] };
    this.nodes.push(node);
    parent.children.push(node.id);
    return node;
  }

  /** Could this move be the first move from a diagram or game heading that is waiting to be used? */
  private fromPendingRoot(spec: MoveSpec, item: PerceivedItem, target: number | null): Attachment | null {
    // A held note is about a position in the line being read; it cannot start a new fragment.
    if (this.replaying) return null;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const pending = this.pending[i]!;
      if (pending.age >= ROOT_EXPIRES_AFTER) continue;
      const implied: Side | null = target === null ? item.s : target % 2 ? 'b' : 'w';
      if (pending.turn && implied && pending.turn !== implied) continue;
      if (pending.kind === 'start' && target !== null && target !== 0) continue;
      const turns: Side[] = pending.turn ? [pending.turn] : implied ? [implied] : ['w', 'b'];
      for (const turn of turns) {
        const rootFen = makeFen(pending.placement, turn, target ?? 0);
        const played = playIn(rootFen, spec);
        if (played) {
          const rootPly = pending.kind === 'start' ? 0 : target;
          return { type: 'root', pending, rootFen, rootPly, played };
        }
      }
    }
    return null;
  }

  private commit(att: Attachment, item: PerceivedItem, link: Link, status: 'placed' | 'repaired'): void {
    let parent: TreeNode;
    if (att.type === 'root') {
      parent = this.startFragment(att, item);
    } else {
      parent = att.parent;
      if (this.frag!.rootPly === null && att.target !== null) this.frag!.rootPly = att.target - parent.depth;
    }

    // A reading changed by the local repair, with no new look at the print, is a correction.
    if (item.guess) status = 'repaired';
    let child = parent.children.map((id) => this.node(id)).find((c) => c.san === att.played.san);
    if (!child) {
      child = {
        id: this.nodes.length,
        fragment: parent.fragment,
        parent: parent.id,
        children: [],
        fen: att.played.fen,
        san: att.played.san,
        move: [att.played.from, att.played.to],
        depth: parent.depth + 1,
        main: false,
        refs: [],
      };
      this.nodes.push(child);
      parent.children.push(child.id);
    }
    child.refs.push({ page: link.page, index: link.index });
    // A main-tagged move that is an alternative to a main move already in place cannot be the main
    // line itself: it is another game or line cited in the text.
    // Nor can one that continues a side line: the main line never runs on from a variation.
    // A game whose moves so far were all read as a side line has no main line yet: the first main
    // move makes its own line the main line.
    if (item.k === 'main' && !parent.main && !this.hasMainLine(parent.fragment)) {
      for (let n: TreeNode | null = parent; n && !n.main; n = n.parent === null ? null : this.node(n.parent)) n.main = true;
    }
    const branchesOff =
      item.k === 'main' && (!parent.main || parent.children.some((id) => id !== child!.id && this.node(id).main));
    if (item.k === 'main' && !branchesOff) {
      child.main = true;
      this.mainTip = child;
    }
    // Notes inside the cited game leave the run as it is; the next main move decides.
    if (item.k === 'main') this.offMain = branchesOff;
    if (item.k === 'main') this.runTip = child;
    if (this.cursor && parent !== this.cursor) this.previousLine = this.cursor;
    this.threat = null;
    this.cursor = child;
    this.context = { node: child };
    this.planChain = null;
    link.status = status;
    link.node = child.id;
    if (att.type === 'node') for (const p of this.pending) p.age++;
    this.matchPendingDiagrams(child);
    this.releaseHeld(child);
  }

  /** Whether any move of the fragment is on its main line. */
  private hasMainLine(fragment: number): boolean {
    const root = this.node(this.fragments[fragment]!.root);
    return root.children.some((id) => this.node(id).main);
  }

  private startFragment(att: Extract<Attachment, { type: 'root' }>, item: PerceivedItem): TreeNode {
    const frag: Fragment = {
      id: this.fragments.length,
      root: this.nodes.length,
      origin: att.pending.kind,
      rootPly: att.rootPly,
      page: att.pending.page >= 0 ? att.pending.page : this.currentPage,
    };
    const root: TreeNode = {
      id: this.nodes.length,
      fragment: frag.id,
      parent: null,
      children: [],
      fen: att.rootFen,
      san: null,
      move: null,
      depth: 0,
      main: true,
      refs: [],
    };
    this.fragments.push(frag);
    this.nodes.push(root);
    att.pending.link.status = 'root';
    att.pending.link.node = root.id;

    this.frag = frag;
    this.cursor = root;
    this.mainTip = root;
    // A diagram printed ahead of a game's score (a test position, then the game's moves up to it)
    // waits for the game to reach it; it stays only as a checkpoint, too old by now to start a line
    // of its own.
    this.pending = this.pending
      .filter((p) => p !== att.pending && p.kind === 'diagram' && att.pending.kind === 'start')
      .map((p) => ({ ...p, age: ROOT_EXPIRES_AFTER }));
    this.curDepth = item.d;
    // Started inside a bracket: leaving it returns to the line the bracket was opened in, if any.
    this.saved = Array.from({ length: item.d }, (_, level) => (this.saved[level]?.cursor ? this.saved[level]! : { cursor: root, frag, mainTip: root }));
    return root;
  }

  /** A diagram printed ahead of the text becomes a checkpoint once the moves catch up with it. */
  private matchPendingDiagrams(node: TreeNode): void {
    this.pending = this.pending.filter((p) => {
      if (p.kind !== 'diagram') return true;
      const distance = placementDistance(placementOf(node.fen), p.placement);
      if (distance > 1) return true;
      p.link.status = distance === 0 ? 'checkpoint' : 'misread';
      p.link.node = node.id;
      // A diagram, then the game it comes from in brackets (1.d4 d5 2.c4 e6), then 3.Nc3: the
      // bracket gave the moves that led to the diagram, and when it closes the text goes on from it.
      if (p.depth !== undefined && p.depth < this.curDepth) {
        for (let level = p.depth; level < this.curDepth; level++) {
          this.saved[level] = { cursor: node, frag: this.fragments[node.fragment]!, mainTip: node, toDiagram: true };
        }
      }
      return false;
    });
  }

  // --- plans ---------------------------------------------------------------------

  private onPlan(item: PerceivedItem, link: Link): void {
    const ctx = this.context;
    if (!ctx) {
      link.reason = 'no position to draw on';
      return;
    }
    const fen = 'node' in ctx ? ctx.node.fen : makeFen(ctx.pending.placement, ctx.pending.turn ?? 'w');
    const shape = resolvePlan(fen, item.m, item.s, this.planChain);
    this.planChain = shape.after;
    link.status = 'plan';
    link.plan = shape;
    if ('node' in ctx) link.node = ctx.node.id;
  }
}

export function assemble(pages: PagePerception[]): Assembly {
  return new Builder().run(pages);
}

export interface AssemblyStats {
  lineMoves: number;
  placed: number;
  repaired: number;
  unresolved: number;
  plans: number;
  plansWithArrows: number;
  diagrams: number;
  diagramCheckpoints: number;
  diagramRoots: number;
  diagramMisread: number;
  diagramUnused: number;
  diagramInvalid: number;
}

/**
 * Whether a page seems to continue a line from the page before it: a move with nothing to start
 * from, or a line move that fails before the page's first game heading or diagram (moves about a
 * diagram on the previous page, whose first move happens to fit the opening position too).
 */
export function continuesEarlierPage(links: Link[]): boolean {
  let beforeStart = true;
  for (const l of links) {
    if (l.status === 'unresolved' && l.reason === 'no position to start from') return true;
    if (l.kind === 'game' || l.kind === 'diagram') beforeStart = false;
    if (beforeStart && (l.kind === 'main' || l.kind === 'var') && l.status === 'unresolved') return true;
  }
  return false;
}

export function summarize(links: Link[]): AssemblyStats {
  const count = (pred: (l: Link) => boolean) => links.filter(pred).length;
  const isLine = (l: Link) => l.kind === 'main' || l.kind === 'var';
  const isDiagram = (l: Link) => l.kind === 'diagram';
  return {
    lineMoves: count(isLine),
    placed: count((l) => isLine(l) && l.status === 'placed'),
    repaired: count((l) => isLine(l) && l.status === 'repaired'),
    unresolved: count((l) => isLine(l) && l.status === 'unresolved'),
    plans: count((l) => l.kind === 'plan'),
    plansWithArrows: count((l) => l.kind === 'plan' && (l.plan?.arrows.length ?? 0) > 0),
    diagrams: count(isDiagram),
    diagramCheckpoints: count((l) => isDiagram(l) && l.status === 'checkpoint'),
    diagramRoots: count((l) => isDiagram(l) && l.status === 'root'),
    diagramMisread: count((l) => isDiagram(l) && l.status === 'misread'),
    diagramUnused: count((l) => isDiagram(l) && l.status === 'unused'),
    diagramInvalid: count((l) => isDiagram(l) && l.status === 'invalid'),
  };
}
