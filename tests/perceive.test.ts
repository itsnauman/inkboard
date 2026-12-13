import { describe, expect, it } from 'vitest';
import { findDiagrams, occupancy, type GrayImage } from '../src/perceive/diagrams.ts';
import { findGutter, orderTokens, pageRenderSize, withDiagramMarkers } from '../src/perceive/layout.ts';
import { formatTokens, normalizeDiagram, normalizePage } from '../src/perceive/prompt.ts';
import { applyColours, occupancyMismatches, positionProblems } from '../src/perceive/read-diagram.ts';
import { assemble } from '../src/assemble/assemble.ts';
import { OpenRouterError, readMove, repeatsItself } from '../src/perceive/openrouter.ts';
import { pageMayHaveChess } from '../src/perceive/pipeline.ts';
import { placedMoves, recheckDiagrams, recheckMoves, suspectDiagrams, suspectMoves } from '../src/perceive/recheck.ts';
import type { PagePerception, PerceivedItem, Token } from '../src/perceive/types.ts';

/** Lay out lines of words in a column starting at `x`, one line every 0.02 of the page height. */
function column(x: number, top: number, lines: string[]): Token[] {
  return lines.flatMap((line, row) =>
    line.split(' ').map((text, i) => ({
      id: 0,
      text,
      box: [x + i * 0.05, top + row * 0.02, x + i * 0.05 + 0.04, top + row * 0.02 + 0.012] as Token['box'],
    })),
  );
}

describe('reading order from boxes', () => {
  const left = column(0.08, 0.1, Array.from({ length: 12 }, (_, i) => `L${i}a L${i}b L${i}c`));
  const right = column(0.55, 0.1, Array.from({ length: 12 }, (_, i) => `R${i}a R${i}b R${i}c`));
  // As an OCR engine might return a two-column page: straight across both columns.
  const interleaved = left.flatMap((t, i) => [t, right[i]!]);

  it('finds the gutter of a two-column page and none on a one-column page', () => {
    expect(findGutter(interleaved)).toBeGreaterThan(0.2);
    expect(findGutter(interleaved)).toBeLessThan(0.56);
    // Prose in one column: word boundaries fall at different places on every line.
    const prose = Array.from({ length: 14 }, (_, row) => column(0.08 + (row % 5) * 0.011, 0.1 + row * 0.02, ['w w w w w w w w w w w w w w w w'])).flat();
    expect(findGutter(prose)).toBeNull();
  });

  it('reads the left column to the bottom before the right column', () => {
    const texts = orderTokens(interleaved).map((t) => t.text);
    expect(texts.slice(0, 4)).toEqual(['L0a', 'L0b', 'L0c', 'L1a']);
    expect(texts.indexOf('L11c')).toBeLessThan(texts.indexOf('R0a'));
    expect(orderTokens(interleaved).map((t) => t.id)).toEqual(texts.map((_, i) => i));
  });

  it('replaces the words inside a diagram with one marker in the right place', () => {
    const junk: Token = { id: 0, text: '£@#', box: [0.6, 0.2, 0.64, 0.22] };
    const { tokens, diagrams } = withDiagramMarkers([...interleaved, junk], [[0.55, 0.17, 0.75, 0.25]], true);
    expect(tokens.some((t) => t.text === '£@#')).toBe(false);
    expect(diagrams).toHaveLength(1);
    const marker = tokens[diagrams[0]!.token]!;
    expect(marker.text).toBe('[DIAGRAM D1]');
    const texts = tokens.map((t) => t.text);
    expect(texts.indexOf('[DIAGRAM D1]')).toBeGreaterThan(texts.indexOf('R2c'));
    expect(formatTokens(tokens)).toContain(`${marker.id}|[DIAGRAM D1]`);
  });

  it('keeps a diagram in its own column when the words are already in reading order', () => {
    // A text-layer page: left column first, then right. The diagram sits high in the right column.
    const inOrder = [...left, ...right].map((t, id) => ({ ...t, id }));
    const { tokens, diagrams } = withDiagramMarkers(inOrder, [[0.55, 0.135, 0.75, 0.175]], false);
    const texts = tokens.map((t) => t.text);
    const at = texts.indexOf('[DIAGRAM D1]');
    expect(diagrams).toHaveLength(1);
    // After everything in the left column, and between the right column's lines above and below it.
    expect(at).toBeGreaterThan(texts.indexOf('L11c'));
    expect(texts[at - 1]).toBe('R1c');
    expect(texts[at + 1]).toBe('R4a');
  });

  it('asks for a larger render when the type is small', () => {
    const small = column(0.1, 0.1, ['a b c']).map((t) => ({ ...t, box: [t.box[0], t.box[1], t.box[2], t.box[1] + 0.011] as Token['box'] }));
    const large = column(0.1, 0.1, ['a b c']).map((t) => ({ ...t, box: [t.box[0], t.box[1], t.box[2], t.box[1] + 0.017] as Token['box'] }));
    expect(pageRenderSize(small, 0.7)).toBeGreaterThan(pageRenderSize(large, 0.7));
  });
});

