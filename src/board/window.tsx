// A floating or side-by-side board with an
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
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { Text } from '@astryxdesign/core/Text';
import { FlipButton } from '../ui/flip-button.tsx';
import { Minus, Plus, X, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, Monitor, Undo2 } from 'lucide-react';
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
  private title = '';
  private readonly boardHost = el('div', 'ib-board');
  private readonly evalFill = el('div', 'ib-eval-fill');
  private readonly strip = el('div', 'ib-strip');
  private readonly engineLine = el('div', 'ib-engine');
  private readonly bar = el('header', 'ib-bar');
  private readonly controls = el('footer', 'ib-controls');
  private readonly barRoot = createRoot(this.bar);
  private readonly controlsRoot = createRoot(this.controls);
  private readonly stripRoot = createRoot(this.strip);
  private readonly ground: Api;
  private readonly events: BoardEvents;
  private placement: Placement;
  private orientation: 'white' | 'black' = 'white';
  /** Arrows that belong to the position itself (an idea move), as opposed to the engine's suggestion. */
  private viewShapes: DrawShape[] = [];
  private engineShape: DrawShape | null = null;
  private engineShown = false;
  private docked = false;
  private standalone = false;
  private viewKind: View['kind'] = 'still';

  get sideBySide(): boolean {
    return this.docked;
  }

  setSideBySide(enabled: boolean): void {
    this.docked = enabled;
    document.body.classList.toggle('side-by-side', enabled);
    this.apply();
    this.drawControls();
    if (this.isShowingBoard) this.ground.redrawAll();
  }

  constructor(events: BoardEvents) {
    this.events = events;
    this.placement = this.restore();

    this.drawControls();

    const evalBar = el('div', 'ib-eval');
    evalBar.append(this.evalFill);
    // Keep coordinates outside the playable squares.
    const frame = el('div', 'ib-frame');
    frame.append(this.boardHost);
    const stage = el('div', 'ib-stage');
    stage.append(evalBar, frame);

    const grip = el('div', 'ib-grip');
    grip.title = 'Drag to resize';
    this.root.append(this.bar, stage, this.strip, this.engineLine, this.controls, grip);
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
          idea: { key: 'idea', color: '#c2581a', opacity: 0.9, lineWidth: 10 },
          engine: { key: 'engine', color: '#2563d9', opacity: 0.5, lineWidth: 14 },
        } as Partial<DrawBrushes> as DrawBrushes,
      },
    });

    // A handle for scripted tests on the dev server.
    if (import.meta.env.DEV) (window as unknown as { __inkboardGround: Api }).__inkboardGround = this.ground;

    this.makeDraggable(this.bar);
    this.makeResizable(grip);
    window.addEventListener('resize', () => this.apply());
    this.apply();
  }

  /** On screen and not collapsed: whether there is a board for the engine to serve. */
  get isShowingBoard(): boolean {
    return !this.root.hidden && (this.docked || !this.placement.collapsed);
  }

  show(view: View, title: string, orientation?: 'white' | 'black'): void {
    if (orientation) this.orientation = orientation;
    const wasHidden = this.root.hidden;
    this.root.hidden = false;
    const still = view.kind === 'still';
    this.viewKind = view.kind;
    this.root.classList.toggle('ib-flipped', this.orientation === 'black');
    this.standalone = !view.origin;
    this.title = title;
    this.drawControls();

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
    this.drawControls();
    this.apply();
    this.save();
    if (!this.placement.collapsed) this.ground.redrawAll();
    this.events.onVisibility();
  }

  // --- engine --------------------------------------------------------------------

  /** Show whether the engine is on, and clear what it last said. */
  setEngine(on: boolean, note = ''): void {
    this.root.classList.toggle('ib-engine-on', on);
    this.engineLine.textContent = on ? note || 'Thinking…' : '';
    this.evalFill.style.transform = 'scaleY(0.5)';
    this.engineShape = null;
    this.drawShapes();
    // The evaluation bar appearing or going changes the board's size.
    if (on !== this.engineShown) this.ground.redrawAll();
    this.engineShown = on;
    this.drawControls();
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

  private drawControls(): void {
    const collapsed = !this.docked && this.placement.collapsed;
    const events = this.events;
    this.barRoot.render(
      <Text className="ib-title" weight="bold" maxLines={1} hasTruncateTooltip>
        {this.title}
      </Text>,
    );
    this.controlsRoot.render(
      <>
        {!collapsed && this.viewKind !== 'still' && (
          <HStack gap={0} vAlign="center">
            <IconButton
              size="sm"
              variant="ghost"
              label="Start of the line (Home)"
              icon={<Icon icon={ChevronFirst} />}
              onClick={() => events.onStep('start')}
            />
            <IconButton
              size="sm"
              variant="ghost"
              label="Back one move (←)"
              icon={<Icon icon={ChevronLeft} />}
              onClick={() => events.onStep('prev')}
            />
            <IconButton
              size="sm"
              variant="ghost"
              label="Forward one move (→)"
              icon={<Icon icon={ChevronRight} />}
              onClick={() => events.onStep('next')}
            />
            <IconButton
              size="sm"
              variant="ghost"
              label="End of the line (End)"
              icon={<Icon icon={ChevronLast} />}
              onClick={() => events.onStep('end')}
            />

            {this.viewKind === 'explore' && (
              <Button
                isIconOnly={!this.docked}
                size="sm"
                variant="secondary"
                label={this.standalone ? 'Reset' : 'Book'}
                tooltip={this.standalone ? 'Back to the starting position (Esc)' : 'Back to the book line (Esc)'}
                icon={<Icon icon={Undo2} />}
                onClick={() => events.onStep('book')}
              />
            )}
          </HStack>
        )}
        <HStack gap={1} vAlign="center" wrap="wrap">
          {!collapsed && (
            <>
              <FlipButton shortcut="F" onFlip={() => this.flip()} />
              <ToggleButton
                isIconOnly={!this.docked}
                size="sm"
                label="Engine"
                tooltip="Engine evaluation on or off (E)"
                icon={<Icon icon={Monitor} />}
                isPressed={this.engineShown}
                onPressedChange={() => events.onEngineToggle()}
              />
            </>
          )}
          {!this.docked && (
            <>
              <IconButton
                size="sm"
                variant="ghost"
                label={collapsed ? 'Expand (B)' : 'Collapse (B)'}
                icon={collapsed ? <Icon icon={Plus} /> : <Icon icon={Minus} />}
                onClick={() => this.toggleCollapsed()}
              />
              <IconButton
                size="sm"
                variant="ghost"
                label="Close (Esc)"
                icon={<Icon icon={X} />}
                onClick={() => events.onClose()}
              />
            </>
          )}
        </HStack>
      </>,
    );
  }

  private drawStrip(view: View): void {
    const base = view.kind === 'explore' ? view.base : view;
    const exploring = view.kind === 'explore';
    const move = (text: string, index: number, own: boolean, current: boolean) => (
      <Button
        key={(own ? 'own' : 'book') + index}
        label={text}
        size="sm"
        variant={current ? 'primary' : 'ghost'}
        className={`ib-move${current ? ' ib-current' : ''}${own ? ' ib-own' : ''}`}
        aria-current={current ? 'step' : undefined}
        onClick={() => this.events.onStep(own ? { own: index } : { book: index })}
      />
    );
    // Commit the strip before measuring the active move for scrolling.
    flushSync(() =>
      this.stripRoot.render(
        <>
          {base.kind === 'still'
            ? (!exploring || base.origin) && <Text color="secondary">{base.caption}</Text>
            : base.text
                .slice(0, exploring ? base.index + 1 : base.line.length)
                .map((text, i) => move(text, i, false, !exploring && i === base.index))}
          {view.kind === 'explore' && ownTexts(view).map((text, i) => move(text, i, true, i === view.index))}
        </>,
      ),
    );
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
    if (this.docked) {
      this.root.style.left = this.root.style.top = this.root.style.width = '';
      this.root.classList.remove('ib-collapsed');
      return;
    }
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
      if (this.docked || (down.target as HTMLElement).closest('button')) return;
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
