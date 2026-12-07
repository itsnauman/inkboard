// Print how each item of cached readings was assembled: node harness/dump.ts <run-name> <book> <pages...>
import { existsSync, readFileSync } from 'node:fs';
import { assemble } from '../src/assemble/assemble.ts';
import { diagramPlacement } from '../src/assemble/board.ts';
import type { PagePerception } from '../src/perceive/types.ts';

const [run, book, ...pageArgs] = process.argv.slice(2);
const dir = `harness/out/perceptions/${run}`;
const pages: PagePerception[] = [];
let prev = -10;
for (const p of pageArgs.map(Number)) {
  const file = `${dir}/${book}-${p}.json`;
  if (!existsSync(file)) continue;
  pages.push({ ...JSON.parse(readFileSync(file, 'utf8')), gapBefore: p !== prev + 1 });
  prev = p;
}
const a = assemble(pages);
const mark: Record<string, string> = { placed: '', repaired: '~', unresolved: '✗', plan: '', checkpoint: '✓', misread: '≈', root: '⌂', unused: '∅', invalid: '!' };
for (const page of pages) {
  console.log(`\n--- ${book} p.${page.page}`);
  for (const d of page.diagrams) console.log(`${d.id} bottom=${d.bottom} to_move=${d.to_move} ${diagramPlacement(d) ?? `UNUSABLE ${JSON.stringify(d.rows)}`}`);
  const out = a.links.filter((l) => l.page === page.page).map((l) => {
    const it = page.items[l.index]!;
    const num = it.n ? `${it.n}${it.s === 'b' ? '...' : '.'}` : it.s === 'b' ? '...' : '';
    const body = it.k === 'diagram' ? `[${it.m}]` : it.k === 'game' ? '[GAME]' : it.k === 'plan' ? `{${num}${it.m}}` : `${it.k === 'main' ? '*' : ''}${num}${it.m}`;
    return `${mark[l.status]}${body}${it.d ? `(${it.d})` : ''}`;
  });
  console.log(out.join(' '));
}
