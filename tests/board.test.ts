import { describe, expect, it } from 'vitest';
import { assemble } from '../src/assemble/assemble.ts';
import { lineTo } from '../src/assemble/line.ts';
import { legalMoves, nearestRef, ownTexts, play, shown, startingBoard, step, viewFor, type ExploreView, type View } from '../src/board/session.ts';
import { formatScore, unplayable, whiteShare } from '../src/engine/engine.ts';
import type { PagePerception, PerceivedItem } from '../src/perceive/types.ts';

it('allows independent play and reset before any page is analyzed', () => {
  const start = startingBoard();
  const variation = play(play(start, 'e2', 'e4'), 'e7', 'e5');
  expect(variation.origin).toBeNull();
  expect(shown(variation).lastMove).toEqual(['e7', 'e5']);
  expect(shown(step(variation, 'prev')).lastMove).toEqual(['e2', 'e4']);
  expect(step(variation, 'book')).toBe(start);
});

const item = (k: PerceivedItem['k'], m: string, n: number | null = null, s: 'w' | 'b' | null = null): PerceivedItem => ({ t: [], n, s, m, k, d: 0 });

// 1.e4 e5 2.Nf3 (2.f4 exf4) 2...Nc6 3.Bb5, then the idea "Ba4", then 3...a6 and the moves restated on the next page.
const page1: PagePerception = {
  page: 1,
  gapBefore: true,
  page_kind: 'chess',
  diagrams: [],
  items: [
    item('game', ''), // 0
    item('main', 'e4', 1, 'w'), // 1
    item('main', 'e5', 1, 'b'), // 2
    item('main', 'Nf3', 2, 'w'), // 3
    item('var', 'f4', 2, 'w'), // 4
    item('var', 'exf4'), // 5
    item('main', 'Nc6', 2, 'b'), // 6
    item('main', 'Bb5', 3, 'w'), // 7
    item('plan', 'Ba4', null, 'w'), // 8
  ],
};
const page2: PagePerception = {
  page: 2,
  page_kind: 'chess',
  diagrams: [{ id: 'D1', box: [0, 0, 0, 0], rows: ['r.bqkbnr', '.ppp.ppp', 'p.n.....', '.B..p...', '....P...', '.....N..', 'PPPP.PPP', 'RNBQK..R'], bottom: 'white', to_move: 'w' }],
  items: [item('main', 'a6', 3, 'b'), item('diagram', 'D1'), item('var', 'Bb5', 3, 'w')],
};
const tree = assemble([page1, page2]);
const link = (page: number, index: number) => tree.links.find((l) => l.page === page && l.index === index)!;
const view = (page: number, index: number, diagram?: PagePerception['diagrams'][number]): View => {
  const pageData = page === 1 ? page1 : page2;
  return viewFor(tree, link(page, index), diagram, pageData.items[index]!.m)!;
};
const sans = (v: View) => (v.kind === 'line' ? v.line.map((n) => n.san) : []);

