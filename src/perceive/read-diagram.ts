// Read one diagram and check the answer before trusting it.
//
// A cheap, fast reading is right most of the time. Two local checks catch part
// of the rest: the position must be structurally possible, and its occupied
// squares must match what the pixels show. When a check fails the diagram is
// read again with more reasoning effort. Mistakes these checks cannot see (one
// piece taken for another) are caught later, when the moves printed after the
// diagram fail to replay; see recheck.ts.

import { diagramPlacement, expandPlacement } from '../assemble/board.ts';
import { readDiagram, type CallOptions, type ReasoningEffort, type Usage } from './openrouter.ts';
import type { DiagramReading } from './prompt.ts';

export interface CheckedDiagram {
  reading: DiagramReading;
  /** Structural problems with the position ("no white king"); empty when it is plausible. */
  problems: string[];
  /** Squares where the reading and the pixel analysis disagree about a piece being there; null if no analysis. */
  mismatches: number | null;
  /** Pieces whose colour was taken from the pixels instead of the model. */
  corrected: number;
  attempts: number;
  usage: Usage;
  ms: number;
}

/** Reasons a reading cannot be a real position. */
export function positionProblems(reading: DiagramReading): string[] {
  const placement = diagramPlacement(reading);
  const squares = placement && expandPlacement(placement);
  if (!squares) return ['board is not 8 rows of 8 squares'];
  const count = (ch: string) => [...squares].filter((c) => c === ch).length;
  const problems: string[] = [];
  if (count('K') !== 1) problems.push(`${count('K')} white kings`);
  if (count('k') !== 1) problems.push(`${count('k')} black kings`);
  if (count('P') > 8) problems.push('more than 8 white pawns');
  if (count('p') > 8) problems.push('more than 8 black pawns');
  if (/[Pp]/.test(squares.slice(0, 8) + squares.slice(56))) problems.push('pawn on the first or last rank');
  // Three knights or rooks of one side take a promotion to one, which real games almost never have;
  // pieces shuffled along a row ("p n p p n p" read as "p n p n p n") are a likelier cause.
  for (const [piece, name] of [['N', 'white knights'], ['n', 'black knights'], ['R', 'white rooks'], ['r', 'black rooks']] as const) {
    if (count(piece) > 2) problems.push(`${count(piece)} ${name}`);
  }
  // Two bishops of one side on squares of one colour take a promotion to a bishop, which real
  // games almost never have; a misread piece is far likelier.
  for (const bishop of ['B', 'b']) {
    const colours = [...squares].flatMap((c, i) => (c === bishop ? [((i % 8) + Math.floor(i / 8)) % 2] : []));
    if (colours.filter((c) => c === 0).length > 1 || colours.filter((c) => c === 1).length > 1) {
      problems.push(`two ${bishop === 'B' ? 'white' : 'black'} bishops on squares of the same colour`);
    }
  }
  return problems;
}

const printedRow = (reading: DiagramReading, r: number): string =>
  (reading.rows[r] ?? '').replace(/[1-8]/g, (d) => '.'.repeat(Number(d))).padEnd(8, '?');

/** Number of squares where the reading (as printed) and the pixel analysis disagree about a piece being there. */
export function occupancyMismatches(reading: DiagramReading, occupied: string[] | null): number | null {
  if (!occupied) return null;
  let n = 0;
  for (let r = 0; r < 8; r++) {
    const row = printedRow(reading, r);
    for (let c = 0; c < 8; c++) if ((row[c] !== '.') !== (occupied[r]![c] !== '.')) n++;
  }
  return n;
}

/**
 * Where the pixels are sure a piece is white ('W') and the reading has a black
 * piece there, keep the piece and make it white. A white piece on a shaded
 * square read as black is the model's most common slip, and the pixel evidence
 * for it is unambiguous.
 */
export function applyColours(reading: DiagramReading, occupied: string[] | null): { reading: DiagramReading; corrected: number } {
  if (!occupied) return { reading, corrected: 0 };
  let corrected = 0;
  const rows = occupied.map((hint, r) => {
    const row = printedRow(reading, r);
    if (row.length !== 8) return reading.rows[r] ?? '';
    return [...row]
      .map((ch, c) => {
        if (!/[a-zA-Z]/.test(ch)) return ch;
        const wanted = hint[c] === 'W' ? ch.toUpperCase() : ch;
        if (wanted !== ch) corrected++;
        return wanted;
      })
      .join('');
  });
  return corrected ? { reading: { ...reading, rows }, corrected } : { reading, corrected: 0 };
}

/** Lower is better: structural problems weigh far more than a stray square. */
export function checkScore(reading: DiagramReading, occupied: string[] | null): number {
  return positionProblems(reading).length * 10 + (occupancyMismatches(reading, occupied) ?? 0);
}

export async function readDiagramChecked(
  imageDataUrl: string,
  occupied: string[] | null,
  opts: CallOptions,
  retryEffort: ReasoningEffort = 'medium',
): Promise<CheckedDiagram> {
  const assess = (raw: DiagramReading) => {
    const { reading, corrected } = applyColours(raw, occupied);
    return { reading, corrected, problems: positionProblems(reading), mismatches: occupancyMismatches(reading, occupied) };
  };
  const first = await readDiagram(imageDataUrl, { occupied }, opts);
  let best = assess(first.value);
  const usage = { ...first.usage };
  let ms = first.ms;
  let attempts = 1;

  if (checkScore(best.reading, occupied) > 0) {
    attempts = 2;
    try {
      const second = await readDiagram(imageDataUrl, { occupied, retry: true }, { ...opts, reasoningEffort: retryEffort });
      usage.promptTokens += second.usage.promptTokens;
      usage.completionTokens += second.usage.completionTokens;
      usage.reasoningTokens += second.usage.reasoningTokens;
      usage.cost += second.usage.cost;
      ms += second.ms;
      const candidate = assess(second.value);
      if (checkScore(candidate.reading, occupied) < checkScore(best.reading, occupied)) best = candidate;
    } catch {
      // Keep the first reading; its problems are reported to the caller.
    }
  }
  return { ...best, attempts, usage, ms };
}