/** Draw a framed board with hatched dark squares; `pieces` maps "row,col" to 'w' (outline) or 'b' (solid). */
function drawBoard(pieces: Record<string, 'w' | 'b'>): { img: GrayImage; box: [number, number, number, number] } {
  const W = 700, H = 900, cell = 50, x0 = 150, y0 = 200;
  const data = new Uint8Array(W * H).fill(255);
  const set = (x: number, y: number, v = 0) => (data[y * W + x] = v);
  for (let i = -2; i < 8 * cell + 2; i++) {
    for (let t = 1; t <= 2; t++) {
      set(x0 + i, y0 - t);
      set(x0 + i, y0 + 8 * cell - 1 + t);
      set(x0 - t, y0 + i);
      set(x0 + 8 * cell - 1 + t, y0 + i);
    }
  }
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const dark = (r + c) % 2 === 1;
      const piece = pieces[`${r},${c}`];
      for (let y = 0; y < cell; y++) {
        for (let x = 0; x < cell; x++) {
          const inPiece = piece && Math.hypot(x - 25, y - 25) < 14;
          const onRim = piece && Math.abs(Math.hypot(x - 25, y - 25) - 14) < 1.5;
          if (onRim || (inPiece && piece === 'b')) set(x0 + c * cell + x, y0 + r * cell + y);
          else if (inPiece) continue; // white piece: clear paper inside the outline
          else if (dark && (x + y) % 6 < 2) set(x0 + c * cell + x, y0 + r * cell + y);
        }
      }
    }
  }
  // A few lines of "text" elsewhere on the page.
  for (let line = 0; line < 5; line++) for (let x = 60; x < 640; x += 7) for (let y = 0; y < 8; y++) set(x, 60 + line * 20 + y);
  return { img: { width: W, height: H, data }, box: [x0 / W, y0 / H, (x0 + 8 * cell) / W, (y0 + 8 * cell) / H] };
}

describe('diagrams from pixels', () => {
  const pieces: Record<string, 'w' | 'b'> = { '0,0': 'b', '0,1': 'b', '7,0': 'w', '7,1': 'w', '3,4': 'w', '4,4': 'b' };
  const { img, box } = drawBoard(pieces);

  it('finds the board and nothing else', () => {
    const found = findDiagrams(img);
    expect(found).toHaveLength(1);
    found[0]!.forEach((v, i) => expect(v).toBeCloseTo(box[i]!, 1));
  });

  it('tells occupied squares from empty ones, on light and dark squares, for both colours', () => {
    const rows = occupancy(img, findDiagrams(img)[0]!)!;
    // A white piece on a dark square is recognised as white; nothing else has its colour asserted.
    expect(rows).toEqual(['XX......', '........', '........', '....W...', '....X...', '........', '........', 'WX......']);
  });
});

/**
 * A board as chess software draws it: flat grey squares, a bevelled frame (a dark
 * line on the top and left only), black pieces with light details, cream white pieces.
 */
