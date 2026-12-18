// Nearest-centroid classifier for printed chess pieces. Average down the
// hatching before comparing. Use a single print style across the entire board.
import { positionProblems } from './read-diagram.ts';
import type { DiagramReading } from './prompt.ts';
import type { FracBox, GrayImage } from './diagrams.ts';
import { PIECES, templates } from './piece-templates.ts';

const SIZE = 12;
const FRAMES = [0.019, 0.016, 0.003];

/** Mean intensities in a 12x12 grid. Round the edges, not the width, so
 * small fractional offsets don't accumulate across a rank. */
function samples(img: GrayImage, box: FracBox, frame: number) {
  const { data, width, height } = img;
  const edges = (start: number, end: number, extent: number) =>
    Array.from({ length: SIZE * 8 + 1 }, (_, i) =>
      Math.round(extent * (start + (end - start) * (frame + (1 - 2 * frame) * i / (8 * SIZE)))));
  const xs = edges(box[0], box[2], width);
  const ys = edges(box[1], box[3], height);
  const cells = Array.from({ length: 64 }, () => new Uint8Array(SIZE * SIZE));
  for (let r = 0; r < SIZE * 8; r++) {
    for (let c = 0; c < SIZE * 8; c++) {
      let sum = 0;
      for (let y = ys[r]; y < ys[r + 1]; y++) {
        for (let x = xs[c]; x < xs[c + 1]; x++) sum += data[y * width + x];
      }
      cells[Math.floor(r / SIZE) * 8 + Math.floor(c / SIZE)][(r % SIZE) * SIZE + c % SIZE] =
        Math.round(sum / ((xs[c + 1] - xs[c]) * (ys[r + 1] - ys[r])));
    }
  }
  return cells;
}

function classify(cell: Uint8Array, bank: Uint8Array[]) {
  let best = Infinity, next = Infinity, piece = '', runnerUp = '';
  for (let k = 0; k < bank.length; k++) {
    let error = Infinity;
    const template = bank[k];
    // Allow one sample of skew in either direction on a scan.
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const offset = dy * SIZE + dx;
        let sum = 0;
        for (let y = 1; y < SIZE - 1; y++) {
          for (let x = 1; x < SIZE - 1; x++) {
            const i = y * SIZE + x;
            const diff = template[i] - cell[i + offset];
            sum += diff * diff;
          }
          if (sum >= error) break;
        }
        if (sum < error) error = sum;
      }
    }
    if (error < best) {
      runnerUp = piece;
      next = best;
      best = error;
      piece = PIECES[k];
    } else if (error < next) {
      runnerUp = PIECES[k];
      next = error;
    }
  }
  return { piece, runnerUp, error: Math.sqrt(best) / (SIZE - 2), ratio: best / next };
}

export function matchPieces(img: GrayImage, box: FracBox) {
  const candidates = FRAMES.map((frame, style) => {
    const cells = samples(img, box, frame).map((cell, i) => classify(cell, templates[style * 2 + (Math.floor(i / 8) + i) % 2]));
    const mean = cells.reduce((n, cell) => n + cell.error, 0) / 64;
    return { style, cells, mean };
  });
  const best = candidates.sort((a, b) => a.mean - b.mean)[0];
  if (best.style !== 0) {
    best.cells.forEach((cell, i) => {
      if (cell.piece.toLowerCase() !== 'q') return;
      const ink = queenInk(img, box, FRAMES[best.style], i);
      cell.piece = ink < 30 ? 'q' : 'Q';
      if (cell.runnerUp.toLowerCase() === 'q' && (ink < 22 || ink > 38)) cell.ratio = 0;
    });
  }
  const rows = best.cells.map((cell) => cell.piece).join('').match(/.{8}/g)!;
  return { ...best, rows };
}

