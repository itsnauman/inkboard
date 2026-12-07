import { describe, expect, it } from 'vitest';
import { assemble, summarize, type Assembly, type Link } from '../src/assemble/assemble.ts';
import { cleanSan, compressPlacement, expandPlacement, placementOf, tryMove } from '../src/assemble/board.ts';
import { descriptiveMatches, parseDescriptive } from '../src/assemble/descriptive.ts';
import type { PagePerception, PerceivedDiagram, PerceivedItem } from '../src/perceive/types.ts';

// Compact notation for a page's reading-order stream, so fixtures read like the book:
//   13...Qf7  14.Bxe4  fxe4     numbered and unnumbered moves of a side line
//   *13.Rg1                     main-line move
//   ( )                         bracket depth
//   #D1                         a diagram
//   @game                       heading that starts a game from move 1
//   ~Ra1-b1-b7  ~w:Bb2          plan moves (optionally with the side)
//   *6.Bxb8{BxB}                a move converted to SAN, with the descriptive text it was printed as
function stream(text: string): PerceivedItem[] {
  const items: PerceivedItem[] = [];
  let d = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (word === '(') d++;
    else if (word === ')') d--;
    else if (word === '@game') items.push({ t: [], n: null, s: null, m: '', k: 'game', d });
    else if (word.startsWith('#')) items.push({ t: [], n: null, s: null, m: word.slice(1), k: 'diagram', d });
    else if (word.startsWith('~')) {
      const side = word.match(/^~([wb]):/);
      items.push({ t: [], n: null, s: (side?.[1] as 'w' | 'b') ?? null, m: word.replace(/^~([wb]:)?/, ''), k: 'plan', d });
    } else {
      const main = word.startsWith('*');
      const [, body, printed] = (main ? word.slice(1) : word).match(/^(.*?)(?:\{(.+)\})?$/)!;
      const m = body!.match(/^(?:(\d+)?(\.\.\.|\.))?(.+)$/)!;
      items.push({
        t: [],
        n: m[1] ? Number(m[1]) : null,
        s: m[2] === '...' ? 'b' : m[1] ? 'w' : null,
        m: m[3]!,
        ...(printed ? { p: printed } : {}),
        k: main ? 'main' : 'var',
        d,
      });
    }
  }
  return items;
}

function diagram(id: string, placement: string, to_move: 'w' | 'b' | null, bottom: 'white' | 'black' = 'white'): PerceivedDiagram {
  let squares = expandPlacement(placement)!;
  if (bottom === 'black') squares = [...squares].reverse().join('');
  const rows = Array.from({ length: 8 }, (_, r) => squares.slice(r * 8, r * 8 + 8));
  return { id, box: [0, 0, 0, 0], rows, bottom, to_move };
}

function page(n: number, text: string, diagrams: PerceivedDiagram[] = [], gapBefore = false): PagePerception {
  return { page: n, gapBefore, page_kind: 'chess', diagrams, items: stream(text) };
}

/** The line from the fragment root to the node a link points at, as "Bxb7 Bg4 Qc4+". */
function lineTo(a: Assembly, link: Link): string {
  const sans: string[] = [];
  for (let n = a.nodes[link.node!]; n && n.san; n = a.nodes[n.parent!]) sans.unshift(n.san);
  return sans.join(' ');
}

const linkFor = (a: Assembly, p: PagePerception, m: string, nth = 0): Link =>
  a.links.filter((l) => l.page === p.page && p.items[l.index]!.m === m)[nth]!;

// The fixtures come from J. R. Capablanca, Chess Fundamentals (1921), which is in the public
// domain: Game 1 of Part II (Marshall - Capablanca, match 1909) and the pawn endings of Examples 7
// and 8. The book is in descriptive notation; these are the moves as the model converts them.
const GAME1_AFTER_9_OO = 'r1b2rk1/pppnqppp/4p3/3p4/2PP4/2PBPN2/P4PPP/R2QK2R';
const GAME1_AFTER_14_A5 = 'r1b2rk1/p3qppp/1p3n2/P1pp4/3P4/Q1PBPN2/5PPP/R3K2R';
const GAME1_AFTER_16_ND7 = 'r4rk1/pbqn1ppp/1p6/P1pp4/3P4/Q1PBPN2/5PPP/RR4K1';
const EXAMPLE_7 = '5k2/6p1/4K1P1/5P2/8/8/8/8';
const EXAMPLE_8 = '8/6p1/3k4/8/3K1PP1/8/8/8';

