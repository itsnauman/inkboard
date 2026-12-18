import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getDocument, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { BOOKS } from '../harness/pdf.ts';
import { assemble } from '../src/assemble/assemble.ts';
import { diagramPlacement } from '../src/assemble/board.ts';
import { preparePage, needsModel, readPreparedPage, type PageSource } from '../src/perceive/pipeline.ts';
import { toGray } from '../src/perceive/raster.ts';
import { textLayerWords } from '../src/reader/text-words.ts';

it('reads split figurines, annotations and both boards in the synthetic fixture offline', async () => {
  const task = getDocument({
    data: new Uint8Array(readFileSync(BOOKS.digital)),
    fontExtraProperties: true, verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const factory = doc.canvasFactory as { create(w: number, h: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } };
    const unexpected = async () => { throw Error('Unexpected OCR or remote request'); };
    const src: PageSource = {
      aspect: async () => base.width / base.height,
      textTokens: async () => textLayerWords(page, factory.create(1, 1).context, Util),
      gray: async (longSide) => {
        const viewport = page.getViewport({ scale: longSide / Math.max(base.width, base.height) });
        const { canvas, context } = factory.create(Math.round(viewport.width), Math.round(viewport.height));
        await page.render({ canvas, canvasContext: context, viewport }).promise;
        return toGray(canvas as unknown as OffscreenCanvas);
      },
      ocr: unexpected, jpeg: unexpected, crop: unexpected,
    };
    const prepared = await preparePage(src);
    expect(needsModel(prepared)).toBe(false);
    const { perception, usage } = await readPreparedPage(src, prepared, 1, { apiKey: '' });
    expect(usage.cost).toBe(0);
    expect(perception.diagrams.map(diagramPlacement)).toEqual([
      'r1bqk2r/1pppbppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQ1RK1',
      'r1bq1rk1/2p1bppp/p1np1n2/1p2p3/4P3/1BP2N1P/PP1P1PP1/RNBQR1K1',
    ]);
    expect(perception.diagrams.map((d) => d.to_move)).toEqual(['w', 'b']);
    const tree = assemble([perception]);
    expect(tree.links.filter((l) => l.status === 'checkpoint')).toHaveLength(2);
    expect(tree.links.filter((l) => l.status === 'unresolved' || l.status === 'repaired')).toEqual([]);
    const line = (kind: string) => perception.items.filter((m) => m.k === kind).map((i) => i.m).join(' ');
    expect(line('main')).toBe('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Na5 Bc2 c5 d4 Qc7');
    expect(line('var')).toBe('a6 Bxc6 dxc6 Nxe5 Qd4 Nxe4 d4 b5 Bb3 d5 dxe5 Be6 Na5 Bc2 c5 d4 Qc7 Bb7 d4 Re8');
    const alternative = perception.items.find((m) => m.k === 'var' && m.m === 'Bxc6')!;
    expect(alternative.t.map((id) => prepared.tokens[id].text).join('')).toBe('4♗xc6');
  } finally {
    await task.destroy();
  }
});
