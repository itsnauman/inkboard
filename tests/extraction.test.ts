import { afterEach, describe, expect, it, vi } from 'vitest';
import { assemble } from '../src/assemble/assemble.ts';
import { expandPlacement, START_PLACEMENT } from '../src/assemble/board.ts';
import { alignMoves } from '../src/perceive/annotations.ts';
import { findDiagrams } from '../src/perceive/diagrams.ts';
import { DEFAULT_MODEL, readPage } from '../src/perceive/openrouter.ts';
import { localDiagram } from '../src/perceive/pieces.ts';
import { PIECES, templates } from '../src/perceive/piece-templates.ts';
import {
  anchorDiagrams, localPreview, needsModel, pageMayHaveChess, preparePage, readPreparedPage,
  type PageSource, type PreparedPage,
} from '../src/perceive/pipeline.ts';
import { readScore, splitScoreTokens } from '../src/perceive/score.ts';
import type { PerceivedItem, Token } from '../src/perceive/types.ts';

// * is bold, / is italic. Keep the same word ids and boxes as the overlay.
function tokens(text: string): Token[] {
  return text.split(' ').map((word, id) => ({
    id, text: word.replace(/^[*/]/, ''), bold: word.startsWith('*'), italic: word.startsWith('/'),
    box: [id / 50, 0, (id + 1) / 50, 0.02],
  }));
}

function replay(text: string) {
  const words = splitScoreTokens(tokens(text));
  const score = readScore(words)!;
  const tree = assemble([{ ...score, page: 1, diagrams: [] }]);
  const line = (word: string, nth = 0) => {
    const link = tree.links.filter((l) => score.items[l.index].t.some((id) => words[id].text === word))[nth];
    const result: string[] = [];
    for (let node = tree.nodes[link.node!]; node?.san; node = tree.nodes[node.parent!]) result.unshift(node.san);
    return result.join(' ');
  };
  return { tree, score, line };
}