describe('a game read from the middle (Chess Fundamentals, Game 1, pp. 161-163)', () => {
  // The book prints no diagram on p. 161; D1 stands in for one so that reading can start there.
  const p161 = page(
    161,
    `#D1 *10.cxd5 *10...exd5 *11.Qb3 *11...Nf6 *12.a4 *12...c5 12...c6 *13.Qa3 *13...b6 ~w:a5
     13...Re8 14.Qxc5 Qxc5 14.dxc5 Bg4
     *14.a5 *14...Bb7 *15.O-O *15...Qc7 *16.Rfb1 *16...Nd7`,
    [diagram('D1', GAME1_AFTER_9_OO, 'w')],
    true,
  );
  const p162 = page(
    162,
    `#D2 16...Rfb8 *17.Bf5 *17...Rfc8 17...Nf6 *18.Bxd7 *18...Qxd7 *19.a6 *19...Bc6 *20.dxc5 *20...bxc5
     *21.Qxc5 *21...Rab8 *22.Rxb8 *22...Rxb8 *23.Ne5 *23...Qf5 *24.f4 *24...Rb6 *25.Qxb6`,
    [diagram('D2', GAME1_AFTER_16_ND7, 'w')],
  );
  const p163 = page(163, '25.Nxc6 Rb1+');
  const a = assemble([p161, p162, p163]);
  const stats = summarize(a.links);
  const MAIN = 'cxd5 exd5 Qb3 Nf6 a4 c5 Qa3 b6 a5 Bb7 O-O Qc7 Rfb1 Nd7';

  it('roots the game at the diagram and takes numbering from the first move', () => {
    expect(a.fragments).toHaveLength(1);
    expect(a.fragments[0]).toMatchObject({ origin: 'diagram', rootPly: 18 });
    expect(linkFor(a, p161, 'D1').status).toBe('root');
  });

  it('places every move legally', () => {
    expect(a.links.filter((l) => l.status === 'unresolved').map((l) => [l.page, l.index])).toEqual([]);
    expect(stats.placed).toBe(stats.lineMoves);
  });

  it('follows the main line across the page breaks', () => {
    expect(lineTo(a, linkFor(a, p162, 'Qxb6'))).toBe(`${MAIN} Bf5 Rfc8 Bxd7 Qxd7 a6 Bc6 dxc5 bxc5 Qxc5 Rab8 Rxb8 Rxb8 Ne5 Qf5 f4 Rb6 Qxb6`);
  });

  it('hangs alternatives off the move they replace', () => {
    expect(lineTo(a, linkFor(a, p161, 'c6'))).toBe('cxd5 exd5 Qb3 Nf6 a4 c6');
    expect(lineTo(a, linkFor(a, p161, 'Qxc5', 1))).toBe('cxd5 exd5 Qb3 Nf6 a4 c5 Qa3 Re8 Qxc5 Qxc5');
    expect(lineTo(a, linkFor(a, p161, 'Bg4'))).toBe('cxd5 exd5 Qb3 Nf6 a4 c5 Qa3 Re8 dxc5 Bg4');
    expect(lineTo(a, linkFor(a, p162, 'Rfb8'))).toBe('cxd5 exd5 Qb3 Nf6 a4 c5 Qa3 b6 a5 Bb7 O-O Qc7 Rfb1 Rfb8');
    expect(lineTo(a, linkFor(a, p162, 'Nf6'))).toBe(`${MAIN} Bf5 Nf6`);
    expect(lineTo(a, linkFor(a, p163, 'Rb1+'))).toMatch(/ f4 Rb6 Nxc6 Rb1\+$/);
  });

  it('confirms the line with the second diagram', () => {
    const d2 = linkFor(a, p162, 'D2');
    expect(d2.status).toBe('checkpoint');
    expect(lineTo(a, d2)).toBe(MAIN);
  });

  it('draws a plan move as an arrow without adding it to the tree', () => {
    // "This exposes Black to further attack by P-R 5": an idea in the position after 13...b6.
    const plan = linkFor(a, p161, 'a5', 0);
    expect(plan.status).toBe('plan');
    expect(plan.plan?.arrows).toEqual([['a4', 'a5']]);
    expect(lineTo(a, linkFor(a, p161, 'a5', 1))).toBe('cxd5 exd5 Qb3 Nf6 a4 c5 Qa3 b6 a5');
  });
});

