// The one icon set used across the reader and the board: Lucide's outline icons,
// drawn at a single stroke weight so every control reads as part of one family.

import {
  ArrowDownUp,
  BookOpen,
  Check,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Cpu,
  createElement,
  Ellipsis,
  FileUp,
  FolderOpen,
  Hourglass,
  KeyRound,
  Minus,
  MoveHorizontal,
  Settings,
  TriangleAlert,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
  type IconNode,
} from 'lucide';

const ICONS = {
  hourglass: Hourglass,
  more: Ellipsis,
  settings: Settings,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-first': ChevronFirst,
  'chevron-last': ChevronLast,
  'zoom-in': ZoomIn,
  'zoom-out': ZoomOut,
  'fit-width': MoveHorizontal,
  flip: ArrowDownUp,
  collapse: Minus,
  close: X,
  back: Undo2,
  engine: Cpu,
  check: Check,
  upload: FileUp,
  'folder-open': FolderOpen,
  alert: TriangleAlert,
  key: KeyRound,
  book: BookOpen,
} satisfies Record<string, IconNode>;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName, size = 20): SVGElement {
  return createElement(ICONS[name], {
    width: size,
    height: size,
    'stroke-width': 1.75,
    class: 'ic',
    'aria-hidden': 'true',
  });
}

/** Put the icon named by each element's `data-icon` attribute in front of its contents. */
export function fillIcons(root: ParentNode = document): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    el.prepend(icon(el.dataset.icon as IconName, Number(el.dataset.iconSize) || 20));
  }
}
