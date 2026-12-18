// Some digital diagrams are tables of Unicode characters. Recover the
// actual text before the diagram marker replaces it in reading order.
import type { FracBox } from './diagrams.ts';
import type { DiagramReading } from './prompt.ts';
import { occupancyMismatches, positionProblems } from './read-diagram.ts';
import type { Token } from './types.ts';

export function figurineBoard(tokens: Token[], box: FracBox, occupied: string[] | null): DiagramReading | null {
  if (!occupied) return null;
  const grid = Array<string>(64).fill('.');
  let home = 0;
  for (const token of tokens) {
    const [x0, y0, x1, y1] = token.box;
    const x = ((x0 + x1) / 2 - box[0]) * 8 / (box[2] - box[0]);
    const y = ((y0 + y1) / 2 - box[1]) * 8 / (box[3] - box[1]);
    if (x < 0 || x >= 8 || y < 0 || y >= 8) continue;
    const file = Math.floor(x), row = Math.floor(y);
    if (Math.abs(x - file - 0.5) > 0.3 || Math.abs(y - row - 0.5) > 0.3) return null;
    if (!/^[♔-♟]$/.test(token.text) || grid[row * 8 + file] !== '.') return null;
    const piece = 'KQRBNPkqrbnp'[token.text.charCodeAt(0) - 0x2654];
    grid[row * 8 + file] = piece;
    if (piece === 'P' || piece === 'p') home += (row - 3.5) * (piece === 'P' ? 1 : -1);
  }
  if (home <= 0) return null;
  const reading: DiagramReading = { rows: grid.join('').match(/.{8}/g)!, bottom: 'white', to_move: null };
  return positionProblems(reading).length || occupancyMismatches(reading, occupied) ? null : reading;
}
