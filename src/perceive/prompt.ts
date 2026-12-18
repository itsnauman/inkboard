// Instructions and output schemas for the two vision calls.
// Bump the version of a prompt whenever it or its schema changes: cached readings are keyed by it.

import type { PerceivedItem, Side, Token } from './types.ts';

export const PAGE_PROMPT_VERSION = 'p8';
export const MOVE_PROMPT_VERSION = 'm2';
export const DIAGRAM_PROMPT_VERSION = 'd6';

/** Text of the token that stands in for a diagram, e.g. "[DIAGRAM D1]". */
export const diagramMarker = (id: string) => `[DIAGRAM ${id}]`;

export const PAGE_PROMPT = `You read one page of a chess book and report every chess move on it as JSON.

You are given:
1. The page's words as numbered tokens ("id|text"), one printed line per line. They come from a PDF text layer or OCR and are OFTEN WRONG for chess notation: piece symbols become junk, "1" becomes "l", "b" becomes "h". Use tokens only to say WHERE something is. A token like "[DIAGRAM D1]" stands for a board diagram at that place on the page.
2. An image of the page. The image is the truth. Read every move from the image.

Transcription only. Do not reconstruct positions or calculate moves. In tabular scores, read across each row (white then black), even if the token numbers are out of order.

## items
One object per HALF-MOVE. Never combine a white and black move in one m. Never include move numbers or prose in m. For example, "12|2 13|Nf3 14|Nc6" gives two items with (t=[12,13], m="Nf3", n=2, s="w") and (t=[14], m="Nc6", n=0, s="-"). Include every alternative, even in lists such as "1...c5, 1...e6, and 1...c6". The last token in t must be the word showing the actual move, not just its number.
List, in reading order (finish one column before starting the next), every chess move on the page, with a marker for each diagram and for each place a new game starts. Fields:

- t: ids of the tokens that print this move, including its move number and dots, so "13...Qf7" may be several tokens. For an unnumbered move, just the move's own token(s).
- m: the move in English algebraic notation.
  - Pieces K Q R B N; no letter for pawns. Convert figurine symbols and other languages' letters. EXCEPTION: for old descriptive notation, copy the descriptive move into BOTH m and p, e.g. m="KR-B1", p="KR-B1". Never convert these to algebraic. Software handles the conversion. Look closely at small figurines: knight and bishop symbols are easily confused.
  - Captures with "x" (exd5, Nxe4). Castling "O-O" and "O-O-O". Promotion "e8=Q". Leave out check and mate signs ("+", "#") and "!" and "?".
  - Keep disambiguation as printed (Rfe1, Nbd7).
  - A manoeuvre printed as a route stays a route: "Ra1-b1-b7", "Bf1-c4", "c4-c5".
- p: only when the book prints the move in descriptive notation ("P-K4", "Kt-KB3", "BxB", "QxKtP", "KR-Q1", "Castles"): the move exactly as printed, with "-" for "to", "x" for "takes", "Kt" for the knight, and any "ch", "!" or "?" left out. Keep every qualifier the book prints ("KR", "QB", "KtP"), and do not resolve ambiguities: "B-B4" stays "B-B4". Otherwise "".
- n: the move number printed with this move, else 0. "14 Bxe4" -> 14. In "14 Bxe4 fxe4", fxe4 has n 0.
- s: "w" or "b" when the print makes the side explicit, else "-". A number followed by one dot or no dot is White ("14.Bxe4", "14 Bxe4"). A number followed by "..." is Black ("13...Qf7", or tabular "13 ... Rf7"). A move written with leading dots and no number ("...e5") is Black.
- k: what kind of mention it is.
  - "main": a move of the game or primary line the book is presenting: its score, usually bold or set apart on a line of its own. Where the book sets the game's moves in bold, a move in ordinary-weight text is never "main", even when it is the recommended move, a whole bulleted line, or a line the text discusses at length ("After 18.d5 Black has two ways...", "18...c4!? is an interesting idea"). Moves of a different game cited in the text ("another game went 11...Na5 12.Bd3 f5") are "var" too, though they were really played.
  - "var": a move in an analysis line or note that forms a concrete sequence which could be played out on a board.
  - "plan": a move mentioned as an idea, threat, intention or manoeuvre rather than as the next move of a concrete sequence. Typical cues: "threatening", "intending", "with the idea of", "followed by", "a later", "preparing", "the ... manoeuvre", or several moves by the same side in a row. Examples: "a target on a7 (which can be gobbled up by Ra1-b1-b7)", "after Bc3 followed by Qd4", "preparing c4-c5", "threatening 16 Bc4".
- d: bracket depth. 0 outside brackets; 1 inside one pair of ( ) or [ ]; 2 inside a bracket within a bracket.

Markers use the same fields:
- Diagram: one item for every "[DIAGRAM Dn]" token. k "diagram", m = the id ("D1"), t = [that token's id], n 0, d 0. s = "w" or "b" if a caption or a marker beside the diagram says who is to move ("White to move", a "W" or "B" next to the board), else "-". Put it where the diagram sits in reading order.
- Game start: k "game", m "", t = tokens of the heading, n 0, s "-", d 0. Use it when a new game, or a line starting at move 1 from the initial position, begins: a heading naming the players, or simply moves starting "1.e4" with no diagram to start from. A caption naming players under a diagram is not a game start, and neither is a running head that repeats the game's name at the top of every page.

Do not list: bare square names ("the pawn on e6"), results ("1-0"), evaluations, page numbers. Do not invent moves. If a move cannot be read even from the image, leave it out.

## page_kind
"chess" if the page has any moves or diagrams, "prose" if it is text without either, "other" for covers, contents, index and the like.`;

