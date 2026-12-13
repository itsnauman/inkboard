// Position helpers shared by the assembler and the plan-move resolver.

import { Chess } from 'chess.js';
import type { PerceivedDiagram, Side } from '../perceive/types.ts';

export const START_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

const PIECES = 'KQRBNPkqrbnp';

/** Expand a FEN piece placement to 64 characters ('.' for empty), a8 first. Null if malformed. */
export function expandPlacement(placement: string): string | null {
  const ranks = placement.split('/');
  if (ranks.length !== 8) return null;
  let out = '';
  for (const rank of ranks) {
    let row = '';
    for (const ch of rank) {
      if (ch >= '1' && ch <= '8') row += '.'.repeat(Number(ch));
      else if (PIECES.includes(ch)) row += ch;
      else return null;
    }
    if (row.length !== 8) return null;
    out += row;
  }
  return out;
}

export function compressPlacement(squares: string): string {
  const ranks: string[] = [];
  for (let r = 0; r < 8; r++) {
    let rank = '';
    let empty = 0;
    for (const ch of squares.slice(r * 8, r * 8 + 8)) {
      if (ch === '.') empty++;
      else {
        if (empty) rank += empty;
        empty = 0;
        rank += ch;
      }
    }
    if (empty) rank += empty;
    ranks.push(rank);
  }
  return ranks.join('/');
}

/** Turn a perceived diagram (rows as printed) into a standard FEN placement. Null if unusable. */
export function diagramPlacement(d: Pick<PerceivedDiagram, 'rows' | 'bottom'>): string | null {
  if (!Array.isArray(d.rows) || d.rows.length !== 8) return null;
  let squares = '';
  for (const raw of d.rows) {
    // Tolerate FEN habits creeping in: a digit standing for that many empty squares.
    const row = raw.replace(/\s/g, '').replace(/[-_·]/g, '.').replace(/[1-8]/g, (n) => '.'.repeat(Number(n)));
    if (row.length !== 8) return null;
    for (const ch of row) if (ch !== '.' && !PIECES.includes(ch)) return null;
    squares += row;
  }
  // Printed with Black at the bottom: the top-left square is h1, so reverse everything.
  if (d.bottom === 'black') squares = [...squares].reverse().join('');
  return compressPlacement(squares);
}

/** Number of squares that differ between two placements (Infinity if either is malformed). */
export function placementDistance(a: string, b: string): number {
  const ea = expandPlacement(a);
  const eb = expandPlacement(b);
  if (!ea || !eb) return Infinity;
  let n = 0;
  for (let i = 0; i < 64; i++) if (ea[i] !== eb[i]) n++;
  return n;
}

export const placementOf = (fen: string): string => fen.split(' ')[0]!;
export const turnOf = (fen: string): Side => (fen.split(' ')[1] === 'b' ? 'b' : 'w');

/** A diagram does not show castling rights; allow castling wherever king and rook are at home. */
export function inferCastling(placement: string): string {
  const sq = expandPlacement(placement);
  if (!sq) return '-';
  const at = (file: number, rankFromTop: number) => sq[rankFromTop * 8 + file];
  let rights = '';
  if (at(4, 7) === 'K') {
    if (at(7, 7) === 'R') rights += 'K';
    if (at(0, 7) === 'R') rights += 'Q';
  }
  if (at(4, 0) === 'k') {
    if (at(7, 0) === 'r') rights += 'k';
    if (at(0, 0) === 'r') rights += 'q';
  }
  return rights || '-';
}

export function makeFen(placement: string, turn: Side, ply = 0): string {
  return `${placement} ${turn} ${inferCastling(placement)} - 0 ${Math.floor(ply / 2) + 1}`;
}

/** Same position with the other side (or a chosen side) to move; en passant is dropped. */
export function withTurn(fen: string, turn: Side): string {
  const f = fen.split(' ');
  return `${f[0]} ${turn} ${f[2] ?? '-'} - ${f[4] ?? '0'} ${f[5] ?? '1'}`;
}

/** Ply index of a printed move: 1.e4 is 0, 1...e5 is 1, 2.Nf3 is 2. */
export const plyOf = (num: number, side: Side): number => 2 * (num - 1) + (side === 'b' ? 1 : 0);

/** Clean up a SAN string as printed or as returned by the vision model. */
export function cleanSan(raw: string): string {
  let s = raw.trim();
  // A move number is never directly followed by "-": that keeps the first 0 of "0-0" out of it.
  s = s.replace(/^\d+(?!-)\s*\.*\s*/, '').replace(/^(\.\.\.|…)\s*/, '');
  // Models occasionally append a remark to the move; the move is the first word.
  s = s.split(/\s+/)[0] ?? '';
  s = s.replace(/[×:]/g, 'x');
  s = s.replace(/e\.?p\.?$/i, '');
  s = s.replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O').replace(/^o-o-o/, 'O-O-O').replace(/^o-o/, 'O-O');
  s = s.replace(/[!?]+/g, '').replace(/[,;.]+$/, '');
  // Check and mate marks carry nothing the replay needs, and the rules library rejects
  // doubled or old-style ones ("+#", "++", "†") that models and books sometimes produce.
  s = s.replace(/[+#†‡]+$/, '');
  return s;
}

/** What a SAN says, reduced to the parts that must agree: piece, capture, destination, promotion. */
function sanKey(san: string): string | null {
  const s = san.replace(/[+#!?]/g, '');
  if (s.startsWith('O-O-O')) return 'O-O-O';
  if (s.startsWith('O-O')) return 'O-O';
  const squares = s.match(/[a-h][1-8]/g);
  if (!squares) return null;
  const piece = /^[KQRBN]/.test(s) ? s[0]! : 'P';
  const promo = s.match(/=?([QRBN])$/);
  const promoPart = piece === 'P' && promo ? promo[1] : '';
  // Whether it captures counts too: the rules library reads "Nd6" as "Nxd6" when a piece stands on
  // d6, but a book that prints "Nd6" means a quiet move, and a capture there says the position is wrong.
  const capture = s.includes('x') ? 'x' : '';
  return `${piece}${capture}${squares[squares.length - 1]}${promoPart}`;
}

export interface Played {
  fen: string;
  san: string;
  from: string;
  to: string;
}

/**
 * Play `san` from `fen` if it is legal. chess.js's permissive parser can match
 * garbage, so the move it returns must agree with what was asked for.
 */
export function tryMove(fen: string, san: string): Played | null {
  const wanted = sanKey(san);
  if (!wanted) return null;
  try {
    const chess = new Chess(fen, { skipValidation: true });
    const move = chess.move(san, { strict: false });
    if (sanKey(move.san) !== wanted) return null;
    return { fen: chess.fen(), san: move.san, from: move.from, to: move.to };
  } catch {
    return null;
  }
}
