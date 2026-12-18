// Connects the parts: a click on a highlight opens the board, stepping on the
// board moves the highlight on the page, moving a piece follows the book or
// starts a line of the reader's own, the engine evaluates whatever is showing,
// and a change in the analysis (more pages read, a diagram corrected)
// refreshes it all.

import type { Assembly, ItemRef } from '../assemble/assemble.ts';
import { Engine, unplayable, type Evaluation } from '../engine/engine.ts';
import type { BookAnalysis, MarkRef } from '../reader/analysis.ts';
import type { PageOverlays } from '../reader/overlay.tsx';
import { nearestRef, play, shown, startingBoard, step, viewFor, type LineView, type StepTarget, type StillView, type View } from './session.ts';
import { BoardWindow } from './window.tsx';

export interface BoardHost {
  analysis(): BookAnalysis | null;
  overlays: PageOverlays;
  goToPage(pageNumber: number): void;
}

const sameRef = (a: ItemRef | null, b: ItemRef | null) => a !== null && b !== null && a.page === b.page && a.index === b.index;

const ENGINE_KEY = 'inkboard.engine';
/** Wait this long after the position changes before starting the engine, so stepping quickly stays light. */
const ENGINE_DELAY_MS = 180;

export class BoardController {
  private readonly host: BoardHost;
  private readonly window: BoardWindow;
  private readonly engine: Engine;
  private view: View | null = null;
  /** The tree the current view was built from. */
  private tree: Assembly | null = null;
  private engineOn = localStorage.getItem(ENGINE_KEY) !== 'off';
  private engineTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(host: BoardHost) {
    this.host = host;
    this.window = new BoardWindow({
      onStep: (to) => this.step(to),
      onMove: (from, to) => this.move(from, to),
      onClose: () => this.close(),
      onEngineToggle: () => this.toggleEngine(),
      onVisibility: () => this.evaluate(),
    });
    this.engine = new Engine((evaluation) => this.onEvaluation(evaluation));
  }

  setSideBySide(enabled: boolean): void {
    this.window.setSideBySide(enabled);
    if (enabled && !this.view) this.resetBoard();
    else if (!enabled && this.view?.kind === 'still' && !this.view.origin) this.close();
    else if (this.view) this.evaluate();
  }

  private resetBoard(): void {
    this.view = startingBoard();
    this.render('white', false);
  }

  /** Show the position for the highlight that was clicked. */
  open(ref: MarkRef): void {
    const view = this.build(ref);
    if (!view) return;
    this.view = view;
    this.render(this.orientationFor(view, ref));
  }

  step(to: StepTarget): void {
    if (!this.view) return;
    const next = step(this.view, to);
    if (next === this.view) return;
    this.view = next;
    this.render();
  }

  close(): void {
    this.view = null;
    this.window.hide();
    this.engine.stop();
    clearTimeout(this.engineTimer);
    this.host.overlays.setActive(null);
  }

  /** The trees were rebuilt: node ids are new, so find the same place again by where it is printed. */
  treeChanged(): void {
    // Called on every change in the analysis; only a rebuilt tree concerns the board.
    const tree = this.host.analysis()?.tree;
    if (!this.view || tree === this.tree) return;
    const previous = this.view;
    const old = previous.kind === 'explore' ? previous.base : previous;
    if (!old.origin) return;
    const at = this.activeRef(old);
    const rebuilt = this.build(old.origin);
    if (!rebuilt) return this.window.sideBySide ? this.resetBoard() : this.close();

    let base: LineView | StillView = rebuilt;
    if (rebuilt.kind === 'line' && old.kind === 'line') {
      const index = rebuilt.line.findIndex((n) => n.refs.some((r) => sameRef(r, at)));
      base = { ...rebuilt, index: index >= 0 ? index : old.index < 0 ? -1 : rebuilt.index };
    }
    // The reader's own moves survive only if the position they started from is unchanged.
    this.view = previous.kind === 'explore' && shown(base).fen === shown(old).fen ? { ...previous, base } : base;
    // The reader did not ask for this refresh, so leave their scroll position alone.
    this.render(undefined, false);
  }

