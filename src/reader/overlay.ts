// The layer drawn over each PDF page: highlights, click targets, and a small
// status chip in the corner.
//
// Marks are positioned as percentages of the page, so they stay on their words
// at any zoom without recalculation. PDF.js rebuilds a page's DOM whenever it
// re-renders (zooming, scrolling a page back into view), so the layer is
// re-attached on every render; attaching is idempotent.

import { icon } from '../ui/icons.ts';

export type MarkKind = 'move' | 'plan' | 'diagram' | 'unresolved';

export interface Mark {
  kind: MarkKind;
  /** Fractions of the page: [x0, y0, x1, y1]. */
  box: [number, number, number, number];
  title?: string;
  /** Opaque reference handed back on click. */
  ref?: unknown;
}

export interface Chip {
  text: string;
  tone: 'busy' | 'ok' | 'warn' | 'error';
  title?: string;
  /** Whether clicking the chip does something (retry, open settings, analyze). */
  clickable?: boolean;
  /** Show only a check mark; the text is kept for screen readers. */
  iconOnly?: boolean;
}

export interface PageView {
  marks: Mark[];
  chip: Chip | null;
}

export class PageOverlays {
  private readonly view: (pageNumber: number) => PageView;
  private readonly onMark: (mark: Mark, pageNumber: number) => void;
  private readonly onChip: (pageNumber: number) => void;
  /** Page elements currently in the document, by page number. */
  private readonly attached = new Map<number, HTMLElement>();
  private active: ((mark: Mark, pageNumber: number) => boolean) | null = null;
  /** Set when the active mark changes; cleared once it has been scrolled into view. */
  private wantScroll = false;

  constructor(view: (pageNumber: number) => PageView, onMark: (mark: Mark, pageNumber: number) => void, onChip: (pageNumber: number) => void) {
    this.view = view;
    this.onMark = onMark;
    this.onChip = onChip;
  }

  /** Call whenever PDF.js has (re)rendered a page. */
  attach(pageDiv: HTMLElement, pageNumber: number): void {
    this.attached.set(pageNumber, pageDiv);
    this.draw(pageDiv, pageNumber);
  }

  /** Redraw one page, or every page on screen, after its analysis changed. */
  refresh(pageNumber?: number): void {
    for (const [n, div] of this.attached) {
      if (!div.isConnected) this.attached.delete(n);
      else if (pageNumber === undefined || n === pageNumber) this.draw(div, n);
    }
  }

  clear(): void {
    this.attached.clear();
    this.active = null;
  }

  /** Whether a page is currently rendered, so that its marks exist to be scrolled to. */
  isAttached(pageNumber: number): boolean {
    return this.attached.get(pageNumber)?.isConnected ?? false;
  }

  /**
   * Mark which highlight is the move now on the board (or none), and bring it
   * into view. `matches` says whether a mark is that one.
   */
  setActive(matches: ((mark: Mark, pageNumber: number) => boolean) | null, scroll = true): void {
    this.active = matches;
    this.wantScroll = scroll && matches !== null;
    this.refresh();
  }

  private scrollToActive(layer: HTMLElement): void {
    const target = layer.querySelector<HTMLElement>('.ink-active');
    if (!target || !this.wantScroll) return;
    this.wantScroll = false;
    target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }

  private draw(pageDiv: HTMLElement, pageNumber: number): void {
    let layer = pageDiv.querySelector<HTMLElement>(':scope > .ink-overlay');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'ink-overlay';
      pageDiv.append(layer);
    }
    const { marks, chip } = this.view(pageNumber);
    const children: HTMLElement[] = marks.map((mark) => this.markElement(mark, pageNumber));
    if (chip) children.push(this.chipElement(chip, pageNumber));
    layer.replaceChildren(...children);
    this.scrollToActive(layer);
  }

  private markElement(mark: Mark, pageNumber: number): HTMLElement {
    const el = document.createElement('button');
    el.className = `ink-mark ink-${mark.kind}${this.active?.(mark, pageNumber) ? ' ink-active' : ''}`;
    const [x0, y0, x1, y1] = mark.box;
    el.style.left = `${x0 * 100}%`;
    el.style.top = `${y0 * 100}%`;
    el.style.width = `${(x1 - x0) * 100}%`;
    el.style.height = `${(y1 - y0) * 100}%`;
    if (mark.title) el.title = mark.title;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onMark(mark, pageNumber);
    });
    return el;
  }

  private chipElement(chip: Chip, pageNumber: number): HTMLElement {
    const el = document.createElement(chip.clickable ? 'button' : 'div');
    el.className = `ink-chip ink-chip-${chip.tone}`;
    if (chip.tone === 'busy') {
      // A small wave while the page is being read; the words are for screen readers.
      const wave = document.createElement('span');
      wave.className = 'ink-wave';
      wave.setAttribute('aria-hidden', 'true');
      wave.append(...Array.from({ length: 3 }, () => document.createElement('i')));
      const label = document.createElement('span');
      label.className = 'visually-hidden';
      label.textContent = chip.text;
      el.append(wave, label);
      el.title = chip.title ?? chip.text.replace(/…$/, '');
    } else if (chip.iconOnly) {
      const label = document.createElement('span');
      label.className = 'visually-hidden';
      label.textContent = chip.text;
      el.append(icon('check', 14), label);
    } else {
      el.textContent = chip.text;
    }
    if (chip.title) el.title = chip.title;
    if (chip.clickable) el.addEventListener('click', () => this.onChip(pageNumber));
    return el;
  }
}
