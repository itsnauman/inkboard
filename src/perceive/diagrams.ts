// Find chess diagrams on a rendered page from pixels alone. Vision models are
// good at reading a diagram once it is cropped, and unreliable at saying where
// it is, so locating them is done here.
//
// A diagram's frame (or, without a frame, its lattice of dark squares touching
// at the corners) is one connected blob of ink whose bounding box is a large
// square. Connectivity survives the skew and unevenness of scans, where
// looking for straight lines does not. Each candidate must then show the
// light/dark alternation of a chessboard, which rules out other square figures.

export interface GrayImage {
  width: number;
  height: number;
  /** One byte per pixel, row by row, 0 = black. */
  data: Uint8Array;
}

/** A box as fractions of the page: [x0, y0, x1, y1]. */
export type FracBox = [number, number, number, number];

interface PixelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Below this a pixel counts as ink. High, because a thin frame line scaled down is only grey. */
const DARK = 200;

/** Bounding boxes of connected ink blobs that are large and roughly square. */
function squareBlobs(thin: Uint8Array, w: number, h: number): PixelBox[] {
  // A frame line one pixel wide often comes out of a renderer with small breaks in
  // it. Thicken all ink by a pixel so those breaks close and the frame stays one blob.
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!thin[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx >= 0 && nx < w) ink[ny * w + nx] = 1;
        }
      }
    }
  }
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const minSide = 0.15 * w;
  const out: PixelBox[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!ink[start] || seen[start]) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    while (top > 0) {
      const i = stack[--top]!;
      const x = i % w;
      const y = (i - x) / w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const j = ny * w + nx;
          if (ink[j] && !seen[j]) {
            seen[j] = 1;
            stack[top++] = j;
          }
        }
      }
    }
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (bw < minSide || bh < minSide * 0.85) continue;
    // Undo the one-pixel thickening when reporting the box.
    const box = { x0: x0 + 1, y0: y0 + 1, x1: x1 - 1, y1: y1 - 1 };
    // A descender in the line above a board can touch its frame and
    // extend the component into the text. Recover a solid square frame.
    const skew = Math.abs(bw - bh) / Math.max(bw, bh);
    const frame = skew > 0.03 && skew < 0.4 ? solidFrame(thin, w, box) : null;
    if (frame) out.push(frame);
    else if (bw <= 0.9 * w && skew <= 0.12) out.push(box);
  }
  return out;
}

function solidFrame(ink: Uint8Array, width: number, box: PixelBox): PixelBox | null {
  const { x0, y0, x1, y1 } = box;
  const side = Math.min(x1 - x0, y1 - y0);
  const rows = new Uint32Array(y1 - y0 + 1);
  const cols = new Uint32Array(x1 - x0 + 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const bit = ink[y * width + x];
      rows[y - y0] += bit;
      cols[x - x0] += bit;
    }
  }
  const solid = (count: number) => count >= side * 0.8;
  const left = cols.findIndex(solid), right = cols.findLastIndex(solid);
  const top = rows.findIndex(solid), bottom = rows.findLastIndex(solid);
  if (Math.min(right - left, bottom - top) < side * 0.8 || Math.abs(right - left - (bottom - top)) > side * 0.02) return null;
  return { x0: left + x0, y0: top + y0, x1: right + x0, y1: bottom + y0 };
}

const quartile = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 4)]!;

/**
 * Does the box hold an 8x8 board? Measure ink in the middle of each of the 64
 * cells. Empty light squares have almost none and empty dark squares (shaded or
 * hatched) have plenty. The lower quartile of each colour is an empty square as
 * long as a quarter of that colour's squares are empty, which holds for any
 * position that can arise in a game.
 */
function looksLikeBoard(ink: Uint8Array, w: number, box: PixelBox): boolean {
  const cw = (box.x1 - box.x0 + 1) / 8;
  const ch = (box.y1 - box.y0 + 1) / 8;
  const light: number[] = [];
  const darkCells: number[] = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const xa = Math.round(box.x0 + (c + 0.2) * cw);
      const xb = Math.round(box.x0 + (c + 0.8) * cw);
      const ya = Math.round(box.y0 + (r + 0.2) * ch);
      const yb = Math.round(box.y0 + (r + 0.8) * ch);
      let n = 0;
      let total = 0;
      for (let y = ya; y < yb; y++) {
        for (let x = xa; x < xb; x++) {
          total++;
          n += ink[y * w + x]!;
        }
      }
      // The top-left square of a diagram is light whichever side is at the bottom.
      ((r + c) % 2 ? darkCells : light).push(total ? n / total : 0);
    }
  }
  return quartile(darkCells) - quartile(light) > 0.08;
}