describe('diagram-rooted fragments (Chess Fundamentals, Examples 7 and 8, pp. 13-15)', () => {
  // "...the White Pawn advances to K 8": about the previous example, with no position on these pages.
  const p13 = page(13, '~e7-e8 #D7', [diagram('D7', EXAMPLE_7, 'w')], true);
  const p14 = page(
    14,
    `1.f6 1...Kg8 2.fxg7 Kxg7 2.f7+ Kf8 2.Ke7 gxf6 3.Kxf6 Kf8
     *1.Kd7 *1...Kg8 *2.Ke7 *2...Kh8 *3.f6 *3...gxf6 3...Kg8 4.f7+ Kh8 5.f8=Q#
     *4.Kf7 *4...f5 *5.g7+ *5...Kh7 *6.g8=Q+ *6...Kh6 *7.Qg6#
     #D8 1.f5 g6 1.g5 g6`,
    [diagram('D8', EXAMPLE_8, null)],
  );
  const p15 = page(
    15,
    `*1.Ke4 *1...Ke6 ( 1...g6 2.Kd4 Ke6 3.Kc5 Kf6 4.Kd6 Kf7 5.g5 Kg7 6.Ke7 Kg8 7.Kf6 Kh7 8.Kf7 )
     *2.f5+ *2...Kf6 *3.Kf4 *3...g6 *4.g5+ *4...Kf7 *5.f6 *5...Ke6 *6.Ke4 *6...Kf7 *7.Ke5 *7...Kf8 *8.f7 *8...Kxf7`,
  );
  const a = assemble([p13, p14, p15]);

  it('starts a fragment at each diagram when numbering restarts', () => {
    expect(a.fragments.map((f) => f.origin)).toEqual(['diagram', 'diagram']);
    expect(a.links.filter((l) => l.kind !== 'plan' && l.status === 'unresolved')).toEqual([]);
    expect(lineTo(a, linkFor(a, p15, 'Kxf7'))).toBe('Ke4 Ke6 f5+ Kf6 Kf4 g6 g5+ Kf7 f6 Ke6 Ke4 Kf7 Ke5 Kf8 f7 Kxf7');
  });

  it('sorts out sibling notes', () => {
    expect(lineTo(a, linkFor(a, p14, 'Kxg7'))).toBe('f6 Kg8 fxg7 Kxg7');
    expect(lineTo(a, linkFor(a, p14, 'Kf8', 0))).toBe('f6 Kg8 f7+ Kf8');
    expect(lineTo(a, linkFor(a, p14, 'Kf8', 1))).toBe('f6 Kg8 Ke7 gxf6 Kxf6 Kf8');
    expect(lineTo(a, linkFor(a, p14, 'f8=Q#'))).toBe('Kd7 Kg8 Ke7 Kh8 f6 Kg8 f7+ Kh8 f8=Q#');
    expect(lineTo(a, linkFor(a, p14, 'Qg6#'))).toBe('Kd7 Kg8 Ke7 Kh8 f6 gxf6 Kf7 f5 g7+ Kh7 g8=Q+ Kh6 Qg6#');
    expect(lineTo(a, linkFor(a, p14, 'g6', 0))).toBe('f5 g6');
    expect(lineTo(a, linkFor(a, p14, 'g6', 1))).toBe('g5 g6');
  });

  it('returns to the enclosing line when a bracket closes', () => {
    expect(lineTo(a, linkFor(a, p15, 'Kf7', 0))).toBe('Ke4 g6 Kd4 Ke6 Kc5 Kf6 Kd6 Kf7');
    expect(lineTo(a, linkFor(a, p15, 'f5+'))).toBe('Ke4 Ke6 f5+');
  });

  it('leaves a plan with no position unresolved instead of guessing', () => {
    expect(linkFor(a, p13, 'e7-e8').status).toBe('unresolved');
  });

  it('takes side to move from the first move when the diagram does not say', () => {
    const root = a.nodes[a.fragments[1]!.root]!;
    expect(root.fen.split(' ')[1]).toBe('w');
  });
});

