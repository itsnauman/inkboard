// The layer drawn over each PDF page: highlights, click targets, and a small
// status chip in the corner.
//
// Marks are positioned as percentages of the page, so they stay on their words
// at any zoom without recalculation. PDF.js rebuilds a page's DOM whenever it
// re-renders (zooming, scrolling a page back into view), so the layer is
// re-attached on every render; attaching is idempotent.

import { createRoot, type Root } from 'react-dom/client';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { Check, Hourglass } from 'lucide-react';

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
  tone: 'busy' | 'ok' | 'error';
  title?: string;
  /** Whether clicking the chip does something (retry, open settings, analyze). */
  clickable?: boolean;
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
  private readonly chips = new Map<number, { host: HTMLElement; root: Root }>();
  private active: ((mark: Mark, pageNumber: number) => boolean) | null = null;
  /** Set when the active mark changes; cleared once it has been scrolled into view. */
  private wantScroll = false;

  constructor(
    view: (pageNumber: number) => PageView,
    onMark: (mark: Mark, pageNumber: number) => void,
    onChip: (pageNumber: number) => void,
  ) {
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
      if (!div.isConnected) {
        this.attached.delete(n);
        this.removeChip(n);
      } else if (pageNumber === undefined || n === pageNumber) this.draw(div, n);
    }
  }

  clear(): void {
    this.attached.clear();
    for (const n of this.chips.keys()) this.removeChip(n);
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
    target.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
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
    else this.removeChip(pageNumber);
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
    el.setAttribute('aria-label', mark.title ?? mark.kind);
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onMark(mark, pageNumber);
    });
    return el;
  }

  private removeChip(page: number): void {
    this.chips.get(page)?.root.unmount();
    this.chips.delete(page);
  }

  private chipElement(chip: Chip, pageNumber: number): HTMLElement {
    let entry = this.chips.get(pageNumber);
    if (!entry) {
      const host = document.createElement('aside');
      host.className = 'ink-chip';
      entry = { host, root: createRoot(host) };
      this.chips.set(pageNumber, entry);
    }
    entry.host.title = chip.title ?? chip.text;
    entry.root.render(
      chip.clickable ? (
        <Button size="sm" variant="secondary" label={chip.text} onClick={() => this.onChip(pageNumber)} />
      ) : (
        <>
          <Icon
            icon={chip.tone === 'busy' ? Hourglass : Check}
            size="sm"
            color={chip.tone === 'busy' ? 'secondary' : 'blue'}
          />
          <VisuallyHidden>{chip.text}</VisuallyHidden>
        </>
      ),
    );
    return entry.host;
  }
}