export function findDiagrams(img: GrayImage): FracBox[] {
  const { width: w, height: h, data } = img;
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) ink[i] = data[i]! < DARK ? 1 : 0;

  const boards = squareBlobs(ink, w, h).filter((b) => looksLikeBoard(ink, w, b));

  // A double frame yields nested candidates; keep the innermost of each group.
  boards.sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0));
  const kept: PixelBox[] = [];
  for (const b of boards) {
    const nested = kept.some((k) => {
      const ix = Math.min(k.x1, b.x1) - Math.max(k.x0, b.x0);
      const iy = Math.min(k.y1, b.y1) - Math.max(k.y0, b.y0);
      return ix > 0 && iy > 0 && ix * iy > 0.5 * (k.x1 - k.x0) * (k.y1 - k.y0);
    });
    if (!nested) kept.push(b);
  }
  kept.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  return kept.map((b) => [b.x0 / w, b.y0 / h, (b.x1 + 1) / w, (b.y1 + 1) / h]);
}

/**
 * The detected box includes the frame, which can be several pixels thick. Step
 * in from each side past every line that is ink nearly all the way across, so
 * that the 8x8 grid is laid over the squares themselves. With `even`, also
 * past lines of one even shade all the way across: the grey or bevelled frames
 * of flat-filled boards. A line through the squares is neither: it crosses light
 * and dark squares in turn. (Scans are too uneven for the second test.)
 */
function insideFrame(box: FracBox, img: GrayImage, isInk: (x: number, y: number) => boolean, even: boolean): PixelBox {
  const { width: w, height: h, data } = img;
  const x0 = Math.round(box[0] * w);
  const y0 = Math.round(box[1] * h);
  const x1 = Math.round(box[2] * w);
  const y1 = Math.round(box[3] * h);
  const reach = Math.round(0.06 * (x1 - x0));
  const value = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? data[y * w + x]! : 255);
  const isFrame = (fixed: number, from: number, to: number, horizontal: boolean): boolean => {
    let n = 0;
    let lo = 255;
    let hi = 0;
    for (let v = from; v < to; v++) {
      const x = horizontal ? v : fixed;
      const y = horizontal ? fixed : v;
      if (isInk(x, y)) n++;
      const g = value(x, y);
      if (g < lo) lo = g;
      if (g > hi) hi = g;
    }
    return n / Math.max(1, to - from) > 0.7 || (even && hi - lo < 24);
  };
  const mx = Math.round(0.1 * (x1 - x0));
  const my = Math.round(0.1 * (y1 - y0));
  // For one side: the deepest frame line within reach, as an offset from that side.
  const depth = (isLine: (offset: number) => boolean): number => {
    let deepest = 0;
    for (let o = 0; o <= reach; o++) if (isLine(o)) deepest = o + 1;
    return deepest;
  };
  return {
    x0: x0 + depth((o) => isFrame(x0 + o, y0 + my, y1 - my, false)),
    x1: x1 - depth((o) => isFrame(x1 - 1 - o, y0 + my, y1 - my, false)),
    y0: y0 + depth((o) => isFrame(y0 + o, x0 + mx, x1 - mx, true)),
    y1: y1 - depth((o) => isFrame(y1 - 1 - o, x0 + mx, x1 - mx, true)),
  };
}

/**
 * Which squares of a diagram hold a piece, judged from pixels: eight strings,
 * top row first, of '.' (empty), 'X' (a piece) and 'W' (a piece that is
 * certainly white). Null when the diagram's shading cannot be measured this way.
 *
 * Light squares are easy: any real amount of ink is a piece. On dark squares a
 * black piece adds ink well beyond the shading, and a white piece shows as a
 * patch of clear paper larger than any gap in the shading. A good-sized patch
 * proves the piece white, which matters because a white piece on a shaded
 * square is exactly what vision models misread as black. `img` should be
 * rendered large enough for a square to be about 50 pixels wide.
 */
export function occupancy(img: GrayImage, outer: FracBox): string[] | null {
  const { width: w, height: h, data } = img;
  const isInk = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x]! < 128;
  const inner = insideFrame(outer, img, isInk, false);
  if ((inner.x1 - inner.x0) / 8 < 24) return null;
  return shadedOccupancy(img, inner, isInk) ?? flatOccupancy(img, insideFrame(outer, img, isInk, true));
}