  /** Keyboard control while the board is open. Returns true if the key was used. */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.view || e.metaKey || e.ctrlKey || e.altKey) return false;
    switch (e.key) {
      case 'ArrowRight':
        this.step('next');
        return true;
      case 'ArrowLeft':
        this.step('prev');
        return true;
      case 'Home':
        this.step('start');
        return true;
      case 'End':
        this.step('end');
        return true;
      case 'f':
      case 'F':
        this.window.flip();
        return true;
      case 'b':
      case 'B':
        if (this.window.sideBySide) return false;
        this.window.toggleCollapsed();
        return true;
      case 'e':
      case 'E':
        this.toggleEngine();
        return true;
      case 'Escape':
        // First back to the book, then away.
        if (this.view.kind === 'explore') this.step('book');
        else if (this.window.sideBySide) this.resetBoard();
        else this.close();
        return true;
      default:
        return false;
    }
  }

  // --- the reader's own moves ------------------------------------------------------

  private move(from: string, to: string): void {
    if (!this.view) return;
    this.view = play(this.view, from, to);
    // Always redraw: even a move that changed nothing must be put back where the position says.
    this.render();
  }

  // --- engine ------------------------------------------------------------------------

  private toggleEngine(): void {
    this.engineOn = !this.engineOn;
    localStorage.setItem(ENGINE_KEY, this.engineOn ? 'on' : 'off');
    this.evaluate();
  }

  /** Start (or stop) the engine for whatever is on the board now. */
  private evaluate(): void {
    clearTimeout(this.engineTimer);
    if (!this.view || !this.engineOn || !this.window.isShowingBoard) {
      this.engine.stop();
      this.window.setEngine(this.engineOn && this.view !== null);
      return;
    }
    const fen = shown(this.view).fen;
    const problem = unplayable(fen);
    if (problem) {
      this.engine.stop();
      const note = problem === 'checkmate' ? 'Checkmate' : problem === 'stalemate' ? 'Stalemate' : 'This position cannot be analyzed';
      this.window.setEngine(true, note);
      return;
    }
    this.window.setEngine(true);
    this.engineTimer = setTimeout(() => this.engine.analyze(fen), ENGINE_DELAY_MS);
  }

  private onEvaluation(evaluation: Evaluation): void {
    // Ignore anything that is not about the position now on the board.
    if (this.view && this.engineOn && evaluation.fen === shown(this.view).fen) this.window.showEvaluation(evaluation);
  }

  // --- building and drawing ------------------------------------------------------------

  private build(ref: MarkRef): LineView | StillView | null {
    const analysis = this.host.analysis();
    const link = analysis?.link(ref);
    const perception = analysis?.perception(ref.page);
    const item = perception?.items[ref.index];
    if (!analysis || !link || !perception || !item) return null;
    const diagram = item.k === 'diagram' ? perception.diagrams.find((d) => d.id === item.m) : undefined;
    return viewFor(analysis.tree, link, diagram, item.m);
  }

  private orientationFor(view: View, ref: MarkRef): 'white' | 'black' {
    const analysis = this.host.analysis()!;
    if (view.kind === 'line') return analysis.orientation(view.fragment);
    const perception = analysis.perception(ref.page);
    const item = perception?.items[ref.index];
    return (item?.k === 'diagram' && perception?.diagrams.find((d) => d.id === item.m)?.bottom) || 'white';
  }

  /** Where on the page the book position behind the board is printed. */
  private activeRef(view: View): ItemRef | null {
    // While exploring, the page keeps showing where the reader left the book.
    if (view.kind === 'explore') return this.activeRef(view.base);
    if (view.kind === 'still') return view.origin;
    const node = shown(view).node;
    if (node) return nearestRef(node, view.origin);
    // At the start of the line: the diagram or heading it starts from.
    const tree = this.host.analysis()?.tree;
    const root = tree?.fragments[view.fragment]?.root;
    const start = tree?.links.find((l) => l.status === 'root' && l.node === root);
    return start ? { page: start.page, index: start.index } : null;
  }

  private title(view: View): string {
    if (view.kind === 'explore') return view.origin ? `Your moves · from ${this.title(view.base)}` : 'Your moves';
    if (view.kind === 'still') return view.origin ? `${view.caption} · page ${view.origin.page}` : 'Analysis board';
    const fragment = this.host.analysis()?.tree.fragments[view.fragment];
    if (!fragment) return '';
    return fragment.origin === 'start' ? `Game from page ${fragment.page}` : `Position from page ${fragment.page}`;
  }

  private render(orientation?: 'white' | 'black', follow = true): void {
    const view = this.view!;
    this.tree = this.host.analysis()?.tree ?? null;
    this.window.show(view, this.title(view), orientation);
    const active = this.activeRef(view);
    // Stepping can leave the page on screen; bring the page with the move into the reader.
    if (follow && active && !this.host.overlays.isAttached(active.page)) this.host.goToPage(active.page);
    this.host.overlays.setActive(active ? (mark) => sameRef((mark.ref as ItemRef | undefined) ?? null, active) : null, follow);
    this.evaluate();
  }
}
