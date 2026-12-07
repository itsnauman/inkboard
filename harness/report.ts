// HTML report for one model: every page with its highlights drawn where the
// extension would draw them, and every diagram crop beside the board that was
// recognized from it, for a quick check by eye.

import type { Assembly, Link } from '../src/assemble/assemble.ts';
import { diagramPlacement, expandPlacement } from '../src/assemble/board.ts';
import type { PagePerception, Token } from '../src/perceive/types.ts';

export interface ReportPage {
  book: string;
  page: number;
  /** Image path relative to the report file. */
  image: string;
  aspect: number; // width / height
  tokens: Token[];
  perception: PagePerception;
}

const GLYPH: Record<string, string> = {
  K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function boardHtml(placement: string | null): string {
  const squares = placement ? expandPlacement(placement) : null;
  if (!squares) return '<div class="board bad">unreadable</div>';
  let cells = '';
  for (let i = 0; i < 64; i++) {
    const dark = (Math.floor(i / 8) + (i % 8)) % 2 === 1;
    cells += `<span class="${dark ? 'dk' : 'lt'}">${GLYPH[squares[i]!] ?? ''}</span>`;
  }
  return `<div class="board">${cells}</div>`;
}

function lineTo(a: Assembly, nodeId: number | undefined): string {
  if (nodeId === undefined) return '';
  const sans: string[] = [];
  for (let n = a.nodes[nodeId]; n && n.san; n = a.nodes[n.parent!]) sans.unshift(n.san);
  return sans.join(' ');
}

function pageHtml(p: ReportPage, a: Assembly, links: Link[]): string {
  const byId = new Map(p.tokens.map((t) => [t.id, t]));
  let overlay = '';
  let side = '';

  for (const link of links) {
    const item = p.perception.items[link.index]!;
    const label = `${item.n ?? ''}${item.n ? (item.s === 'b' ? '...' : '.') : ''}${item.m}`;
    const detail =
      link.status === 'plan'
        ? `plan: ${link.plan?.arrows.map((x) => x.join('→')).join(', ') || 'no origin found'}`
        : link.status === 'unresolved'
          ? `UNRESOLVED: ${link.reason ?? ''}`
          : lineTo(a, link.node);
    for (const id of item.t) {
      const t = byId.get(id);
      if (!t) continue;
      const [x0, y0, x1, y1] = t.box;
      overlay += `<i class="${link.status} k-${item.k}" style="left:${(x0 * 100).toFixed(2)}%;top:${(y0 * 100).toFixed(2)}%;width:${((x1 - x0) * 100).toFixed(2)}%;height:${((y1 - y0) * 100).toFixed(2)}%" title="${esc(`${label} [${item.k} d${item.d}] ${detail}`)}"></i>`;
    }

    if (item.k === 'diagram') {
      const d = p.perception.diagrams.find((x) => x.id === item.m);
      if (!d) continue;
      const [x0, y0, x1, y1] = d.box;
      overlay += `<i class="dbox" style="left:${x0 * 100}%;top:${y0 * 100}%;width:${(x1 - x0) * 100}%;height:${(y1 - y0) * 100}%"></i>`;
      const cropW = 200;
      const imgW = cropW / Math.max(x1 - x0, 0.01);
      const imgH = imgW / p.aspect;
      const cropH = (y1 - y0) * imgH;
      side += `<div class="diagram">
        <div class="crop" style="width:${cropW}px;height:${cropH.toFixed(0)}px"><img src="${esc(p.image)}" style="width:${imgW.toFixed(0)}px;left:${(-x0 * imgW).toFixed(0)}px;top:${(-y0 * imgH).toFixed(0)}px"></div>
        ${boardHtml(diagramPlacement(d))}
        <div class="meta"><b>${esc(d.id)}</b> <span class="tag ${link.status}">${link.status}</span><br>bottom: ${d.bottom}<br>to move: ${d.to_move ?? '?'}${link.reason ? `<br>${esc(link.reason)}` : ''}</div>
      </div>`;
    }
  }

  const unresolved = links.filter((l) => l.status === 'unresolved');
  if (unresolved.length) {
    side += `<div class="unres"><b>Unresolved (${unresolved.length})</b><br>${unresolved
      .map((l) => {
        const it = p.perception.items[l.index]!;
        return esc(`${it.n ?? ''}${it.n ? (it.s === 'b' ? '...' : '.') : ''}${it.m} [${it.k} d${it.d}]`);
      })
      .join('<br>')}</div>`;
  }

  return `<section>
    <h2>${esc(p.book)} p.${p.page} <small>${p.perception.page_kind}, ${links.length} items</small></h2>
    <div class="row">
      <div class="page"><img src="${esc(p.image)}">${overlay}</div>
      <div class="side">${side}</div>
    </div>
  </section>`;
}

export function reportHtml(title: string, summary: string, pages: ReportPage[], assemblies: Map<string, Assembly>): string {
  const body = pages
    .map((p) => {
      const a = assemblies.get(p.book)!;
      return pageHtml(p, a, a.links.filter((l) => l.page === p.page));
    })
    .join('\n');
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  body{font:14px/1.4 system-ui,sans-serif;margin:24px;background:#f6f5f2;color:#222}
  pre{background:#fff;padding:12px;border:1px solid #ddd;overflow:auto}
  section{margin:32px 0;border-top:1px solid #ccc;padding-top:8px}
  .row{display:flex;gap:24px;align-items:flex-start}
  .page{position:relative;width:820px;flex:none;box-shadow:0 1px 6px #0003}
  .page img{width:100%;display:block}
  .page i{position:absolute;box-sizing:border-box;border-radius:2px}
  .page i.placed{background:#2a9d4a44}
  .page i.repaired{background:#f4a02066;outline:1px solid #c77800}
  .page i.unresolved{background:#e0303066;outline:1px solid #b00}
  .page i.plan{border-bottom:2px dotted #1a6fd0;background:#1a6fd018}
  .page i.k-diagram,.page i.k-game{background:#8a4fd033}
  .page i.dbox{outline:2px solid #8a4fd0}
  .side{display:flex;flex-direction:column;gap:16px}
  .diagram{display:flex;gap:12px;align-items:flex-start}
  .crop{position:relative;overflow:hidden;flex:none;border:1px solid #999}
  .crop img{position:absolute;max-width:none}
  .board{display:grid;grid-template-columns:repeat(8,25px);grid-auto-rows:25px;border:1px solid #555;flex:none;font-size:20px;line-height:25px;text-align:center}
  .board .lt{background:#f0d9b5}.board .dk{background:#b58863}
  .board.bad{width:200px;height:200px;display:flex;align-items:center;justify-content:center;background:#fdd}
  .tag{padding:1px 6px;border-radius:8px;background:#ddd}
  .tag.checkpoint,.tag.root{background:#bfe8c8}.tag.misread,.tag.invalid{background:#f6b8b8}.tag.unused{background:#f3dfa0}
  .unres{color:#900}
</style>
<h1>${esc(title)}</h1>
<p>Hover a highlight to see how it was read and the line leading to it.
Green: placed legally. Orange: repaired. Red: unresolved. Blue dotted: plan move. Purple: diagram.</p>
<pre>${esc(summary)}</pre>
${body}`;
}
