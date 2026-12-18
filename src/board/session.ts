// What the floating board is showing: a line of moves through the tree and a
// place in it, a single position with arrows (an idea move, a lone diagram), or
// the reader's own moves branching off either of those.
// Pure logic, no DOM: the window draws whatever this describes.

import { Chess, DEFAULT_POSITION } from 'chess.js';
import type { Assembly, ItemRef, Link, TreeNode } from '../assemble/assemble.ts';
import { diagramPlacement, makeFen } from '../assemble/board.ts';
import { formatLine, pathTo } from '../assemble/line.ts';
import type { PerceivedDiagram } from '../perceive/types.ts';

const refOrder = (r: ItemRef) => r.page * 100000 + r.index;

/** The printing of `node` closest to `near` in reading order. A move restated elsewhere has several. */
export function nearestRef(node: TreeNode, near: ItemRef): ItemRef | null {
  let best: ItemRef | null = null;
  for (const r of node.refs) {
    if (!best || Math.abs(refOrder(r) - refOrder(near)) < Math.abs(refOrder(best) - refOrder(near))) best = r;
  }
  return best;
}

/**
 * The line a reader means when they click a move: everything from the start of
 * the fragment up to that move, and then on along the same printed line. At a
 * branch the continuation is the reply printed next after the current move,
 * except that the main line stays on the main line.
 */
export function lineThrough(a: Assembly, nodeId: number, clicked: ItemRef): TreeNode[] {
  const line = pathTo(a, nodeId);
  let node = a.nodes[nodeId];
  let at = clicked;
  while (node && node.children.length) {
    const children = node.children.map((id) => a.nodes[id]!);
    const here = refOrder(at);
    const after = (c: TreeNode) => Math.min(...c.refs.map(refOrder).filter((o) => o > here), Infinity);
    const next: TreeNode =
      (node.main && children.find((c) => c.main)) || children.reduce((best, c) => (after(c) < after(best) ? c : best));
    line.push(next);
    at = nearestRef(next, at) ?? at;
    node = next;
  }
  return line;
}

export interface LineView {
  kind: 'line';
  fragment: number;
  /** Position before the first move of `line`. */
  startFen: string;
  line: TreeNode[];
  /** -1 is the start position; otherwise the index in `line` of the move just played. */
  index: number;
  /** The mark that was clicked, kept so the view can be rebuilt when the tree changes. */
  origin: ItemRef;
  text: string[];
}

export interface StillView {
  kind: 'still';
  fen: string;
  arrows: [string, string][];
  circles: string[];
  caption: string;
  /** No page is selected when the reader starts with an independent board. */
  origin: ItemRef | null;
}

export function startingBoard(): StillView {
  return { kind: 'still', fen: DEFAULT_POSITION, arrows: [], circles: [], caption: 'Starting position', origin: null };
}

/** A move the reader played on the board. */
export interface OwnMove {
  san: string;
  /** Position after the move. */
  fen: string;
  move: [string, string];
}

/** The reader's own moves, branching from a place in the book. */
export interface ExploreView {
  kind: 'explore';
  /** Where the reader left the book; "back to book" returns here. */
  base: LineView | StillView;
  moves: OwnMove[];
  /** -1 is the book position; otherwise the index in `moves` of the move just played. */
  index: number;
  origin: ItemRef | null;
}

export type View = LineView | StillView | ExploreView;

/** Move texts for the strip, with numbers where a reader would print them: ["1.Bh3", "Nd8", "2.Ng5"]. */
function stripTexts(a: Assembly, line: TreeNode[]): string[] {
  if (!line.length) return [];
  // Formatted as one run so that a Black move is numbered only where the run starts with it.
  return formatLine(a.fragments[line[0]!.fragment]!, line).split(' ');
}

/** Work out what to show for a clicked mark. Null when there is nothing to show (an unplaced move). */
export function viewFor(a: Assembly, link: Link, diagram: PerceivedDiagram | undefined, text: string): LineView | StillView | null {
  const origin: ItemRef = { page: link.page, index: link.index };

  if (link.status === 'plan' && link.plan) {
    return { kind: 'still', fen: link.plan.fen, arrows: link.plan.arrows, circles: link.plan.circles, caption: `Idea: ${text}`, origin };
  }

  if (link.node !== undefined && (link.status === 'placed' || link.status === 'repaired' || link.kind === 'diagram')) {
    const node = a.nodes[link.node]!;
    const root = a.nodes[a.fragments[node.fragment]!.root]!;
    const line = lineThrough(a, node.id, origin);
    return {
      kind: 'line',
      fragment: node.fragment,
      startFen: root.fen,
      line,
      index: node.depth - 1,
      origin,
      text: stripTexts(a, line),
    };
  }

  // A diagram nothing was played from: just show it.
  if (link.kind === 'diagram' && diagram) {
    const placement = diagramPlacement(diagram);
    if (placement) {
      return { kind: 'still', fen: makeFen(placement, diagram.to_move ?? 'w'), arrows: [], circles: [], caption: 'Diagram', origin };
    }
  }
  return null;
}