describe('digital chess annotations', () => {
  it('only corrects a missing ellipsis when the next number and legal replies agree', () => {
    const { line, tree } = replay('*1.e4 *e5 1.d4 1.Nf6 2.c4 e6 *2.Nf3');
    expect(line('e6')).toBe('d4 Nf6 c4 e6');
    expect(line('2.Nf3')).toBe('e4 e5 Nf3');
    expect(tree.links.filter((l) => l.status === 'repaired')).toHaveLength(1);
    const short = replay('*1.e4 *e5 1.d4 1.Nf6 2.c4 *2.Nf3');
    expect(short.tree.links.some((l) => l.reason?.includes('number corrected'))).toBe(false);
  });

  it('corrects a reply numbered one move ahead after a note listing threats', () => {
    const start = '*1.e4 *e6 *2.Nf3 Instead 2.d4 (threatening “e5” followed by “Nf3”) 3…d5 3.exd5';
    const { line, tree } = replay(start + ' exd5 4.Nf3 (after “Ne5”) *2...d5');
    expect(line('3…d5')).toBe('e4 e6 d4 d5');
    expect(line('exd5')).toBe('e4 e6 d4 d5 exd5 exd5');
    expect(line('4.Nf3')).toBe('e4 e6 d4 d5 exd5 exd5 Nf3');
    expect(tree.links.at(-2)?.plan?.arrows).toEqual([['f3', 'e5']]);
    expect(line('2...d5')).toBe('e4 e6 Nf3 d5');
    expect(tree.links.filter((l) => l.status === 'repaired')).toHaveLength(1);
    expect(replay(start + ' cxd4').tree.links.some((l) => l.reason?.includes('number corrected'))).toBe(false);
  });

  it('keeps all the alternatives in a list, followed by an unnumbered reply to the game', () => {
    const { line } = replay('*1.d4 *d5 *2.c4 *e6 *3.Nc3 *3…Nf6 Or 3...c5, 3...Be7, and 3...Bb4. *4.cxd5 *exd5');
    for (const move of ['c5', 'Be7', 'Bb4']) {
      expect(line('3...' + move + (move === 'Bb4' ? '.' : ','))).toBe('d4 d5 c4 e6 Nc3 ' + move);
    }
    expect(line('exd5')).toBe('d4 d5 c4 e6 Nc3 Nf6 cxd5 exd5');
  });

  it('restores the enclosing variation even when the reply is legal on both branches', () => {
    for (const aside of ['(2.Nc3 Nf6)', '/2.Nc3 /Nf6']) {
      const { line } = replay('*1.e4 *e5 Instead 1...c5 2.Nf3 ' + aside + ' 2...d6 3.d4 *2.Bc4');
      expect(line('2...d6')).toBe('e4 c5 Nf3 d6');
      expect(line('3.d4')).toBe('e4 c5 Nf3 d6 d4');
      expect(line('2.Bc4')).toBe('e4 e5 Bc4');
    }
  });

  it('returns to an earlier unbracketed branch when only that continuation fits', () => {
    const { line } = replay('*1.e4 *e5 Or 1...c5 2.Nf3 d6 3.d4 3.Bc4 Nc6 4.a3 2...Nc6 3.Bb5 d6 4.O-O 3...cxd4 4.Nxd4');
    expect(line('4.Nxd4')).toBe('e4 c5 Nf3 d6 d4 cxd4 Nxd4');
  });

  it('distinguishes a quoted opening, a preview, square names, plans and actual play', () => {
    const { line, score } = replay('Either 1.d4-d5 or 1.e4-e5. Consider 3.Nc3. *1.d4 *Nf6 *2.c4 *e6 *3.Nc3 *Bb4 on e4 with the idea of Bd3');
    expect(line('d5')).toBe('d4 d5');
    expect(line('3.Nc3.')).toBe('d4 Nf6 c4 e6 Nc3');
    expect(score.items.filter((i) => i.k === 'plan').map((i) => i.m)).toEqual(['Bd3']);
  });

  it('separates fused tokens and boxes, retaining the number with its move', () => {
    const words = splitScoreTokens(tokens('Rxd824.Qxd8Kh7 notes)14.cxd5'));
    expect(words.map((t) => t.text)).toEqual(['Rxd8', '24.Qxd8', 'Kh7', 'notes)', '14.cxd5']);
    words.forEach((word, i) => {
      expect(word.id).toBe(i);
      if (i) expect(word.box[0]).toBeCloseTo(words[i - 1].box[2]);
    });
  });

  it('reads figurines, ellipses, promotions, omitted capture signs and line-wrapped castles', () => {
    const read = readScore(tokens('*12.♘f3 12…ed4 13.b8=Q+ 13... 0– 0–0'));
    expect(read?.items.map((m) => [m.m, m.t])).toEqual([['Nf3', [0]], ['exd4', [1]], ['b8=Q', [2]], ['O-O-O', [3, 4, 5]]]);
  });

  it('sends unreliable layers back to vision and ignores false OCR matches in ordinary words', () => {
    expect(readScore(tokens('1.e4 e5 2.Nf3 Nc6'))).toBeNull();
    expect(readScore(tokens('*1.e4 *e5 *3.Nf3'))).toBeNull();
    expect(readScore(tokens('*1.e4 *e5 *2.�f3'))).toBeNull();
    expect(pageMayHaveChess(tokens('always all alternatives clear flank'), 0)).toBe(false);
    for (const move of ['Nbd7', 'Rfe1', 'exd4', '0–0', 'P — K 4']) expect(pageMayHaveChess(tokens(move), 0)).toBe(true);
  });
});

