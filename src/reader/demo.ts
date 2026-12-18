import { Chessground } from '@lichess-org/chessground';
import { Chess } from 'chess.js';

const opening = [
  ['e4', 'White takes space in the center and opens a diagonal for the bishop.'],
  ['d5', 'Black immediately challenges the pawn on e4.'],
  ['exd5', 'White captures the pawn on d5.'],
  ['Qxd5', 'Black recaptures with the queen.'],
  ['Nc3', 'White develops a knight with an attack on the queen.'],
  ['Qa5', 'The queen retreats along the fifth rank.'],
  ['d4', 'White takes space and opens the diagonal for the bishop on c1.'],
  ['Nf6', 'The knight on f6 controls e4.'],
] as const;

export function mountDemoBoard(host: HTMLElement): void {
  const moves = document.getElementById('sample-moves')!;
  const note = document.getElementById('sample-note')!;
  const game = new Chess();
  const ground = Chessground(host, {
    viewOnly: true,
    orientation: 'black',
    coordinates: true,
    animation: { enabled: !matchMedia('(prefers-reduced-motion: reduce)').matches, duration: 180 },
    drawable: { enabled: false },
  });
  const buttons = opening.map(([san, explanation], i) => {
    const { from, to, after } = game.move(san);
    const button = document.createElement('button');
    button.textContent = i % 2 ? san : `${i / 2 + 1}.${san}`;
    button.onclick = () => {
      for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
      ground.set({ fen: after, lastMove: i === opening.length - 1 ? undefined : [from, to] });
      host.setAttribute('aria-label', `Scandinavian Defense after ${san}`);
      note.textContent = explanation;
    };
    return button;
  });
  moves.replaceChildren(...buttons);
  buttons.at(-1)!.click();
}