/** The position a view is currently showing, the move that led to it, and the book node if it is one. */
export function shown(view: View): { fen: string; lastMove: [string, string] | null; node: TreeNode | null } {
  if (view.kind === 'explore') {
    const own = view.index >= 0 ? view.moves[view.index]! : null;
    return own ? { fen: own.fen, lastMove: own.move, node: null } : shown(view.base);
  }
  if (view.kind === 'still') return { fen: view.fen, lastMove: null, node: null };
  const node = view.index >= 0 ? view.line[view.index]! : null;
  return { fen: node ? node.fen : view.startFen, lastMove: node?.move ?? null, node };
}

export type StepTarget =
  | 'next'
  | 'prev'
  | 'start'
  | 'end'
  | 'book' // leave the reader's own moves and return to where they left the book
  | { book: number } // a move of the book line, by index
  | { own: number }; // one of the reader's own moves, by index

/** Move within a view; returns the same view object when nothing changes. */
export function step(view: View, to: StepTarget): View {
  if (view.kind === 'explore') {
    if (to === 'book' || to === 'start') return view.base;
    if (typeof to === 'object' && 'book' in to) return step(view.base, to);
    const target = to === 'next' ? view.index + 1 : to === 'prev' ? view.index - 1 : to === 'end' ? view.moves.length - 1 : to.own;
    // Stepping back past the first own move lands on the book position, which ends the excursion.
    if (target < 0) return view.base;
    const index = Math.min(view.moves.length - 1, target);
    return index === view.index ? view : { ...view, index };
  }
  if (view.kind !== 'line' || to === 'book' || (typeof to === 'object' && 'own' in to)) return view;
  const target =
    to === 'next' ? view.index + 1 : to === 'prev' ? view.index - 1 : to === 'start' ? -1 : to === 'end' ? view.line.length - 1 : to.book;
  const index = Math.max(-1, Math.min(view.line.length - 1, target));
  return index === view.index ? view : { ...view, index };
}

/** Squares each piece of the side to move may go to; empty when the position cannot be played from. */
export function legalMoves(fen: string): Map<string, string[]> {
  const dests = new Map<string, string[]>();
  try {
    for (const m of new Chess(fen).moves({ verbose: true })) {
      const list = dests.get(m.from);
      if (list) list.push(m.to);
      else dests.set(m.from, [m.to]);
    }
  } catch {
    // A misread diagram can be an impossible position; it can be looked at but not played from.
  }
  return dests;
}

/**
 * The reader moved a piece. If that is the book's next move, the book line
 * simply advances. Otherwise it starts, or continues, a line of their own.
 * A pawn reaching the last rank becomes a queen. Returns the same view if the
 * move is not legal.
 */
export function play(view: View, from: string, to: string): View {
  let chess: Chess;
  let own: OwnMove;
  try {
    chess = new Chess(shown(view).fen);
    const made = chess.move({ from, to, promotion: 'q' });
    own = { san: made.san, fen: chess.fen(), move: [made.from, made.to] };
  } catch {
    return view;
  }

  if (view.kind === 'line') {
    const next = view.line[view.index + 1];
    if (next && next.san === own.san) return step(view, 'next');
    return { kind: 'explore', base: view, moves: [own], index: 0, origin: view.origin };
  }
  if (view.kind === 'still') return { kind: 'explore', base: view, moves: [own], index: 0, origin: view.origin };

  // Already exploring: replaying the next own move just steps forward; anything else replaces what followed.
  if (view.moves[view.index + 1]?.san === own.san) return { ...view, index: view.index + 1 };
  return { ...view, moves: [...view.moves.slice(0, view.index + 1), own], index: view.index + 1 };
}

/** The reader's own moves as strip texts, numbered from the position they branched off. */
export function ownTexts(view: ExploreView): string[] {
  let before = shown(view.base).fen;
  return view.moves.map((m, i) => {
    const [, turn, , , , fullmove] = before.split(' ');
    before = m.fen;
    return turn === 'w' ? `${fullmove}.${m.san}` : i === 0 ? `${fullmove}...${m.san}` : m.san;
  });
}