// Black queens in hatched print have a solid band below the crown. An
// outline has gaps even there. Test the darkest patch at full resolution:
// after averaging down, the two queens can be almost indistinguishable.
function queenInk(img: GrayImage, box: FracBox, frame: number, index: number): number {
  const w = (box[2] - box[0]) * img.width;
  const h = (box[3] - box[1]) * img.height;
  const cw = w * (1 - 2 * frame) / 8, ch = h * (1 - 2 * frame) / 8;
  const left = box[0] * img.width + frame * w + index % 8 * cw;
  const top = box[1] * img.height + frame * h + Math.floor(index / 8) * ch;
  let darkest = 255;
  const dx = Math.round(0.35 * cw), dy = Math.round(0.175 * ch);
  for (let y = Math.round(top + ch * 0.25); y <= top + ch * 0.48; y++) {
    for (let x = Math.round(left + cw * 0.275); x <= left + cw * 0.38; x++) {
      let sum = 0;
      for (let r = 0; r < dy; r++) {
        for (let c = 0; c < dx; c++) sum += img.data[(y + r) * img.width + x + c];
      }
      darkest = Math.min(darkest, sum / (dx * dy));
    }
  }
  return darkest;
}

/** A page can curve into the binding. Follow both horizontal frame lines
 * across the files. The lines must be distinct, parallel and smooth. */
function straighten(img: GrayImage, box: FracBox): GrayImage | null {
  const [x0, y0, x1, y1] = box.map((v, i) => Math.round(v * (i % 2 ? img.height : img.width)));
  const width = x1 - x0, height = y1 - y0;
  const reach = Math.ceil(height * 0.05);
  const edge = (bottom: boolean) => {
    const points: number[] = [];
    for (let file = 0; file < 8; file++) {
      const offsets: number[] = [];
      for (let x = Math.round(width * (file + 0.1) / 8); x < width * (file + 0.9) / 8; x++) {
        let step = 0;
        while (step < reach && img.data[(bottom ? y1 - 1 - step : y0 + step) * img.width + x0 + x] > 200) step++;
        offsets.push(step);
      }
      offsets.sort((a, b) => a - b);
      const median = offsets[Math.floor(offsets.length / 2)];
      const spread = offsets[Math.floor(offsets.length * 0.8)] - offsets[Math.floor(offsets.length * 0.2)];
      if (median >= reach || spread > height * 0.01 || (file && Math.abs(median - points[file - 1]) > height * 0.015)) return null;
      points.push(median);
    }
    return points;
  };
  const top = edge(false), bottom = edge(true);
  if (!top || !bottom || Math.max(...top) - Math.min(...top) < height * 0.01) return null;
  const inset = top.map((value, i) => value + bottom[i]);
  if (Math.max(...inset) - Math.min(...inset) > height * 0.008) return null;
  const data = new Uint8Array(width * height);
  for (let x = 0; x < width; x++) {
    const file = Math.max(0, Math.min(7, (x + 0.5) * 8 / width - 0.5));
    const left = Math.floor(file), right = Math.ceil(file);
    const offset = (points: number[]) => points[left] + (file - left) * (points[right] - points[left]);
    const start = y0 + offset(top);
    const scale = (y1 - offset(bottom) - start) / height;
    for (let y = 0; y < height; y++) {
      const row = Math.floor(start + (y + 0.5) * scale);
      data[y * width + x] = img.data[row * img.width + x0 + x];
    }
  }
  return { width, height, data };
}

function recognize(img: GrayImage, box: FracBox): DiagramReading | null {
  const { cells, mean, rows, style } = matchPieces(img, box);
  const flat = style === 0;
  if (mean > (flat ? 15 : 28) || cells.some((c) => c.error > (flat ? 45 : 64) || c.ratio > (flat ? 0.8 : 0.88))) return null;
  const home = cells.reduce((score, { piece }, i) => score + (Math.floor(i / 8) - 3.5) * (piece === 'P' ? 1 : piece === 'p' ? -1 : 0), 0);
  if (home <= 0) return null;
  const reading: DiagramReading = { rows, bottom: 'white', to_move: null };
  return positionProblems(reading).length ? null : reading;
}

/** Abstain on unfamiliar artwork, ambiguous cells and implausible positions.
 * A reversed or unidentifiable orientation needs a look at the margins. */
export function localDiagram(img: GrayImage, box: FracBox): DiagramReading | null {
  if ((box[2] - box[0]) * img.width < 240 || (box[3] - box[1]) * img.height < 240) return null;
  const reading = recognize(img, box);
  if (reading) return reading;
  const flat = straighten(img, box);
  return flat && recognize(flat, [0, 0, 1, 1]);
}