function drawFlatBoard(pieces: Record<string, 'w' | 'b'>): GrayImage {
  const W = 700, H = 900, cell = 50, x0 = 150, y0 = 200, band = 10;
  const data = new Uint8Array(W * H).fill(255);
  const set = (x: number, y: number, v: number) => (data[y * W + x] = v);
  for (let y = y0 - band; y < y0 + 8 * cell + band; y++) {
    for (let x = x0 - band; x < x0 + 8 * cell + band; x++) set(x, y, x === x0 - band || y === y0 - band ? 60 : 192);
  }
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const fill = (r + c) % 2 ? 126 : 216;
      const piece = pieces[`${r},${c}`];
      for (let y = 0; y < cell; y++) {
        for (let x = 0; x < cell; x++) {
          const d = Math.hypot(x - 25, y - 25);
          let v = fill;
          if (piece === 'b' && d < 15) v = Math.abs(d - 8) < 1 ? 245 : 20;
          if (piece === 'w' && d < 15) v = d > 13 ? 20 : 240;
          set(x0 + c * cell + x, y0 + r * cell + y, v);
        }
      }
    }
  }
  return { width: W, height: H, data };
}

describe('diagrams drawn with flat fills', () => {
  // Black on light and dark squares, white on light and dark squares.
  const img = drawFlatBoard({ '0,0': 'b', '0,5': 'b', '0,6': 'b', '3,7': 'w', '6,1': 'w', '7,5': 'w', '7,6': 'w', '2,1': 'b' });

  it('finds which squares hold a piece, and which pieces on dark squares are white', () => {
    const found = findDiagrams(img);
    expect(found).toHaveLength(1);
    expect(occupancy(img, found[0]!)).toEqual(['X....XX.', '........', '.X......', '.......X', '........', '........', '.W......', '.....XW.']);
  });
});

describe('checking a diagram reading', () => {
  const rows = ['r...k..r', 'pppppppp', '........', '........', '........', '........', 'PPPPPPPP', 'R...K..R'];

  it('accepts a possible position and names what is wrong with an impossible one', () => {
    expect(positionProblems({ rows, bottom: 'white', to_move: null })).toEqual([]);
    const noKing = [...rows.slice(0, 7), 'R......R'];
    expect(positionProblems({ rows: noKing, bottom: 'white', to_move: null })).toEqual(['0 white kings']);
    expect(positionProblems({ rows: rows.slice(1), bottom: 'white', to_move: null })).toEqual(['board is not 8 rows of 8 squares']);
  });

  it('flags two bishops of one side on squares of the same colour', () => {
    // Read from a diagram with "f7 pawn, g7 bishop, h7 pawn" as "f7 bishop, g7 pawn, h7 bishop".
    const misread = ['r...k..r', 'ppppbpb.', '........', '........', '........', '........', 'PPPPPPPP', 'R...K..R'];
    expect(positionProblems({ rows: misread, bottom: 'white', to_move: null })).toEqual(['two black bishops on squares of the same colour']);
    const pair = ['r...k..r', 'pppppbbp', '........', '........', '........', '........', 'PPPPPPPP', 'R...K..R'];
    expect(positionProblems({ rows: pair, bottom: 'white', to_move: null })).toEqual([]);
  });

  it('flags three knights of one side', () => {
    const shuffled = ['..rr..k.', 'pb.q.pbp', '.pnpnpnB', '........', '..P.P...', '..N..P..', 'PPNQB.PP', '...R.RK.'];
    expect(positionProblems({ rows: shuffled, bottom: 'white', to_move: null })).toEqual(['3 black knights']);
  });

  it('reads a stray character in a row as an empty square', () => {
    const rows = ['....rr..', '.p.q..k.', '..pp..pp', 'b.nPp.pP', 'p.P.P...', '..N..NP.', 'PP..QPKh', '..RR....'];
    expect(normalizeDiagram({ rows, bottom: 'white', to_move: null }).rows[6]).toBe('PP..QPK.');
  });

  it('drops spacing between squares', () => {
    const spaced = ['. . . . . k . .', '. . . . . . p .', '. . . . K . P .', '. . . . . P . .', '8', '8', '8', '8'];
    expect(normalizeDiagram({ rows: spaced, bottom: 'white', to_move: null }).rows.slice(0, 2)).toEqual(['.....k..', '......p.']);
  });

  it('counts squares where the reading and the pixels disagree', () => {
    const occupied = ['X...X..X', 'XXXXXXXX', '........', '........', '....X...', '........', 'XXXXXXXX', 'X...X..X'];
    expect(occupancyMismatches({ rows, bottom: 'white', to_move: null }, occupied)).toBe(1);
    expect(occupancyMismatches({ rows, bottom: 'white', to_move: null }, null)).toBeNull();
  });

  it('takes piece colour from the pixels where they are sure of it', () => {
    // h2 is a dark square: the model read its white pawn as black, the pixels say white.
    const read = [...rows.slice(0, 6), 'PPPPPPPp', rows[7]!];
    const occupied = ['X...X..X', 'XXXXXXXX', '........', '........', '........', '........', 'XXXXXXXW', 'X...X..X'];
    const fixed = applyColours({ rows: read, bottom: 'white', to_move: null }, occupied);
    expect(fixed.corrected).toBe(1);
    expect(fixed.reading.rows[6]).toBe('PPPPPPPP');
    expect(applyColours({ rows, bottom: 'white', to_move: null }, occupied).corrected).toBe(0);
  });
});