export const DIAGRAM_PROMPT = `You are shown a close crop of one printed chess diagram. Report the position as JSON.

- rows: exactly 8 strings of exactly 8 characters, copied AS PRINTED: the first string is the top row of the board, and characters go left to right. Uppercase KQRBNP for White pieces (drawn as outlines), lowercase kqrbnp for Black pieces (drawn solid). Use "." for an empty square. Never use digits. Do not rotate the board.
- bottom: "white" if White's home rank is at the bottom of the diagram as printed (the usual case), "black" if it is printed from Black's side (rank numbers increasing downwards, or files running h to a).
- to_move: "w" or "b" if something in the crop says who is to move (a caption, or a "W" or "B" beside the board), else "-".

How to read it:
- The board is the large square. Divide it into 8 equal rows and 8 equal columns and go square by square, row by row from the top.
- Dark squares are shaded or filled with hatching. Hatching alone is an empty square; a piece on a dark square is drawn over the hatching.
- Tell pieces apart by shape: a king has a cross on top, a queen a crown of points, a rook battlements, a bishop a mitre with a slit, a knight a horse's head, a pawn a small round head.
- Text around the board is not part of the position.
- Before answering, check: every row has 8 characters, and each side has exactly one king.`;

export const MOVE_PROMPT = `You are shown a magnified strip from a page of a chess book. Somewhere in it is one chess move that an earlier, wider reading got wrong. Read that move again from the image and report it as JSON.

- m: the move in English algebraic notation. Pieces K Q R B N, no letter for pawns, captures with "x", castling "O-O" or "O-O-O", promotion "e8=Q", no check or mate signs ("+", "#"), no "!" or "?". Convert figurine symbols to letters.

Look closely at the piece symbol: a king has a cross on top, a queen a crown of points, a rook battlements, a bishop a mitre with a slit, a knight a horse's head. Read the file letter and rank digit with the same care ("b" and "h", "c" and "e", "1" and "l" are easily confused).
If the move cannot be made out, return an empty string.`;

export const MOVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['m'],
  properties: { m: { type: 'string' } },
} as const;

export interface MoveContext {
  /** How the move was read before. */
  was: string;
  /** Printed move number and side, when known, to tell the move from its neighbours in the strip. */
  label: string;
  /** Legal corrections to choose between, when the rules narrowed it down. */
  candidates?: string[];
}

export function moveUserText({ was, label, candidates }: MoveContext): string {
  let text = `The move to read is ${label}. It was read as "${was}", which cannot be played in the position.`;
  if (candidates?.length) text += ` In that position these would be legal: ${candidates.join(', ')}. Say which one is printed, or what else if it is none of them.`;
  return text;
}

// Providers differ in how much JSON Schema they accept for strict output (Anthropic
// rejects nullable enums, for one), so the wire format has no nullable fields:
// "-" and 0 stand for "not stated" and are turned into null on the way in.
const SIDE = { type: 'string', enum: ['w', 'b', '-'] } as const;

export const PAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['page_kind', 'items'],
  properties: {
    page_kind: { type: 'string', enum: ['chess', 'prose', 'other'] },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['t', 'n', 's', 'm', 'p', 'k', 'd'],
        properties: {
          t: { type: 'array', items: { type: 'integer' } },
          n: { type: 'integer' },
          s: SIDE,
          m: { type: 'string' },
          p: { type: 'string' },
          k: { type: 'string', enum: ['main', 'var', 'plan', 'diagram', 'game'] },
          d: { type: 'integer' },
        },
      },
    },
  },
} as const;

export const DIAGRAM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['rows', 'bottom', 'to_move'],
  properties: {
    rows: { type: 'array', items: { type: 'string' } },
    bottom: { type: 'string', enum: ['white', 'black'] },
    to_move: SIDE,
  },
} as const;

