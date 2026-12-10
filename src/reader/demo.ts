// The small board on the shelf: the position after 3.Bb5 from the sample text beside it,
// drawn with the same board and pieces as the floating window. It only shows; it never moves.

import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';

const RUY_LOPEZ = 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';

let ground: Api | null = null;

export function mountDemoBoard(host: HTMLElement): void {
  if (ground) {
    // The shelf was hidden while a book was open; the board has to measure itself again.
    ground.redrawAll();
    return;
  }
  ground = Chessground(host, {
    fen: RUY_LOPEZ,
    viewOnly: true,
    coordinates: true,
    lastMove: ['f1', 'b5'],
    animation: { enabled: false },
    drawable: { enabled: false, visible: true },
  });
}