describe('local diagram recognition', () => {
  it('separates a frame from touching text above it', () => {
    const width = 500, data = new Uint8Array(width * width).fill(255);
    for (let y = 0; y < 240; y++) for (let x = 0; x < 240; x++) {
      if (Math.min(x, y, 239 - x, 239 - y) < 4 || (Math.floor(x / 30) + Math.floor(y / 30)) % 2) {
        data[(100 + y) * width + 100 + x] = 0;
      }
    }
    for (let y = 70; y <= 100; y++) data.fill(0, y * width + 25, y * width + 160);
    const boxes = findDiagrams({ width, height: width, data });
    expect(boxes).toHaveLength(1);
    boxes[0].forEach((v, i) => expect(v).toBeCloseTo(i < 2 ? 0.2 : 0.68, 2));
  });

  function raster(squares: string) {
    const width = 500, data = new Uint8Array(width * width);
    for (let y = 0; y < 480; y++) for (let x = 0; x < 480; x++) {
      const row = Math.floor(y / 60), col = Math.floor(x / 60);
      const piece = PIECES.indexOf(squares[row * 8 + col]);
      const samples = templates[(row + col) % 2][piece];
      data[(y + 10) * width + x + 10] = samples[Math.floor(y % 60 / 5) * 12 + Math.floor(x % 60 / 5)];
    }
    return { width, height: width, data };
  }

  it('keeps colours and rows and declines ambiguous orientation or damaged art', () => {
    const squares = expandPlacement(START_PLACEMENT)!;
    const img = raster(squares);
    expect(localDiagram(img, [0, 0, 1, 1])?.rows.join('')).toBe(squares);
    expect(localDiagram(raster([...squares].reverse().join('')), [0, 0, 1, 1])).toBeNull();
    img.data.fill(255, 0, 120 * img.width);
    expect(localDiagram(img, [0, 0, 1, 1])).toBeNull();
  });

  it('tracks a curved scan when both frame edges bend together', () => {
    const squares = expandPlacement(START_PLACEMENT)!;
    const source = raster(squares);
    const width = source.width, height = width + 18;
    const data = new Uint8Array(width * height).fill(255);
    for (let x = 0; x < width; x++) {
      const shift = Math.round(18 * Math.max(0, 1 - x / (width * 0.6)));
      for (let y = 0; y < source.height; y++) data[(y + shift) * width + x] = source.data[y * width + x];
    }
    expect(localDiagram({ data, width, height }, [0, 0, 1, 1])?.rows.join('')).toBe(squares);
  });
});

const src: PageSource = {
  aspect: async () => 0.7,
  textTokens: async () => tokens('*1.e4 *e5 *2.Nf3 *Nc6 *3.Bb5'),
  gray: async () => ({ width: 160, height: 200, data: new Uint8Array(32000).fill(255) }),
  ocr: async () => { throw Error('unexpected OCR'); },
  jpeg: async () => { throw Error('unexpected page upload'); },
  crop: async () => { throw Error('unexpected crop'); },
};
const diagram = { id: 'D1', token: 3, box: [0, 0, 1, 1] as Token['box'], occupied: null };
const move = (m: string, ...t: number[]): PerceivedItem => ({ k: 'var', n: null, s: null, m, t, d: 0 });
const wire = (items: PerceivedItem[]) => new Response(JSON.stringify({
  choices: [{ message: { content: JSON.stringify({ page_kind: 'chess', items }) } }], usage: { cost: 0.001 },
}));