export interface PageItems {
  page_kind: 'chess' | 'prose' | 'other';
  items: PerceivedItem[];
}

export interface DiagramReading {
  rows: string[];
  bottom: 'white' | 'black';
  to_move: Side | null;
}

const side = (v: unknown): Side | null => (v === 'w' || v === 'b' ? v : null);
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** Turn the model's wire format into typed values, tolerating small deviations from the schema. */
export function normalizePage(raw: any): PageItems {
  return {
    page_kind: raw?.page_kind === 'prose' || raw?.page_kind === 'other' ? raw.page_kind : 'chess',
    items: list(raw?.items).map((it) => ({
      t: list(it?.t).map(Number).filter(Number.isInteger),
      n: Number.isInteger(it?.n) && it.n > 0 ? it.n : null,
      s: side(it?.s),
      m: String(it?.m ?? ''),
      ...(typeof it?.p === 'string' && it.p.trim() ? { p: it.p.trim() } : {}),
      k: ['main', 'var', 'plan', 'diagram', 'game'].includes(it?.k) ? it.k : 'var',
      d: Number.isInteger(it?.d) && it.d > 0 ? it.d : 0,
    })),
  };
}

export function normalizeDiagram(raw: any): DiagramReading {
  return {
    // Anything that is not a piece letter, a digit or "." is a slip for an empty square (seen: an
    // "h" in place of "."); left in, it would make the whole diagram unusable.
    // Spacing between squares is dropped (". . k . ."); anything else that is not a piece letter,
    // a digit or "." is then a slip for an empty square.
    rows: list(raw?.rows).map((row) => String(row).replace(/\s+/g, '').replace(/[^pnbrqkPNBRQK1-8.]/g, '.')),
    bottom: raw?.bottom === 'black' ? 'black' : 'white',
    to_move: side(raw?.to_move),
  };
}

/** The text sent with a diagram crop. `occupied` is the local pixel analysis, when it could be made. */
export interface DiagramContext {
  /** The local pixel analysis, when it could be made. */
  occupied: string[] | null;
  /** A previous reading failed a local check. */
  retry?: boolean;
  /** Moves the book prints after this diagram, e.g. "1.b7 Rb8 2.Bxb8 Rxb8". */
  continuation?: string;
}

export function diagramUserText({ occupied, retry, continuation }: DiagramContext): string {
  let text = 'Read the position in this chess diagram.';
  if (occupied) {
    text +=
      `\n\nA pixel analysis of this diagram, top row first:\n${occupied.join('\n')}\n` +
      'Here "." is an empty square, "X" a square holding a piece of either colour, and "W" a square holding a piece that is certainly WHITE. ' +
      'It is reliable about WHERE pieces are, and about the piece being white where it says W, but knows nothing about which kind of piece each is. ' +
      'Put a piece on every marked square and none on the others, unless the image plainly shows the analysis is wrong.';
  }
  if (retry) text += '\n\nA previous reading of this diagram failed a consistency check. Go square by square with extra care.';
  if (continuation) {
    text +=
      `\n\nThe book continues from this position with these moves (main line and side lines, in the order printed):\n${continuation}\n` +
      'A previous reading of the diagram made some of them illegal, so at least one piece was misidentified. ' +
      'Read the diagram again from the image, and use the moves to settle any piece you are unsure of: ' +
      'a move like "Be5" needs a bishop that can reach e5, "Kg7" needs g7 to be free for the king, a capture needs something to capture.';
  }
  return text;
}

/** Group tokens into printed lines by vertical position and format them as "id|text". */
export function formatTokens(tokens: Token[]): string {
  const lines: string[] = [];
  let line: string[] = [];
  let lineMid = -1;
  let lineHeight = 0;
  for (const t of tokens) {
    const mid = (t.box[1] + t.box[3]) / 2;
    const height = t.box[3] - t.box[1];
    if (line.length && Math.abs(mid - lineMid) > 0.6 * Math.max(height, lineHeight)) {
      lines.push(line.join(' '));
      line = [];
    }
    if (!line.length) {
      lineMid = mid;
      lineHeight = height;
    }
    line.push(`${t.id}|${t.text}${t.figurine ? '{' + t.figurine + '}' : ''}`);
  }
  if (line.length) lines.push(line.join(' '));
  return lines.join('\n');
}

export function pageUserText(tokens: Token[]): string {
  const hint = tokens.some((t) => t.figurine)
    ? 'A suffix like {N} or {B} marks the piece symbol detected in that token. Use it to locate the move even if the OCR is garbled. Include moves inside parentheses, even when followed by the same line in a different order. Include threats and manoeuvres too.\n'
    : '';
  return `${hint}Tokens for this page:\n${formatTokens(tokens)}\n\nThe page image follows. Return the JSON reading of this page.`;
}
