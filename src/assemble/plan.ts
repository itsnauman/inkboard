// Plan moves ("Ra1-b1-b7", "Bc3 followed by Qd4") are ideas, not lines.
// They are shown as arrows on the position under discussion; nothing is moved.

import type { Side } from '../perceive/types.ts';
import { cleanSan, tryMove, turnOf, withTurn } from './board.ts';

export interface PlanShape {
  /** Position the arrows are drawn on. */
  fen: string;
  arrows: [string, string][];
  /** Target squares when no origin could be found. */
  circles: string[];
  /** Position after the manoeuvre, used as a fallback reference for the next plan move in the same sentence. */
  after: string | null;
}

const ROUTE = /^([KQRBN]?)([a-h][1-8])((?:-[a-h][1-8])+)$/;

/**
 * Work out what to draw for one plan move on `fen`.
 * `chainFen` is the position after the previous plan move, tried when the piece
 * cannot reach the square from `fen` itself ("Bc3 followed by Qd4").
 */
export function resolvePlan(fen: string, text: string, side: Side | null, chainFen?: string | null): PlanShape {
  const san = cleanSan(text);

  const route = san.match(ROUTE);
  if (route) {
    const squares = [route[2]!, ...route[3]!.slice(1).split('-')];
    const arrows: [string, string][] = [];
    for (let i = 0; i + 1 < squares.length; i++) arrows.push([squares[i]!, squares[i + 1]!]);
    return { fen, arrows, circles: [], after: null };
  }

  const sides: Side[] = side ? [side] : [turnOf(fen), turnOf(fen) === 'w' ? 'b' : 'w'];
  for (const base of [fen, chainFen]) {
    if (!base) continue;
    for (const s of sides) {
      const played = tryMove(withTurn(base, s), san);
      if (played) return { fen, arrows: [[played.from, played.to]], circles: [], after: played.fen };
    }
  }

  const target = san.match(/[a-h][1-8]/g)?.pop();
  return { fen, arrows: [], circles: target ? [target] : [], after: null };
}