describe('local and remote page reading', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads a digital score for free and exposes it even when a diagram needs a key', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const page = await preparePage(src);
    expect(needsModel(page)).toBe(false);
    const result = await readPreparedPage(src, page, 1, { apiKey: '' });
    expect(result.usage.cost).toBe(0);
    expect(result.perception.items.at(-1)?.m).toBe('Bb5');
    expect(fetch).not.toHaveBeenCalled();
    const mixed = { ...page, diagrams: [diagram] };
    expect(needsModel(mixed)).toBe(true);
    expect(localPreview(mixed, 1)?.items).toEqual(result.perception.items);
  });

  it('keeps diagram captions, replaces made-up ids, and inserts missing markers', async () => {
    const prepared: PreparedPage = { ...await preparePage(src), diagrams: [diagram] };
    const marker = { ...move('D1', 9), k: 'diagram' as const, s: 'b' as const };
    const actual = anchorDiagrams(prepared, [marker, marker, { ...marker, m: 'D7' }]);
    expect(actual).toEqual([{ ...marker, t: [3] }]);
    expect(anchorDiagrams(prepared, [move('e4', 2), move('e5', 4)]).map((i) => i.m)).toEqual(['e4', 'D1', 'e5']);
  });

  it('uploads only the uncertain diagram when the score and another board are clear', async () => {
    const local = { rows: expandPlacement(START_PLACEMENT)!.match(/.{8}/g)!, bottom: 'white' as const, to_move: null };
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(local) } }], usage: { cost: 0.0005 },
    })));
    vi.stubGlobal('fetch', fetch);
    const crop = vi.fn().mockResolvedValue('cropped');
    const prepared = await preparePage(src);
    prepared.diagrams = [{ ...diagram, local }, { ...diagram, id: 'D2', token: 7 }];
    const result = await readPreparedPage({ ...src, crop }, prepared, 1, { apiKey: 'test' });
    expect(result.checks.map((c) => c.attempts)).toEqual([0, 1]);
    expect(result.usage.cost).toBe(0.0005);
    expect(crop).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reserves high effort for a diagram that fails the local position checks', async () => {
    const rows = expandPlacement(START_PLACEMENT)!.match(/.{8}/g)!;
    const response = (rows: string[]) => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ rows, bottom: 'white', to_move: 'w' }) } }],
    }));
    const fetch = vi.fn().mockResolvedValueOnce(response(rows.map((row) => row.replace('K', '.'))))
      .mockResolvedValueOnce(response(rows));
    vi.stubGlobal('fetch', fetch);
    const prepared = { ...await preparePage(src), diagrams: [diagram] };
    const result = await readPreparedPage({ ...src, crop: async () => 'crop' }, prepared, 1, { apiKey: 'test' });
    const requests = fetch.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(requests.map((r) => [r.model, r.reasoning.effort])).toEqual([[DEFAULT_MODEL, 'low'], [DEFAULT_MODEL, 'high']]);
    expect(result.perception.diagrams[0].rows).toEqual(rows);
  });

  it('reads a noisy rank again locally and anchors the whole variation to the correct symbols', async () => {
    const words = tokens('b8 27 Eb7+ &a8 28 7 wins');
    words[5].box[2] += 0.012;
    const ocr = vi.fn().mockResolvedValueOnce(words).mockResolvedValueOnce([{ ...words[5], text: 'd7' }]);
    const page = await preparePage({ ...src, textTokens: async () => [], ocr });
    expect(ocr).toHaveBeenCalledTimes(2);
    const printed = page.tokens;
    printed[0].figurine = 'K';
    printed[2].figurine = 'R';
    printed[3].figurine = 'K';
    const actual = alignMoves(printed, [
      { ...move('Kb8', 1), s: 'b' }, { ...move('Kb7', 2, 3), n: 27, s: 'w' }, { ...move('Ka8', 4), s: 'b' },
    ]);
    expect(actual.map((i) => [i.m, i.t])).toEqual([['Kb8', [0]], ['Rb7', [1, 2]], ['Ka8', [3]], ['d7', [4, 5]]]);
  });

  it('uses the printed move number to resolve consecutive Black moves in a note', () => {
    const words = tokens('(2 1 . exf5 Re8 22.f6');
    const actual = alignMoves(words, [
      { ...move('exf5', 0, 1, 2, 3), n: 21, s: 'b', d: 1 },
      { ...move('Re8', 4), n: 21, s: 'b', d: 1 },
      { ...move('f6', 5), n: 22, s: 'w', d: 1 },
    ]);
    expect(actual.map((i) => i.s)).toEqual(['w', 'b', 'w']);
  });

  it('preserves a split rook move ahead of a recapture on the same square', () => {
    const words = tokens('19 Ke 6+ Wxe6 20 Wxe6+');
    words[1].figurine = 'R';
    words[3].figurine = words[5].figurine = 'Q';
    const actual = alignMoves(words, [
      { ...move('Re6+', 0, 1, 2), n: 19, s: 'w' }, move('Qxe6', 3), { ...move('Qxe6+', 4, 5), n: 20, s: 'w' },
    ]);
    expect(actual.map((i) => [i.m, i.t])).toEqual([['Re6', [0, 1, 2]], ['Qxe6', [3]], ['Qxe6', [4, 5]]]);
  });

  it('makes numbered figurine alternatives playable and keeps an unnumbered idea separate', () => {
    const words = tokens('15...4bd7, 16 &fe5 intending Wd2');
    words[0].figurine = words[2].figurine = 'N';
    words[4].figurine = 'Q';
    const actual = alignMoves(words, [
      { ...move('Nbd7', 0), k: 'plan' }, { ...move('Nfe5', 1, 2), k: 'plan', n: 16, s: 'w' },
      { ...move('Qd2', 4), k: 'plan' },
    ]);
    expect(actual.map((i) => [i.k, i.n, i.s])).toEqual([['var', 15, 'b'], ['var', 16, 'w'], ['plan', null, null]]);
  });

  it('requests Mistral 5 Nano, retries merged half-moves and discards invalid token ids', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(wire([move('e4 e5', 0)]))
      .mockResolvedValueOnce(wire([move('e4', 0, 0, 88), move('e5', 1)]));
    vi.stubGlobal('fetch', fetch);
    const result = await readPage(tokens('e4 e5'), 'data:image/jpeg;base64,', { apiKey: 'test' });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.model).toBe('mistralai/mistral-5-nano');
    expect(body.provider).toEqual({ require_parameters: true });
    expect(body.reasoning.effort).toBe('low');
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(result.value.items.map((item) => item.t)).toEqual([[0], [1]]);
    expect(result.usage.cost).toBeCloseTo(0.002);
  });

  it('retries a truncated recheck at low effort without disabling mandatory reasoning', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ finish_reason: 'length', message: { content: '' } }], usage: { cost: 0.01 },
    }))).mockResolvedValueOnce(wire([move('e4', 0)]));
    vi.stubGlobal('fetch', fetch);
    const result = await readPage(tokens('e4'), 'image', { apiKey: 'test', reasoningEffort: 'medium' });
    const requests = fetch.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(requests.map((r) => [r.model, r.reasoning.effort])).toEqual([[DEFAULT_MODEL, 'high'], [DEFAULT_MODEL, 'low']]);
    expect(result.usage.cost).toBeCloseTo(0.011);
  });

  it('stops after one retry when both Nano readings reach the token limit', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] })));
    vi.stubGlobal('fetch', fetch);
    await expect(readPage(tokens('e4'), 'image', { apiKey: 'test', reasoningEffort: 'max' })).rejects.toThrow('cut off');
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).reasoning.effort)).toEqual(['max', 'low']);
  });

  it('keeps the DeepSeek provider order and reasoning fallback for explicit comparisons', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ finish_reason: 'length' }] })))
      .mockResolvedValueOnce(wire([move('e4', 0)]));
    vi.stubGlobal('fetch', fetch);
    await readPage(tokens('e4'), 'image', { apiKey: 'test', model: 'deepseek/deepseek-v4.1-flash-1017' });
    const requests = fetch.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(requests[0].provider.order).toEqual(['relace/prime', 'wafer/us']);
    expect(requests.map((r) => r.reasoning.effort)).toEqual(['low', 'none']);
  });

  it('rejects disabled reasoning for Nano before sending any data', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(readPage(tokens('e4'), 'image', { apiKey: 'test', reasoningEffort: 'none' })).rejects.toThrow('requires reasoning');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not restart a timed-out response after receiving HTTP headers', async () => {
    const fetch = vi.fn(async (_url: string, { signal }: RequestInit) => ({
      ok: true, status: 200,
      json: () => new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))),
    }));
    vi.stubGlobal('fetch', fetch);
    await expect(readPage(tokens('e4'), 'image', { apiKey: 'test', timeoutMs: 1 })).rejects.toMatchObject({ status: 408 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('fixes shifted highlights and recovers a skipped numbered figurine alternative', () => {
    const words = tokens('2 3.Qxd5 exd5 2 4 . bxc5 17...Exh2, 32 Hf3+ Lh8');
    words[7].figurine = 'R';
    words[9].figurine = 'N';
    words[10].figurine = 'K';
    const items = [
      { ...move('Qxd5', 0, 1, 2), n: 23 }, move('exd5', 3), { ...move('bxc5', 4, 5, 6), n: 24 },
      { ...move('Nf6', 8, 9, 10), n: 32 }, move('Nh8', 9),
    ];
    expect(alignMoves(words, items).map((i) => [i.m, i.t])).toEqual([
      ['Qxd5', [0, 1]], ['exd5', [2]], ['bxc5', [3, 4, 5, 6]], ['Rxh2', [7]], ['Nf6', [8, 9]], ['Kh8', [10]],
    ]);
  });
});