/** Boards whose dark squares are shaded with ink: hatching, stipple, or a mid-grey screen. */
function shadedOccupancy(img: GrayImage, inner: PixelBox, isInk: (x: number, y: number) => boolean): string[] | null {
  const bx = inner.x0;
  const by = inner.y0;
  const cw = (inner.x1 - inner.x0) / 8;
  const ch = (inner.y1 - inner.y0) / 8;
  const half = Math.max(1, Math.round(cw / 22)); // window of about a tenth of a square

  const ink: number[] = [];
  const clear: number[] = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      let inkCount = 0, inkTotal = 0, clearCount = 0, clearTotal = 0;
      for (let y = Math.round(by + (r + 0.15) * ch); y < by + (r + 0.85) * ch; y++) {
        for (let x = Math.round(bx + (c + 0.15) * cw); x < bx + (c + 0.85) * cw; x++) {
          inkTotal++;
          if (isInk(x, y)) inkCount++;
          clearTotal++;
          let allClear = true;
          for (let dy = -half; dy <= half && allClear; dy++) {
            for (let dx = -half; dx <= half; dx++) {
              if (isInk(x + dx, y + dy)) {
                allClear = false;
                break;
              }
            }
          }
          if (allClear) clearCount++;
        }
      }
      ink.push(inkCount / inkTotal);
      clear.push(clearCount / clearTotal);
    }
  }

  const isDark = (i: number) => (Math.floor(i / 8) + (i % 8)) % 2 === 1;
  const darkIdx = [...Array(64).keys()].filter(isDark);
  const shade = quartile(darkIdx.map((i) => ink[i]!));
  // The method needs dark squares whose shading registers as ink without being solid
  // (a black piece would vanish into it) and leaves no clear patches when empty.
  if (shade < 0.1 || shade > 0.75 || quartile(darkIdx.map((i) => clear[i]!)) > 0.002) return null;

  const rows: string[] = [];
  for (let r = 0; r < 8; r++) {
    let row = '';
    for (let c = 0; c < 8; c++) {
      const i = r * 8 + c;
      if (!isDark(i)) {
        row += ink[i]! > 0.08 ? 'X' : '.';
      } else if (clear[i]! > 0.02) {
        // A good-sized patch of clear paper on a shaded square: the inside of a white piece.
        row += 'W';
      } else {
        // No such patch does not make it black: a white bishop on a shaded square
        // can be as dense with ink as a black piece. So only white is ever asserted.
        row += ink[i]! > shade + 0.12 || clear[i]! > 0.005 ? 'X' : '.';
      }
    }
    rows.push(row);
  }
  return rows;
}

/** How far a pixel must be from its square's fill to belong to a piece. */
const FILL_DELTA = 40;

/**
 * Boards drawn with flat fills, as born-digital books and screenshots of chess
 * software are: every square is one even grey, and a piece is whatever differs
 * from it. Each square's fill is taken from its corners, which pieces leave
 * clear. A white piece on a dark square is mostly lighter than the fill, while
 * a black one is mostly darker, with at most thin light details.
 */
function flatOccupancy(img: GrayImage, inner: PixelBox): string[] | null {
  const { width: w, data } = img;
  const cw = (inner.x1 - inner.x0) / 8;
  const ch = (inner.y1 - inner.y0) / 8;
  const at = (x: number, y: number) => data[Math.round(y) * w + Math.round(x)]!;
  const r2 = Math.max(1, Math.round(cw / 25));

  const fill: number[] = [];
  const lighter: number[] = [];
  const darker: number[] = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const corners: number[] = [];
      for (const [fx, fy] of [[0.08, 0.08], [0.92, 0.08], [0.08, 0.92], [0.92, 0.92]] as const) {
        for (let dy = -r2; dy <= r2; dy++) {
          for (let dx = -r2; dx <= r2; dx++) corners.push(at(inner.x0 + (c + fx) * cw + dx, inner.y0 + (r + fy) * ch + dy));
        }
      }
      corners.sort((a, b) => a - b);
      const bg = corners[corners.length >> 1]!;
      let light = 0, dark = 0, n = 0;
      for (let y = Math.round(inner.y0 + (r + 0.15) * ch); y < inner.y0 + (r + 0.85) * ch; y++) {
        for (let x = Math.round(inner.x0 + (c + 0.15) * cw); x < inner.x0 + (c + 0.85) * cw; x++) {
          n++;
          const v = data[y * w + x]!;
          if (v > bg + FILL_DELTA) light++;
          else if (v < bg - FILL_DELTA) dark++;
        }
      }
      fill.push(bg);
      lighter.push(light / n);
      darker.push(dark / n);
    }
  }

  const isDark = (i: number) => (Math.floor(i / 8) + (i % 8)) % 2 === 1;
  const all = [...Array(64).keys()];
  const darkIdx = all.filter(isDark);
  const lightIdx = all.filter((i) => !isDark(i));
  const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]!;
  const spread = (v: number[]) => {
    const s = [...v].sort((a, b) => a - b);
    return s[Math.floor(s.length * 0.75)]! - s[Math.floor(s.length * 0.25)]!;
  };
  const changed = (i: number) => lighter[i]! + darker[i]!;
  // Two even fills, clearly apart, and the emptier squares of each colour untouched.
  const lightFills = lightIdx.map((i) => fill[i]!);
  const darkFills = darkIdx.map((i) => fill[i]!);
  if (median(lightFills) - median(darkFills) < 25 || spread(lightFills) > 12 || spread(darkFills) > 12) return null;
  if (quartile(lightIdx.map(changed)) > 0.01 || quartile(darkIdx.map(changed)) > 0.01) return null;

  const rows: string[] = [];
  for (let r = 0; r < 8; r++) {
    let row = '';
    for (let c = 0; c < 8; c++) {
      const i = r * 8 + c;
      if (changed(i) <= 0.04) row += '.';
      else row += isDark(i) && lighter[i]! > 0.2 && lighter[i]! > darker[i]! ? 'W' : 'X';
    }
    rows.push(row);
  }
  return rows;
}