describe('re-checking a diagram against the moves that follow it', () => {
  // Capablanca, Chess Fundamentals (public domain), Game 1, after 14.a5. The misreading takes
  // the h1 rook for a bishop, so White cannot castle.
  const right = ['r.b..rk.', 'p...qppp', '.p...n..', 'P.pp....', '...P....', 'Q.PBPN..', '.....PPP', 'R...K..R'];
  const wrong = [...right.slice(0, 7), 'R...K..B'];
  const move = (n: number | null, s: 'w' | 'b' | null, m: string): PerceivedItem => ({ t: [], n, s, m, k: 'main', d: 0 });
  const page = (rows: string[]): PagePerception => ({
    page: 12,
    gapBefore: true,
    page_kind: 'chess',
    diagrams: [{ id: 'D1', box: [0, 0, 0, 0], rows, bottom: 'white', to_move: 'b' }],
    items: [
      { t: [], n: null, s: 'b', m: 'D1', k: 'diagram', d: 0 },
      move(14, 'b', 'Bb7'),
      move(15, 'w', 'O-O'),
      move(15, 'b', 'Qc7'),
      move(16, 'w', 'Rfb1'),
      move(16, 'b', 'Nd7'),
    ],
  });

  it('suspects a diagram when the moves after it do not replay, and not when they do', () => {
    const bad = [page(wrong)];
    expect(suspectDiagrams(bad, assemble(bad))).toEqual([{ page: 12, diagramId: 'D1', continuation: '14...Bb7 15.O-O 15...Qc7 16.Rfb1 16...Nd7' }]);
    const good = [page(right)];
    expect(suspectDiagrams(good, assemble(good))).toEqual([]);
  });

  it('keeps a new reading only if it makes more moves legal, and asks only once', async () => {
    const tried = new Set<string>();
    let calls = 0;
    const reread = (rows: string[]) => async () => {
      calls++;
      return { diagram: { id: 'D1', box: [0, 0, 0, 0] as [number, number, number, number], rows, bottom: 'white' as const, to_move: 'b' as const }, cost: 0.01 };
    };

    const better = await recheckDiagrams([page(wrong)], tried, reread(right));
    expect(better.improved).toHaveLength(1);
    expect(placedMoves(better.assembly)).toBe(5);
    expect(better.pages[0]!.diagrams[0]!.rows).toEqual(right);

    // A second pass does not ask again about a diagram that has had its second look.
    await recheckDiagrams([page(wrong)], tried, reread(right));
    expect(calls).toBe(1);

    // A call that fails is not a second look: it is asked again next time.
    const flaky = new Set<string>();
    const failed = await recheckDiagrams([page(wrong)], flaky, async () => {
      throw new Error('network down');
    });
    expect(failed.reread).toBe(0);
    expect(flaky.size).toBe(0);
    const retried = await recheckDiagrams([page(wrong)], flaky, reread(right));
    expect(retried.improved).toHaveLength(1);

    // A re-reading that is no better is discarded.
    const noBetter = await recheckDiagrams([page(wrong)], new Set(), reread(wrong));
    expect(noBetter.improved).toHaveLength(0);
    expect(noBetter.reread).toBe(1);
    expect(noBetter.pages[0]!.diagrams[0]!.rows).toEqual(wrong);
  });
});