describe('a book in descriptive notation (Chess Fundamentals, Game 1)', () => {
  // How the model converted Game 1 to SAN, mistakes included: "BxB" taken as Bxb8, "Q-B4" as Qc5,
  // "QxR" as Qxb8, "PxP" not converted at all. Each move also carries the text as printed.
  const p159 = page(
    159,
    `@game *1.d4{P-Q4} *1...d5{P-Q4} *2.c4{P-QB4} *2...e6{P-K3} *3.Nc3{Kt-QB3} *3...Nf6{Kt-KB3}
     *4.Bg5{B-Kt5} *4...Be7{B-K2} *5.e3{P-K3} *5...Ne4{Kt-K5}`,
    [],
    true,
  );
  const p160 = page(
    160,
    `*6.Bxb8{BxB} *6...Qxb8{QxB} *7.Bd3{B-Q3} ~dxc4{PxP} *7...Nxc3{KtxKt} *8.bxc3{PxKt} *8...Nd7{Kt-Q2}
     8...dxc4{PxP} 9.Bxc4{BxBP} b5{P-QKt3} *9.Nf3{Kt-B3} *9...O-O{Castles}`,
  );
  const p161 = page(
    161,
    `*10.PxP{PxP} *...PxP{PxP} *11.Qb3{Q-Kt3} *...Nc6{Kt-B3} *12.a4{P-QR4} *...c5{P-B4} *13.Qa3{Q-R3} *...b6{P-QKt3}
     *14.a5{P-R5} *...Bb7{B-Kt2} *15.O-O{Castles} *...Qc7{Q-B2} *16.Rfb1{KR-Kt1} *...Nd7{Kt-Q2}`,
  );
  const p162 = page(
    162,
    `*17.Bb5{B-B5} *Rf8{KR-B1} *18.Bxd7{BxKt} *Qxd7{QxB} *19.a6{P-R6} *Bc6{B-B3} *20.axb7{PxP} *Bxb7{PxP}
     *21.Qxa7{QxP} *Rab8{QR-Kt1} *22.Rxb8{RxR} *Rxb8{RxR} *23.Ne5{Kt-K5} *Qc5{Q-B4} *24.f4{P-KB4} *Rb6{R-Kt3} *25.Qxb8{QxR}`,
  );
  const a = assemble([p159, p160, p161, p162]);

  it('replays the whole game from the printed moves, whatever the conversion said', () => {
    const mainLine = a.links.filter((l) => l.kind === 'main');
    expect(mainLine.filter((l) => l.status !== 'placed')).toEqual([]);
    expect(lineTo(a, linkFor(a, p162, 'Qxb8'))).toBe(
      'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 Ne4 Bxe7 Qxe7 Bd3 Nxc3 bxc3 Nd7 Nf3 O-O cxd5 exd5 Qb3 Nf6 a4 c5 Qa3 b6 a5 Bb7 O-O Qc7 ' +
        'Rfb1 Nd7 Bf5 Rfc8 Bxd7 Qxd7 a6 Bc6 dxc5 bxc5 Qxc5 Rab8 Rxb8 Rxb8 Ne5 Qf5 f4 Rb6 Qxb6',
    );
  });

  it('places the notes the same way', () => {
    // "8 PxKt Kt-Q2. Now PxP would be a better way...": an alternative to 8...Kt-Q2.
    expect(lineTo(a, linkFor(a, p160, 'b5'))).toBe('d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 Ne4 Bxe7 Qxe7 Bd3 Nxc3 bxc3 dxc4 Bxc4 b6');
  });
});

