// The floating board: a small window over the page with the board, an
// evaluation bar, a one-row strip of the line being followed, and step
// controls. It can be dragged by its title bar, resized from its corner,
// flipped and collapsed, and it remembers where it was put. It only draws and
// reports what the reader did; what to show is decided in session.ts.

import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { DrawBrushes, DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import '@lichess-org/chessground/assets/chessground.base.css';
import './pieces.css';
import { Chess } from 'chess.js';
import { formatScore, whiteShare, type Evaluation } from '../engine/engine.ts';
import { icon, type IconName } from '../ui/icons.ts';
import './board.css';
import { legalMoves, ownTexts, shown, type StepTarget, type View } from './session.ts';

export interface BoardEvents {
  onStep(to: StepTarget): void;
  /** The reader dragged a piece from one square to another. */
  onMove(from: string, to: string): void;
  onClose(): void;
  onEngineToggle(): void;
  /** The window was collapsed or expanded. */
  onVisibility(): void;
}

interface Placement {
  x: number;
  y: number;
  width: number;
  collapsed: boolean;
}

const MIN_WIDTH = 220;
const MAX_WIDTH = 760;
const STORAGE_KEY = 'inkboard.board';

function inCheck(fen: string): boolean {
  try {
    return new Chess(fen, { skipValidation: true }).inCheck();
  } catch {
    return false;
  }
}

/** Keep receiving the pointer while it is dragged outside the element. */
function capture(target: HTMLElement, pointerId: number): void {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // The pointer is already gone (or was never real); dragging still works while over the element.
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class BoardWindow {
  private readonly root = el('section', 'ib-window');
  private readonly title = el('span', 'ib-title');
  private readonly boardHost = el('div', 'ib-board');
  private readonly evalFill = el('div', 'ib-eval-fill');
  private readonly strip = el('div', 'ib-strip');
  private readonly engineLine = el('div', 'ib-engine');
  private readonly bookButton: HTMLButtonElement;
  private readonly engineButton: HTMLButtonElement;
  private readonly ground: Api;
  private readonly events: BoardEvents;
  private placement: Placement;
  private orientation: 'white' | 'black' = 'white';
  /** Arrows that belong to the position itself (an idea move), as opposed to the engine's suggestion. */
  private viewShapes: DrawShape[] = [];
  private engineShape: DrawShape | null = null;
  private engineShown = false;

  constructor(events: BoardEvents) {
    this.events = events;
    this.placement = this.restore();

    const button = (glyph: IconName, tip: string, action: () => void, label = '', className = 'ib-button') => {
      const b = el('button', className);
      b.append(icon(glyph, label ? 16 : 18));
      if (label) b.append(label);
      else b.setAttribute('aria-label', tip.replace(/ \(.*\)$/, ''));
      b.title = tip;
      b.type = 'button';
      b.addEventListener('click', action);
      return b;
    };

    const bar = el('header', 'ib-bar');
    bar.append(
      this.title,
      button('flip', 'Flip the board (F)', () => this.flip()),
      button('collapse', 'Collapse (B)', () => this.toggleCollapsed()),
      button('close', 'Close (Esc)', () => events.onClose()),
    );

    const evalBar = el('div', 'ib-eval');
    evalBar.append(this.evalFill);
    // A ChessBase-style frame around the board; the coordinates sit in it.
    const frame = el('div', 'ib-frame');
    frame.append(this.boardHost);
    const stage = el('div', 'ib-stage');
    stage.append(evalBar, frame);

    this.bookButton = button('back', 'Back to the book line (Esc)', () => events.onStep('book'), 'Book', 'ib-button ib-pill ib-book');
    this.engineButton = button('engine', 'Engine evaluation on or off (E)', () => events.onEngineToggle(), 'Engine', 'ib-button ib-pill ib-engine-toggle');
    this.engineButton.setAttribute('aria-pressed', 'false');
    const controls = el('div', 'ib-controls');
    controls.append(
      button('chevron-first', 'Start of the line (Home)', () => events.onStep('start')),
      button('chevron-left', 'Back one move (←)', () => events.onStep('prev')),
      button('chevron-right', 'Forward one move (→)', () => events.onStep('next')),
      button('chevron-last', 'End of the line (End)', () => events.onStep('end')),
      this.bookButton,
      this.engineButton,
    );

    const grip = el('div', 'ib-grip');
    grip.title = 'Drag to resize';
    this.root.append(bar, stage, this.strip, this.engineLine, controls, grip);
    this.root.hidden = true;
    document.body.append(this.root);

    this.ground = Chessground(this.boardHost, {
      coordinates: true,
      // Lets scripted tests on the dev server move pieces with synthetic pointer events; never on in a build.
      trustAllEvents: import.meta.env.DEV,
      movable: { free: false, showDests: true, rookCastle: false, events: { after: (from, to) => events.onMove(from, to) } },
      premovable: { enabled: false },
      animation: { enabled: true, duration: 160 },
      highlight: { lastMove: true, check: true },
      drawable: {
        enabled: true,
        // Idea arrows in the page's idea colour; the engine's suggestion fainter, in the accent.
        // These are merged into the default brushes, which the type insists on listing.
        brushes: {
          idea: { key: 'idea', color: '#7a3fd1', opacity: 0.85, lineWidth: 10 },
          engine: { key: 'engine', color: '#1a6ae0', opacity: 0.45, lineWidth: 14 },
        } as Partial<DrawBrushes> as DrawBrushes,
      },
    });

    // A handle for scripted tests on the dev server.
    if (import.meta.env.DEV) (window as unknown as { __inkboardGround: Api }).__inkboardGround = this.ground;

    this.makeDraggable(bar);
    this.makeResizable(grip);
    window.addEventListener('resize', () => this.apply());
    this.apply();
  }

  /** On screen and not collapsed: whether there is a board for the engine to serve. */
  get isShowingBoard(): boolean {
    return !this.root.hidden && !this.placement.collapsed;
  }

  show(view: View, title: string, orientation?: 'white' | 'black'): void {
    if (orientation) this.orientation = orientation;
    const wasHidden = this.root.hidden;
    this.root.hidden = false;
    const still = view.kind === 'still';
    this.root.classList.toggle('ib-still', still);
    this.root.classList.toggle('ib-exploring', view.kind === 'explore');
    this.root.classList.toggle('ib-flipped', this.orientation === 'black');
    this.title.textContent = title;
    this.title.title = title;

    const { fen, lastMove } = shown(view);
    const turn = fen.split(' ')[1] === 'b' ? 'black' : 'white';
    this.viewShapes = still
      ? [
          ...view.arrows.map(([orig, dest]) => ({ orig: orig as Key, dest: dest as Key, brush: 'idea' })),
          ...view.circles.map((orig) => ({ orig: orig as Key, brush: 'idea' })),
        ]
      : [];
    this.engineShape = null;
    this.ground.set({
      fen,
      orientation: this.orientation,
      turnColor: turn,
      lastMove: (lastMove as Key[] | null) ?? undefined,
      check: inCheck(fen),
      // The side to move may be moved, to follow the book by hand or to try something else.
      movable: { color: turn, dests: legalMoves(fen) as Map<Key, Key[]> },
    });
    this.drawShapes();
    this.drawStrip(view);
    // The board measures itself when created, while still hidden; it has to measure again once on
    // screen. Only then: a full redraw rebuilds the board's elements and would cut animations short.
    if (wasHidden) this.ground.redrawAll();
  }

  hide(): void {
    this.root.hidden = true;
  }

  flip(): void {
    this.orientation = this.orientation === 'white' ? 'black' : 'white';
    this.ground.set({ orientation: this.orientation });
    this.root.classList.toggle('ib-flipped', this.orientation === 'black');
  }

  toggleCollapsed(): void {
    this.placement.collapsed = !this.placement.collapsed;
    this.apply();
    this.save();
    if (!this.placement.collapsed) this.ground.redrawAll();
    this.events.onVisibility();
  }

  // --- engine --------------------------------------------------------------------

  /** Show whether the engine is on, and clear what it last said. */
  setEngine(on: boolean, note = ''): void {
    this.root.classList.toggle('ib-engine-on', on);
    this.engineButton.classList.toggle('ib-pressed', on);
    this.engineButton.setAttribute('aria-pressed', String(on));
    this.engineLine.textContent = on ? note || 'Thinking…' : '';
    this.evalFill.style.transform = 'scaleY(0.5)';
    this.engineShape = null;
    this.drawShapes();
    // The evaluation bar appearing or going changes the board's size.
    if (on !== this.engineShown) this.ground.redrawAll();
    this.engineShown = on;
  }

  showEvaluation(e: Evaluation): void {
    this.evalFill.style.transform = `scaleY(${whiteShare(e).toFixed(3)})`;
    const score = el('b', 'ib-score', formatScore(e));
    this.engineLine.replaceChildren(score, ` depth ${e.depth} · ${e.line.join(' ')}`);
    this.engineLine.title = e.line.join(' ');
    this.engineShape = e.best ? { orig: e.best[0] as Key, dest: e.best[1] as Key, brush: 'engine' } : null;
    this.drawShapes();
  }

  private drawShapes(): void {
    this.ground.setAutoShapes(this.engineShape ? [...this.viewShapes, this.engineShape] : this.viewShapes);
  }

  // --- the strip -----------------------------------------------------------------

  private drawStrip(view: View): void {
    const move = (text: string, className: string, to: StepTarget) => {
      const b = el('button', className, text);
      b.type = 'button';
      b.addEventListener('click', () => this.events.onStep(to));
      return b;
    };
    const base = view.kind === 'explore' ? view.base : view;
    const exploring = view.kind === 'explore';
    const children: HTMLElement[] = [];

    if (base.kind === 'still') {
      children.push(el('span', 'ib-caption', base.caption));
    } else {
      // While exploring, only the book moves up to the point of departure are relevant.
      const upTo = exploring ? base.index : base.line.length - 1;
      for (let i = 0; i <= upTo; i++) {
        const current = !exploring && i === base.index;
        children.push(move(base.text[i]!, `ib-move${current ? ' ib-current' : ''}${exploring ? ' ib-left-behind' : ''}`, { book: i }));
      }
    }
    if (view.kind === 'explore') {
      ownTexts(view).forEach((text, i) => {
        children.push(move(text, `ib-move ib-own${i === view.index ? ' ib-current' : ''}`, { own: i }));
      });
    }
    this.strip.replaceChildren(...children);
    const current = this.strip.querySelector<HTMLElement>('.ib-current');
    // Keep the current move in sight without touching the page's own scrolling.
    this.strip.scrollLeft = current ? current.offsetLeft - this.strip.clientWidth / 2 + current.offsetWidth / 2 : 0;
  }

  // --- placement -----------------------------------------------------------------

  private restore(): Placement {
    const fallback: Placement = { x: window.innerWidth - 380, y: 72, width: 340, collapsed: false };
    try {
      return { ...fallback, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') };
    } catch {
      return fallback;
    }
  }

  private save(): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.placement));
  }

  /** Put the window where `placement` says, kept on screen. */
  private apply(): void {
    const p = this.placement;
    p.width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, p.width, window.innerWidth - 16));
    p.x = Math.max(8, Math.min(window.innerWidth - p.width - 8, p.x));
    p.y = Math.max(8, Math.min(window.innerHeight - 48, p.y));
    this.root.style.left = `${p.x}px`;
    this.root.style.top = `${p.y}px`;
    this.root.style.width = `${p.width}px`;
    this.root.classList.toggle('ib-collapsed', p.collapsed);
  }

  private makeDraggable(handle: HTMLElement): void {
    handle.addEventListener('pointerdown', (down) => {
      if ((down.target as HTMLElement).closest('button')) return;
      const startX = down.clientX - this.placement.x;
      const startY = down.clientY - this.placement.y;
      capture(handle, down.pointerId);
      const move = (e: PointerEvent) => {
        this.placement.x = e.clientX - startX;
        this.placement.y = e.clientY - startY;
        this.apply();
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        this.save();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  private makeResizable(grip: HTMLElement): void {
    grip.addEventListener('pointerdown', (down) => {
      down.preventDefault();
      const startWidth = this.placement.width;
      capture(grip, down.pointerId);
      const move = (e: PointerEvent) => {
        // The board is square, so one number sizes the window; follow whichever way the pointer went further.
        this.placement.width = startWidth + Math.max(e.clientX - down.clientX, e.clientY - down.clientY);
        this.apply();
        this.ground.redrawAll();
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        this.save();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
    });
  }
}