describe('the line behind a clicked move', () => {
  it('follows the main line from a main-line move', () => {
    const v = view(1, 2);
    expect(sans(v)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6']);
    expect(v.kind === 'line' && v.index).toBe(1);
    expect(v.kind === 'line' && v.text).toEqual(['1.e4', 'e5', '2.Nf3', 'Nc6', '3.Bb5', 'a6']);
  });

  it('follows a side line from a side-line move, to its end', () => {
    const v = view(1, 4);
    expect(sans(v)).toEqual(['e4', 'e5', 'f4', 'exf4']);
    expect(v.kind === 'line' && v.index).toBe(2);
    expect(shown(v).lastMove).toEqual(['f2', 'f4']);
  });

  it('steps within bounds and reports the position at each step', () => {
    let v = view(1, 4);
    v = step(v, 'next');
    expect(shown(v).node?.san).toBe('exf4');
    expect(step(v, 'next')).toBe(v); // already at the end
    v = step(v, 'start');
    expect(shown(v)).toMatchObject({ lastMove: null, node: null });
    expect(shown(v).fen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w')).toBe(true);
    expect(step(v, 'prev')).toBe(v); // already at the start
    expect(shown(step(v, 'end')).node?.san).toBe('exf4');
    expect(shown(step(v, { book: 0 })).node?.san).toBe('e4');
  });
});

describe('other things that can be clicked', () => {
  it('shows an idea as arrows on the position under discussion, with nothing moved', () => {
    const v = view(1, 8);
    expect(v).toMatchObject({ kind: 'still', arrows: [['b5', 'a4']], caption: 'Idea: Ba4' });
    expect(v.kind === 'still' && v.fen).toBe(tree.nodes[link(1, 7).node!]!.fen);
  });

  it('opens a diagram that matches the game at that point in the game', () => {
    const d = page2.diagrams[0]!;
    expect(link(2, 1).status).toBe('checkpoint');
    const v = view(2, 1, d);
    expect(lineTo(tree, shown(v).node!.id)).toBe('1.e4 e5 2.Nf3 Nc6 3.Bb5 a6');
  });

  it('has nothing to show for a move that could not be placed', () => {
    const lost = assemble([{ ...page1, items: [item('main', 'Qh5', 7, 'w')] }]);
    expect(viewFor(lost, lost.links[0]!, undefined, 'Qh5')).toBeNull();
  });
});

describe('a move printed more than once', () => {
  it('is highlighted where the reader is, not where it first appeared', () => {
    const bb5 = tree.nodes[link(1, 7).node!]!;
    expect(bb5.refs).toHaveLength(2);
    expect(nearestRef(bb5, { page: 2, index: 0 })).toEqual({ page: 2, index: 2 });
    expect(nearestRef(bb5, { page: 1, index: 6 })).toEqual({ page: 1, index: 7 });
  });
});

describe("the reader's own moves", () => {
  // On the board after 1.e4 e5 2.Nf3 (the book goes on 2...Nc6).
  const atNf3 = () => step(view(1, 3), { book: 2 });

  it('advances the book line when the move played is the book move', () => {
    const v = play(atNf3(), 'b8', 'c6');
    expect(v.kind).toBe('line');
    expect(shown(v).node?.san).toBe('Nc6');
  });

  it('starts a line of the reader\'s own on any other move, and can return to the book', () => {
    let v = play(atNf3(), 'g8', 'f6');
    expect(v.kind).toBe('explore');
    expect(shown(v)).toMatchObject({ lastMove: ['g8', 'f6'], node: null });
    v = play(v, 'f3', 'e5');
    expect(ownTexts(v as ExploreView)).toEqual(['2...Nf6', '3.Nxe5']);

    // Stepping back within the reader's moves, then playing something else, replaces what followed.
    v = step(v, 'prev');
    v = play(v, 'd2', 'd4');
    expect(ownTexts(v as ExploreView)).toEqual(['2...Nf6', '3.d4']);

    const back = step(v, 'book');
    expect(back.kind).toBe('line');
    expect(shown(back).node?.san).toBe('Nf3');
    // Stepping back past the first own move is the same as returning to the book.
    expect(step(step(v, 'prev'), 'prev')).toBe(back);
  });

  it('ignores an illegal move and promotes to a queen', () => {
    const v = atNf3();
    expect(play(v, 'e8', 'e6')).toBe(v);
    const promo: View = { kind: 'still', fen: '8/P6k/8/8/8/8/8/K7 w - - 0 1', arrows: [], circles: [], caption: 'Diagram', origin: { page: 1, index: 0 } };
    expect(shown(play(promo, 'a7', 'a8')).fen.startsWith('Q7/')).toBe(true);
  });

  it('offers only legal destinations, and none in an impossible position', () => {
    expect(legalMoves(shown(atNf3()).fen).get('b8')?.sort()).toEqual(['a6', 'c6']);
    expect(legalMoves('8/8/8/8/8/8/8/8 w - - 0 1').size).toBe(0);
  });
});

describe('engine helpers', () => {
  it('says why a position cannot be analyzed', () => {
    expect(unplayable('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')).toBeNull();
    expect(unplayable('8/8/8/8/8/8/8/K7 w - - 0 1')).toBe('not a legal position'); // no black king
    expect(unplayable('7k/8/8/8/8/8/8/K6R w - - 0 1')).toBe('not a legal position'); // Black left in check with White to move
    expect(unplayable('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')).toBe('stalemate');
    expect(unplayable('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1')).toBe('checkmate');
  });

  it('formats scores and sizes the bar from White\'s side', () => {
    expect(formatScore({ cp: 90 })).toBe('+0.9');
    expect(formatScore({ cp: -230 })).toBe('-2.3');
    expect(formatScore({ mate: -2 })).toBe('#-2');
    expect(whiteShare({ cp: 0 })).toBeCloseTo(0.5);
    expect(whiteShare({ cp: 300 })).toBeGreaterThan(0.7);
    expect(whiteShare({ mate: 3 })).toBe(1);
    expect(whiteShare({ mate: -1 })).toBe(0);
  });
});