describe('descriptive notation', () => {
  const at = (fen: string, printed: string) => descriptiveMatches(fen, parseDescriptive(printed)!);
  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  it('counts ranks from the mover\'s side and tries both wings when the file is not given', () => {
    expect(at(START, 'P-K4')).toEqual(['e4']);
    expect(at(START, 'Kt-B3').sort()).toEqual(['Nc3', 'Nf3']);
    expect(at(START, 'Kt-KB3')).toEqual(['Nf3']);
    expect(at('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'P-K4')).toEqual(['e5']);
  });

  it('reads a capture by what it takes', () => {
    // Game 1 after 5...Ne4: "6 BxB" can only be Bxe7.
    expect(at('rnbqk2r/ppp1bppp/4p3/3p2B1/2PPn3/2N1P3/PP3PPP/R2QKBNR w KQkq - 1 6', 'BxB')).toEqual(['Bxe7']);
  });

  it('tells the rooks apart by wing, and knows castling and promotion', () => {
    // Game 1 after 21.Qxc5: rooks on a8 and c8, both on the queen's side; the queen's rook is the one on a8.
    expect(at('r1r3k1/p2q1ppp/P1b5/2Qp4/8/2P1PN2/5PPP/RR4K1 b - - 0 21', 'QR-Kt1')).toEqual(['Rab8']);
    expect(at('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'Castles')).toEqual(['O-O']);
    expect(at('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'Castles QR')).toEqual(['O-O-O']);
    expect(at('8/5P1k/8/8/8/8/8/K7 w - - 0 1', 'P-B8(Q)')).toEqual(['f8=Q']);
  });

  it('leaves algebraic moves alone', () => {
    for (const san of ['e4', 'Nf3', 'Bxe7', 'exd5', 'Rfb1']) expect(parseDescriptive(san)).toBeNull();
  });
});

describe('a full game from its heading', () => {
  const p1 = page(1, '@game *1.e4 *1...e5 *2.Nf3 2.f4 exf4 *2...Nc6 #D1 *3.Bb5', [
    diagram('D1', 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R', null),
  ], true);
  const p2 = page(2, '*3...a6 #D2 *4.Ba4 Nf6 *5.O-O', [
    // One square wrong: the a6 pawn was read as a knight.
    diagram('D2', 'r1bqkbnr/1ppp1ppp/n1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R', null),
  ]);
  const a = assemble([p1, p2]);

  it('starts from the initial position and carries on across pages', () => {
    expect(a.fragments).toHaveLength(1);
    expect(a.fragments[0]).toMatchObject({ origin: 'start', rootPly: 0 });
    expect(lineTo(a, linkFor(a, p2, 'O-O'))).toBe('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O');
  });

  it('treats a matching diagram as a checkpoint and a one-square miss as a misread', () => {
    expect(linkFor(a, p1, 'D1').status).toBe('checkpoint');
    expect(linkFor(a, p2, 'D2').status).toBe('misread');
  });
});

describe('robustness', () => {
  it('reads a diagram printed with Black at the bottom', () => {
    const p = page(1, '#D1 *14...Bb7', [diagram('D1', GAME1_AFTER_14_A5, 'b', 'black')], true);
    const a = assemble([p]);
    expect(placementOf(a.nodes[0]!.fen)).toBe(GAME1_AFTER_14_A5);
    expect(summarize(a.links).placed).toBe(1);
  });

  it('repairs a b/h misreading only when exactly one reading is legal', () => {
    // 14...Bh7 is impossible (Black's own pawn stands there); Bb7 is what the book says.
    const p = page(1, '#D1 *14...Bh7', [diagram('D1', GAME1_AFTER_14_A5, 'b')], true);
    const a = assemble([p]);
    const link = linkFor(a, p, 'Bh7');
    expect(link.status).toBe('repaired');
    expect(a.nodes[link.node!]!.san).toBe('Bb7');
  });

  it('shows a threat by the side that just moved as an arrow, not as a move', () => {
    // "1.b7 (threatening to win the Rook with 2.b8=Q) 1...Rb8"
    const p = page(1, '#D1 *1.b7 ( 2.b8=Q ) *1...Rb8', [diagram('D1', 'r5k1/8/1P6/8/8/8/8/6K1', 'w')], true);
    const a = assemble([p]);
    const threat = linkFor(a, p, 'b8=Q');
    expect(threat).toMatchObject({ status: 'plan', reason: 'threat' });
    expect(threat.plan?.arrows).toEqual([['b7', 'b8']]);
    expect(lineTo(a, linkFor(a, p, 'Rb8'))).toBe('b7 Rb8');
  });

  it('repairs a misread figurine when only one piece can make the move', () => {
    // "10 Nc3" read as Bc3: no bishop can reach c3, one knight can.
    const p = page(1, '@game *1.Nf3 *1...d6 *2.g3 *2...e5 *3.Bc3', [], true);
    const a = assemble([p]);
    const link = linkFor(a, p, 'Bc3');
    expect(link.status).toBe('repaired');
    expect(a.nodes[link.node!]!.san).toBe('Nc3');
  });

  it('does not let a misread diagram capture the game it interrupts', () => {
    // The diagram is wrong by several squares, so it matches nothing. The game carries on,
    // and a later alternative (3.Nc3) that happens to be legal in the diagram stays in the game.
    const wrong = diagram('D1', 'rn1qkb1r/pp3ppp/2p5/4p3/8/5NP1/PPPPPPBP/RNBQK2R', 'w');
    const p = page(1, '@game *1.Nf3 *1...d6 *2.g3 #D1 *2...e5 *3.Bg2 3.Nc3 *3...f5 4.Nc3', [wrong], true);
    const a = assemble([p]);
    expect(a.fragments).toHaveLength(1);
    expect(linkFor(a, p, 'D1').status).toBe('unused');
    expect(lineTo(a, linkFor(a, p, 'Nc3', 0))).toBe('Nf3 d6 g3 e5 Nc3');
    expect(lineTo(a, linkFor(a, p, 'Nc3', 1))).toBe('Nf3 d6 g3 e5 Bg2 f5 Nc3');
  });

  it('starts a game at an unmarked 1.e4 that fits nowhere else', () => {
    const p = page(1, '#D1 *1.Kd7 *1...Kg8 *1.e4 *c5 *2.d4 *cxd4', [diagram('D1', EXAMPLE_7, 'w')], true);
    const a = assemble([p]);
    expect(a.fragments.map((f) => f.origin)).toEqual(['diagram', 'start']);
    expect(lineTo(a, linkFor(a, p, 'cxd4'))).toBe('e4 c5 d4 cxd4');
  });

  it('accepts diagram rows that use digits for empty squares', () => {
    const d: PerceivedDiagram = { id: 'D1', box: [0, 0, 0, 0], rows: ['2rq1rk1', 'p..p.ppp', '8', '8', '8', '8', 'PPPPPPPP', 'R3K2R'], bottom: 'white', to_move: 'w' };
    const p = page(1, '#D1 *1.O-O', [d], true);
    expect(summarize(assemble([p]).links).placed).toBe(1);
  });

  it('restores a figurine that was not read at all', () => {
    // "14...Bf5" read as "14...f5": the knight on f6 stops the pawn, and only the bishop can go there.
    const p = page(1, '#D1 *14...f5', [diagram('D1', GAME1_AFTER_14_A5, 'b')], true);
    const a = assemble([p]);
    const link = linkFor(a, p, 'f5');
    expect(link.status).toBe('repaired');
    expect(a.nodes[link.node!]!.san).toBe('Bf5');
  });

  it('shows an unnumbered move that continues nothing as an idea', () => {
    const p = page(1, '#D1 *14...Bb7 ...Nd7 *15.O-O', [diagram('D1', GAME1_AFTER_14_A5, 'b')], true);
    const a = assemble([p]);
    const idea = linkFor(a, p, 'Nd7');
    expect(idea.status).toBe('plan');
    expect(idea.plan?.arrows).toEqual([['f6', 'd7']]);
    expect(lineTo(a, linkFor(a, p, 'O-O'))).toBe('Bb7 O-O');
  });

  it('repairs a move converted from descriptive notation onto the wrong wing', () => {
    // Capablanca, Chess Fundamentals, example 8: "1 K-K4, K-K3; 2 P-B5 ch, K-B3; 3 K-B4" converted
    // with the bishop's file taken as the c-file, where only the f-file makes sense.
    const p = page(1, '#D1 *1.Ke4 *Ke6 *2.c5+ *Kc6 *3.Kc4', [diagram('D1', '8/6p1/3k4/8/3K1PP1/8/8/8', 'w')], true);
    const a = assemble([p]);
    expect(a.links.filter((l) => l.status === 'unresolved')).toEqual([]);
    expect(lineTo(a, linkFor(a, p, 'Kc4'))).toBe('Ke4 Ke6 f5+ Kf6 Kf4');
    expect(linkFor(a, p, 'c5+').status).toBe('repaired');
  });

  it('does not place an illegal move', () => {
    const p = page(1, '#D1 *14...Bb7 *15.Qh5', [diagram('D1', GAME1_AFTER_14_A5, 'b')], true);
    expect(linkFor(assemble([p]), p, 'Qh5').status).toBe('unresolved');
  });

  it('rejects a malformed diagram', () => {
    const bad: PerceivedDiagram = { id: 'D1', box: [0, 0, 0, 0], rows: ['rnbqkbnr', 'pppp'], bottom: 'white', to_move: null };
    const p = page(1, '#D1 *1...e5', [bad], true);
    const a = assemble([p]);
    expect(linkFor(a, p, 'D1').status).toBe('invalid');
    expect(linkFor(a, p, 'e5').status).toBe('unresolved');
  });

  it('round-trips placements', () => {
    expect(compressPlacement(expandPlacement(GAME1_AFTER_16_ND7)!)).toBe(GAME1_AFTER_16_ND7);
  });
});

describe('move text', () => {
  it('drops check and mate marks, including doubled and old-style ones', () => {
    for (const raw of ['21.Ne7+', 'Ne7#', 'Ne7+#', 'Ne7++', 'Ne7†', 'Ne7+,', 'Ne7+!']) expect(cleanSan(raw)).toBe('Ne7');
    // Castling with zeros: the first 0 is not a move number.
    for (const raw of ['0-0', '12.0-0', '12 0-0+', 'O-O', 'o-o']) expect(cleanSan(raw)).toBe('O-O');
    for (const raw of ['0-0-0', '12...0-0-0', 'O-O-O']) expect(cleanSan(raw)).toBe('O-O-O');
  });

  it('plays a move the model read with a doubled mark', () => {
    // A knight on c6 gives check from e7; the king is on g8.
    const played = tryMove('6k1/8/2N5/8/8/8/8/6K1 w - - 0 1', cleanSan('Ne7+#'));
    expect(played?.san).toBe('Ne7+');
  });
});

describe('a note that looks ahead of the line', () => {
  // Like "27.Kf1 (after 28...e4, White will respond with 29.fxe4 fxe4 30.Kg2) Rg8 28.Bf2 b5":
  // the note is about a position the text only reaches a few moves later.
  it('is placed once the line reaches its position, and the line carries on where it was', () => {
    const p = page(1, '@game *1.e4 *1...e5 *2.Nf3 ( 3...Nf6 4.Ng5 d5 5.exd5 ) *Nc6 *3.Bc4 *Bc5 *4.c3', [], true);
    const a = assemble([p]);
    for (const m of ['Nf6', 'Ng5', 'd5', 'exd5']) expect(linkFor(a, p, m).status).toBe('placed');
    expect(lineTo(a, linkFor(a, p, 'exd5'))).toBe('e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5');
    expect(lineTo(a, linkFor(a, p, 'Bc5'))).toBe('e4 e5 Nf3 Nc6 Bc4 Bc5');
    expect(lineTo(a, linkFor(a, p, 'c3'))).toBe('e4 e5 Nf3 Nc6 Bc4 Bc5 c3');
  });

  it('stays unplaced, without disturbing the line, when the text never reaches its position', () => {
    const p = page(1, '@game *1.e4 *1...e5 ( 9...Nf6 Ng4 ) *2.Nf3 *Nc6', [], true);
    const a = assemble([p]);
    expect(linkFor(a, p, 'Nf6').status).toBe('unresolved');
    expect(linkFor(a, p, 'Ng4').status).toBe('unresolved');
    expect(lineTo(a, linkFor(a, p, 'Nc6'))).toBe('e4 e5 Nf3 Nc6');
  });
});

describe('a note held for a later position', () => {
  it('is replayed against the line without starting a fragment from a waiting diagram', () => {
    // The note (4.Qh5) is about a position not reached yet; a diagram where Qh5 is legal is
    // printed just before the line reaches it. The main line must carry on undisturbed.
    const p = page(1, '@game *1.e4 *1...e5 *2.Nf3 ( 4.Qh5 ) *2...Nc6 *3.Bb5 #D1 *3...a6 *4.Ba4 *4...Nf6', [diagram('D1', '4k3/8/8/8/8/8/8/3QK3', 'w')]);
    const a = assemble([p]);
    expect(a.fragments).toHaveLength(1);
    expect(linkFor(a, p, 'Ba4').status).toBe('placed');
    expect(linkFor(a, p, 'Nf6').status).toBe('placed');
    expect(lineTo(a, linkFor(a, p, 'Nf6'))).toBe('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6');
  });
});
