// What one page looks like after perception (tokens from the text layer or OCR,
// plus the vision model's reading of moves and diagrams). This is the unit that
// gets cached per page; everything downstream is derived from it.

export type Side = 'w' | 'b';

/** A word on the page. Box is a fraction of the page: [x0, y0, x1, y1], origin top-left. */
export interface Token {
  id: number;
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** High-confidence inline piece symbol on a scan. */
  figurine?: string;
  box: [number, number, number, number];
}

export type ItemKind =
  | 'main' // move of the primary line (bold or tabular in most books)
  | 'var' // move inside a note or side line
  | 'plan' // an idea, not a playable sequence: "Ra1-b1-b7", "Bc3 followed by Qd4"
  | 'diagram' // marks where a diagram sits in reading order; `m` is the diagram id
  | 'game'; // a heading that starts a new game from move 1

/** One entry of the page's reading-order stream. Short keys keep model output small. */
export interface PerceivedItem {
  /** Token ids that make up this item on the page. */
  t: number[];
  /** Printed move number, when one is attached to this move. */
  n: number | null;
  /** Side making the move, when the text makes it explicit ("13..." is black). */
  s: Side | null;
  /** Normalized English SAN, a route like "Ra1-b1-b7", or a diagram id. */
  m: string;
  /**
   * The move as printed, when the book uses descriptive notation ("BxB", "KR-B1"). It says
   * more than any conversion of it made without the position, so the assembler reads it
   * against the position itself (see assemble/descriptive.ts).
   */
  p?: string;
  k: ItemKind;
  /** Parenthesis/bracket nesting depth; 0 is outside all brackets. */
  d: number;
  /**
   * Set when `m` was changed by the local repair (see perceive/recheck.ts) without a new look at
   * the print: the move is placed, but shown as a correction.
   */
  guess?: true;
}

export interface PerceivedDiagram {
  id: string;
  /** Board outline as a fraction of the page: [x0, y0, x1, y1]. Found locally from pixels. */
  box: [number, number, number, number];
  /** Eight strings of eight characters, exactly as printed top to bottom, left to right. '.' is empty. */
  rows: string[];
  /** Which side's home rank is at the bottom of the printed diagram. */
  bottom: 'white' | 'black';
  to_move: Side | null;
  /**
   * The reading still disagreed with the pixels, or made an impossible position, after its
   * retries: a few squares are likely wrong, so it may be matched to the position the text
   * has reached even when it is a few squares off.
   */
  doubtful?: true;
}

export interface PagePerception {
  page: number;
  page_kind: 'chess' | 'prose' | 'other';
  diagrams: PerceivedDiagram[];
  items: PerceivedItem[];
  /** SAN was read from the digital score. Preserve its piece letters during local repair. */
  verbatim?: true;
  /** True when the previous page was not analyzed, so no context carries over. */
  gapBefore?: boolean;
}
