// Descriptive notation ("P-K4", "KtxP", "KR-B1", "Castles") read against a position.
//
// Descriptive notation names squares from the mover's side and files by the piece
// that starts on them, so "B4" is c4 or f4, and a capture names the piece taken
// rather than its square: "BxB". Converted to algebraic without the position in
// mind, such a move is often given the wrong square. Read against the position,
// it almost always matches exactly one legal move, so the conversion is done here.

import { Chess, type Move } from 'chess.js';

type Piece = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';

export interface DescriptiveMove {
  castle?: 'k' | 'q';
  piece?: Piece;
  /** "K" or "Q" in front of the piece: the king's or the queen's one ("KR", "QB", "KKtP"). */
  wing?: 'k' | 'q';
  /** For a pawn named by its file ("KBP", "RP"): the files it may stand on. */
  pawnFiles?: string[];
  /** Where it goes, as printed from the mover's side ("QB4"); a capture may name a square too. */
  dest?: { files: string[]; rank: number };
  /** For a capture written with a piece ("BxKt", "QxKtP"): what is taken. */
  takes?: { piece: Piece; files?: string[] };
  capture: boolean;
  promotion?: Piece;
}

const PIECE: Record<string, Piece> = { K: 'k', Q: 'q', R: 'r', B: 'b', KT: 'n', N: 'n', P: 'p' };
/** Files named by the piece that starts on them; without a wing, either wing. */
const FILES: Record<string, string[]> = {
  QR: ['a'], QKT: ['b'], QN: ['b'], QB: ['c'], Q: ['d'], K: ['e'], KB: ['f'], KKT: ['g'], KN: ['g'], KR: ['h'],
  R: ['a', 'h'], KT: ['b', 'g'], N: ['b', 'g'], B: ['c', 'f'],
};
const NAME = '(?:KT|N|[KQRBP])';

/** A file group such as "QB" or "Kt", as a list of files; null if it is not one. */
function filesOf(name: string): string[] | null {
  return FILES[name] ?? null;
}

/** The mover or the piece taken: "KBP" -> pawn on the f-file; "QR" -> the queen's rook. */
function pieceOf(text: string): { piece: Piece; wing?: 'k' | 'q'; files?: string[] } | null {
  const m = text.match(new RegExp(`^([KQ])?(${NAME})?(${NAME})$`));
  if (!m) return null;
  const [, wing, middle, last] = m as unknown as [string, string | undefined, string | undefined, string];
  if (last === 'P' && (wing || middle)) {
    // A pawn named by its file: "KBP", "QP", "RP", "KtP".
    const files = filesOf(`${wing ?? ''}${middle ?? ''}`);
    return files ? { piece: 'p', files } : null;
  }
  if (middle) return null;
  const piece = PIECE[last];
  if (!piece) return null;
  if (!wing) return { piece };
  // "KB" is the king's bishop; "K" or "Q" alone are the king and queen themselves.
  if (piece === 'k' || piece === 'q') return null;
  return { piece, wing: wing === 'K' ? 'k' : 'q' };
}

/**
 * Parse a move as printed in descriptive notation. Returns null for anything else,
 * including ordinary algebraic moves, so callers can fall back to those.
 */
