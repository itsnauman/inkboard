// Stockfish, running in a worker from the extension's own files, spoken to in
// UCI. One position is analyzed at a time; asking for another stops the first.

import { Chess, validateFen } from 'chess.js';

/** Where the build puts the engine (see scripts/copy-assets.mjs). Resolved when first needed, in the page. */
const engineUrl = () => new URL('./stockfish/stockfish-19-lite-single.js', document.baseURI).href;
const DEPTH = 22;

export interface Evaluation {
  fen: string;
  depth: number;
  /** Centipawns from White's point of view; absent when there is a forced mate. */
  cp?: number;
  /** Moves to mate; positive when White mates, negative when Black does. */
  mate?: number;
  /** Best line found, as SAN moves. */
  line: string[];
  /** The best move's squares, for an arrow on the board. */
  best: [string, string] | null;
}

/** Why a position cannot be analyzed, or null if it can. */
export function unplayable(fen: string): string | null {
  if (!validateFen(fen).ok) return 'not a legal position';
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return 'not a legal position';
  }
  // The side that just moved cannot have left its own king in check.
  const waiting = chess.turn() === 'w' ? 'b' : 'w';
  const king = chess.board().flat().find((p) => p?.type === 'k' && p.color === waiting);
  if (king && chess.isAttacked(king.square, chess.turn())) return 'not a legal position';
  if (chess.isCheckmate()) return 'checkmate';
  if (chess.isStalemate()) return 'stalemate';
  return null;
}

/** Turn the engine's line (e2e4 e7e5 ...) into SAN from the given position. */
function toSan(fen: string, uci: string[], limit: number): { line: string[]; best: [string, string] | null } {
  const chess = new Chess(fen);
  const line: string[] = [];
  let best: [string, string] | null = null;
  for (const move of uci.slice(0, limit)) {
    try {
      const made = chess.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] });
      if (!best) best = [made.from, made.to];
      line.push(made.san);
    } catch {
      break;
    }
  }
  return { line, best };
}

export class Engine {
  private worker: Worker | null = null;
  private ready = false;
  /** The position being searched, if a search is running. */
  private searching: string | null = null;
  /** The position to search as soon as the running search has stopped. */
  private waiting: string | null = null;
  private readonly onUpdate: (evaluation: Evaluation) => void;

  constructor(onUpdate: (evaluation: Evaluation) => void) {
    this.onUpdate = onUpdate;
  }

  /** Analyze a position, replacing whatever was being analyzed. The caller checks it is playable. */
  analyze(fen: string): void {
    if (!this.worker) this.start();
    if (!this.ready || this.searching) {
      // Not ready yet, or busy: remember the latest request and (if busy) cut the current search short.
      this.waiting = fen;
      if (this.searching) this.worker!.postMessage('stop');
      return;
    }
    this.go(fen);
  }

  stop(): void {
    this.waiting = null;
    if (this.searching) this.worker?.postMessage('stop');
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    this.searching = null;
    this.waiting = null;
  }

  private start(): void {
    this.worker = new Worker(engineUrl());
    this.worker.onmessage = (e: MessageEvent<string>) => this.receive(String(e.data));
    this.worker.postMessage('uci');
    this.worker.postMessage('isready');
  }

  private go(fen: string): void {
    this.searching = fen;
    this.worker!.postMessage(`position fen ${fen}`);
    this.worker!.postMessage(`go depth ${DEPTH}`);
  }

  private receive(line: string): void {
    if (line === 'readyok') {
      this.ready = true;
      const next = this.waiting;
      this.waiting = null;
      if (next) this.go(next);
      return;
    }
    if (line.startsWith('bestmove')) {
      // The search ended, by finishing or by being stopped; start the one that was waiting.
      this.searching = null;
      const next = this.waiting;
      this.waiting = null;
      if (next) this.go(next);
      return;
    }
    // Output still arriving from a search that has been superseded is of no interest.
    if (!this.searching || this.waiting || !line.startsWith('info ') || /\b(upper|lower)bound\b/.test(line)) return;
    const depth = line.match(/\bdepth (\d+)/);
    const score = line.match(/\bscore (cp|mate) (-?\d+)/);
    const pv = line.match(/\bpv (.+)$/);
    if (!depth || !score || !pv) return;

    const fen = this.searching;
    // The engine scores for the side to move; report everything from White's side.
    const sign = fen.split(' ')[1] === 'b' ? -1 : 1;
    const value = sign * Number(score[2]);
    this.onUpdate({
      fen,
      depth: Number(depth[1]),
      ...(score[1] === 'cp' ? { cp: value } : { mate: value }),
      ...toSan(fen, pv[1]!.trim().split(/\s+/), 6),
    });
  }
}

/** "+0.9", "-2.3", "#4", "#-2": an evaluation as a reader expects to see it. */
export function formatScore(e: Pick<Evaluation, 'cp' | 'mate'>): string {
  if (e.mate !== undefined) return `#${e.mate}`;
  const pawns = (e.cp ?? 0) / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}

/** Share of the evaluation bar that is White's, from 0 to 1. */
export function whiteShare(e: Pick<Evaluation, 'cp' | 'mate'>): number {
  if (e.mate !== undefined) return e.mate > 0 ? 1 : 0;
  // A logistic curve: a pawn up is a clear edge, five pawns up is nearly the whole bar.
  return 1 / (1 + Math.exp(-0.004 * (e.cp ?? 0)));
}