describe('re-reading single moves that do not replay', () => {
  // Chess Fundamentals, Game 1, from after 14.a5: 14...Bb7 15.O-O Qc7 16.Rfb1 Nd7 17.Bf5.
  const rows = ['r.b..rk.', 'p...qppp', '.p...n..', 'P.pp....', '...P....', 'Q.PBPN..', '.....PPP', 'R...K..R'];
  const move = (n: number, s: 'w' | 'b', m: string): PerceivedItem => ({ t: [], n, s, m, k: 'main', d: 0 });
  // "16.Rfb1" was read as "16.Rf2", which no correction of one letter makes legal.
  const page: PagePerception = {
    page: 12,
    gapBefore: true,
    page_kind: 'chess',
    diagrams: [{ id: 'D1', box: [0, 0, 0, 0], rows, bottom: 'white', to_move: 'b' }],
    items: [
      { t: [], n: null, s: 'b', m: 'D1', k: 'diagram', d: 0 },
      move(14, 'b', 'Bb7'),
      move(15, 'w', 'O-O'),
      move(15, 'b', 'Qc7'),
      move(16, 'w', 'Rf2'),
      move(16, 'b', 'Nd7'),
      move(17, 'w', 'Bf5'),
    ],
  };

  it('suspects only the first of a run of failures', () => {
    const suspects = suspectMoves([page], assemble([page]));
    expect(suspects).toEqual([{ page: 12, index: 4, was: 'Rf2', label: '16.Rf2', candidates: undefined }]);
  });

  it('offers the legal corrections when the rules leave more than one', () => {
    // A square no pawn can reach and two pieces can: the bishop and the queen can both go to e6.
    const ambiguous = { ...page, items: [page.items[0]!, move(14, 'b', 'e6')] };
    const [suspect] = suspectMoves([ambiguous], assemble([ambiguous]));
    expect(suspect?.candidates?.sort()).toEqual(['Be6', 'Qe6']);
  });

  it('keeps a re-reading that lets the line continue, which clears the moves after it too', async () => {
    const result = await recheckMoves([page], new Set(), async () => ({ m: 'Rfb1', cost: 0.002 }));
    expect(result.improved).toEqual([{ page: 12, index: 4, m: 'Rfb1' }]);
    expect(placedMoves(result.assembly)).toBe(6);
    expect(result.reread).toBe(1); // the two moves after it needed no call of their own
  });

  it('discards a re-reading that is no better, and does not ask twice', async () => {
    const tried = new Set<string>();
    let calls = 0;
    const same = async () => {
      calls++;
      return { m: 'Rf2', cost: 0.002 };
    };
    const first = await recheckMoves([page], tried, same);
    expect(first.improved).toHaveLength(0);
    expect(first.pages).toEqual([page]);
    await recheckMoves([page], tried, same);
    // Once, for 16.Rf2. The moves after it are its casualties and are not asked about.
    expect(calls).toBe(1);
  });

  it('asks again later about a move whose call failed, without looping on it now', async () => {
    const tried = new Set<string>();
    let calls = 0;
    const failing = async (): Promise<{ m: string; cost: number }> => {
      calls++;
      throw new Error('timeout');
    };
    const first = await recheckMoves([page], tried, failing);
    expect(first.reread).toBe(0);
    expect(calls).toBe(1);
    expect(tried.size).toBe(0);
    const second = await recheckMoves([page], tried, async () => ({ m: 'Rfb1', cost: 0.002 }));
    expect(second.improved).toEqual([{ page: 12, index: 4, m: 'Rfb1' }]);
  });
});