export function parseDescriptive(raw: string): DescriptiveMove | null {
  let s = raw.toUpperCase().replace(/\s+/g, '').replace(/[—–−]/g, '-').replace(/[×:]/g, 'X');
  s = s.replace(/[!?]+/g, '').replace(/[.,;]+$/, '');
  s = s.replace(/(DIS|DBL|DOUBLE)?(CH|CHECK|MATE|\+|#|†)+$/g, '').replace(/E\.?P\.?$/, '');
  if (/^(O-O-O|0-0-0|CASTLES(\(?Q(R|UEEN'?S?(SIDE)?)?\)?))$/.test(s)) return { castle: 'q', capture: false };
  if (/^(O-O|0-0|CASTLES(\(?K(R|ING'?S?(SIDE)?)?\)?)?)$/.test(s)) return { castle: 'k', capture: false };

  let promotion: Piece | undefined;
  const promo = s.match(/(?:=|\()(Q|R|B|KT|N)\)?$/);
  if (promo) {
    promotion = PIECE[promo[1]!];
    s = s.slice(0, promo.index);
  }

  const m = s.match(/^([A-Z]+)(?:\(([A-Z]+\d)\))?([-X])([A-Z]+\d?)$/);
  if (!m) return null;
  const [, moverText, , sep, targetText] = m as unknown as [string, string, string | undefined, string, string];
  const mover = pieceOf(moverText);
  if (!mover) return null;
  const move: DescriptiveMove = { piece: mover.piece, wing: mover.wing, pawnFiles: mover.files, capture: sep === 'X', promotion };

  const square = targetText.match(/^([A-Z]+)(\d)$/);
  if (square) {
    const files = filesOf(square[1]!);
    const rank = Number(square[2]);
    if (!files || rank < 1 || rank > 8) return null;
    move.dest = { files, rank };
  } else if (sep === 'X') {
    const taken = pieceOf(targetText);
    if (!taken) return null;
    move.takes = { piece: taken.piece, files: taken.files };
  } else {
    return null;
  }
  return move;
}

const colourOf = (square: string): 'light' | 'dark' => ((square.charCodeAt(0) - 97 + Number(square[1])) % 2 === 1 ? 'light' : 'dark');

/** Does a legal move fit what the descriptive move says? (The wing of the mover is checked separately.) */
function fits(d: DescriptiveMove, move: Move, side: 'w' | 'b'): boolean {
  if (d.castle) return d.castle === 'k' ? move.flags.includes('k') : move.flags.includes('q');
  if (move.flags.includes('k') || move.flags.includes('q')) return false;
  if (move.piece !== d.piece) return false;
  if (d.pawnFiles && !d.pawnFiles.includes(move.from[0]!)) return false;
  if (d.capture !== Boolean(move.captured)) return false;
  if (d.dest) {
    // Ranks count from the mover's side: Black's "K4" is e5.
    const rank = side === 'w' ? d.dest.rank : 9 - d.dest.rank;
    if (!d.dest.files.includes(move.to[0]!) || Number(move.to[1]) !== rank) return false;
  }
  if (d.takes) {
    if (move.captured !== d.takes.piece) return false;
    if (d.takes.files && !d.takes.files.includes(move.to[0]!)) return false;
  }
  if (move.promotion || d.promotion) return (move.promotion ?? null) === (d.promotion ?? 'q');
  return true;
}

/** "KR", "QKt", "KB": prefer the piece on that wing (for bishops, on that colour of square). */
function onWing(d: DescriptiveMove, move: Move, side: 'w' | 'b'): boolean {
  if (!d.wing) return true;
  if (d.piece === 'b') {
    // The queen's bishop starts on c1 (dark) for White and c8 (light) for Black.
    const queens = side === 'w' ? 'dark' : 'light';
    return (colourOf(move.from) === queens) === (d.wing === 'q');
  }
  const kingside = move.from[0]! >= 'e';
  return kingside === (d.wing === 'k');
}

/** Every legal move in `fen` that the descriptive move could mean, as SAN. */
export function descriptiveMatches(fen: string, d: DescriptiveMove): string[] {
  let chess: Chess;
  try {
    chess = new Chess(fen, { skipValidation: true });
  } catch {
    return [];
  }
  const side = chess.turn();
  const all = chess.moves({ verbose: true }).filter((m) => fits(d, m, side));
  // A wing qualifier narrows the choice when it can; pieces wander, so it never empties it.
  let narrowed = all.filter((m) => onWing(d, m, side));
  if (narrowed.length === 0) narrowed = all;
  // Two rooks (or knights) on the same wing: the queen's rook is the one nearer the a-file.
  if (d.wing && d.piece !== 'b' && new Set(narrowed.map((m) => m.from)).size > 1) {
    const files = narrowed.map((m) => m.from.charCodeAt(0));
    const edge = d.wing === 'q' ? Math.min(...files) : Math.max(...files);
    narrowed = narrowed.filter((m) => m.from.charCodeAt(0) === edge);
  }
  return narrowed.map((m) => m.san);
}