describe('telling a page with chess from one without', () => {
  const tokens = (text: string): Token[] => text.split(' ').map((t, id) => ({ id, text: t, box: [0, 0, 0.1, 0.01] }));
  it('recognises algebraic, descriptive and castling moves, and not plain prose', () => {
    expect(pageMayHaveChess(tokens('after 12.Nf3 the knight'), 0)).toBe(true);
    expect(pageMayHaveChess(tokens('1 P-K4 P-K4 2 Kt-KB3 Kt-QB3'), 0)).toBe(true);
    expect(pageMayHaveChess(tokens('then BxKtP and QxP'), 0)).toBe(true);
    expect(pageMayHaveChess(tokens('White Castles here'), 0)).toBe(true);
    expect(pageMayHaveChess(tokens('the opening is a well-known B-movie of Queen-side ideas'), 0)).toBe(false);
    expect(pageMayHaveChess(tokens('Contents'), 1)).toBe(true);
  });
});

describe('billing of model calls', () => {
  it('counts the cost of attempts that were retried for a broken answer', async () => {
    const realFetch = globalThis.fetch;
    let n = 0;
    globalThis.fetch = (async () => {
      n++;
      const content = n === 1 ? '{"m": "Nf3"' : '{"m":"Nf3"}';
      return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 20, cost: 0.01 } }), { status: 200 });
    }) as typeof fetch;
    try {
      const result = await readMove('data:image/jpeg;base64,', { was: 'x', label: '1.x' }, { apiKey: 'k' });
      expect(result.value).toBe('Nf3');
      expect(n).toBe(2);
      expect(result.usage.cost).toBeCloseTo(0.02);
      expect(result.usage.completionTokens).toBe(40);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('a key past its spending limit', () => {
  it('is a final failure, not one to retry or to try again on the next page', async () => {
    const realFetch = globalThis.fetch;
    let n = 0;
    globalThis.fetch = (async () => {
      n++;
      const error = { message: 'Key limit exceeded (monthly limit).', code: 403, metadata: { limit_source: 'openrouter_key_limit' } };
      return new Response(JSON.stringify({ error }), { status: 403 });
    }) as typeof fetch;
    try {
      const failure = await readMove('data:image/jpeg;base64,', { was: 'x', label: '1.x' }, { apiKey: 'k' }).catch((e) => e);
      expect(failure).toBeInstanceOf(OpenRouterError);
      expect(failure.fatal).toBe(true);
      expect(n).toBe(1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('model output', () => {
  it('maps the wire placeholders to null and survives missing fields', () => {
    const page = normalizePage({ page_kind: 'chess', items: [{ t: [3, 4], n: 0, s: '-', m: 'Nf3', k: 'var', d: 0 }, { m: 'e4' }] });
    expect(page.items[0]).toEqual({ t: [3, 4], n: null, s: null, m: 'Nf3', k: 'var', d: 0 });
    expect(page.items[1]).toEqual({ t: [], n: null, s: null, m: 'e4', k: 'var', d: 0 });
  });
});

describe('book store helpers', () => {
  it('recognises PDF bytes and names a book from its URL', async () => {
    const { looksLikePdf, nameFromUrl, sha256 } = await import('../src/store/books.ts');
    const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    expect(looksLikePdf(bytes('%PDF-1.6\n…'))).toBe(true);
    expect(looksLikePdf(bytes('<!doctype html><title>Not found</title>'))).toBe(false);
    expect(nameFromUrl('https://example.org/books/My%20Chess%20Book.pdf?x=1')).toBe('My Chess Book');
    expect(nameFromUrl('not a url')).toBe('Untitled');
    expect(await sha256(bytes('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('repeatsItself', () => {
  const item = (t: number[], m: string) => ({ t, n: null, s: null, m, k: 'main' as const, d: 0 });
  it('catches a reading that writes the same move on the same words again', () => {
    expect(repeatsItself({ page_kind: 'chess', items: [item([1], 'Bh3'), item([2], 'Qd7 switch'), item([2], 'Qd7 switch')] })).toBe(true);
  });
  it('accepts two different moves read from one run-together token', () => {
    expect(repeatsItself({ page_kind: 'chess', items: [item([4], 'c6'), item([4], 'bxc6'), item([], 'D1'), item([], 'D2')] })).toBe(false);
  });
});
