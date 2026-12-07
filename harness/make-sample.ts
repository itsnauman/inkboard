// Makes a small born-digital sample: a PDF with real text, figurine characters
// in the notation, two columns, and diagrams with solid-shaded squares. It
// stands in for the modern typeset style, which the public-domain sample book does not have.
// The text and notes are original to this project.
//
//   node harness/make-sample.ts        (writes tests/fixtures/books/digital-sample.pdf)

import { mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

function findChrome(dir: string): string {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === 'Google Chrome for Testing' && statSync(full).isFile()) return full;
    if (statSync(full).isDirectory()) {
      try {
        return findChrome(full);
      } catch {
        // keep looking
      }
    }
  }
  throw new Error(`Chrome for Testing not found under ${dir}`);
}

const GLYPH: Record<string, string> = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙', k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

function diagram(placement: string, caption: string): string {
  const rows = placement.split('/').map((rank) => rank.replace(/\d/g, (n) => '.'.repeat(Number(n))));
  const cells = rows
    .map((row, r) => `<tr>${[...row].map((ch, c) => `<td class="${(r + c) % 2 ? 'dk' : 'lt'}">${GLYPH[ch] ?? ''}</td>`).join('')}</tr>`)
    .join('');
  return `<figure><table class="board">${cells}</table><figcaption>${caption}</figcaption></figure>`;
}

// The Ruy Lopez main line, with a note, written as a modern book would set it.
const html = `<!doctype html><meta charset="utf-8">
<style>
  @page { size: 148mm 210mm; margin: 14mm 12mm; }
  body { font: 9.5pt/1.35 Georgia, serif; columns: 2; column-gap: 7mm; text-align: justify; }
  h1 { font-size: 12pt; column-span: all; text-align: center; margin: 0 0 3mm; }
  p { margin: 0 0 1.6mm; text-indent: 3mm; }
  .mv { font-weight: bold; text-align: center; text-indent: 0; margin: 1.2mm 0; }
  figure { margin: 2mm 0; text-align: center; break-inside: avoid; }
  figcaption { font-style: italic; font-size: 8.5pt; }
  table.board { border-collapse: collapse; margin: 0 auto; border: 0.5mm solid #000; }
  table.board td { width: 6.2mm; height: 6.2mm; padding: 0; text-align: center; font: 5.4mm/6.2mm 'Apple Symbols', 'Segoe UI Symbol', serif; }
  td.dk { background: #b9b9b9; }
  td.lt { background: #fff; }
</style>
<h1>Game 1: The Spanish Game</h1>
<p class="mv">1 e4 e5 2 ♘f3 ♘c6 3 ♗b5</p>
<p>This is the Spanish Game. White puts pressure on the knight that defends e5. The pawn is not yet
threatened, since after 3...a6 4 ♗xc6 dxc6 5 ♘xe5 Black regains it by 5...♕d4.</p>
<p class="mv">3...a6 4 ♗a4 ♘f6 5 0-0 ♗e7</p>
${diagram('r1bqk2r/1pppbppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQ1RK1', 'White to move')}
<p>Black develops quietly. The sharper alternative is 5...♘xe4 6 d4 b5 7 ♗b3 d5 8 dxe5 ♗e6, the Open
Variation, in which Black accepts a looser position for active pieces.</p>
<p class="mv">6 ♖e1 b5 7 ♗b3 d6 8 c3 0-0 9 h3</p>
<p>White prevents ...♗g4 before playing d2-d4. Now Black has a wide choice: 9...♘a5 10 ♗c2 c5 11 d4 ♕c7
is the classical line, while 9...♗b7 10 d4 ♖e8 is the modern treatment.</p>
${diagram('r1bq1rk1/2p1bppp/p1np1n2/1p2p3/4P3/1BP2N1P/PP1P1PP1/RNBQR1K1', 'Black to move')}
<p class="mv">9...♘a5 10 ♗c2 c5 11 d4 ♕c7</p>
<p>The centre is under tension. White will continue ♘bd2-f1-g3, the standard knight manoeuvre, and Black
will seek play on the queenside with ...♗d7 and ...♖ac8.</p>`;

const out = 'tests/fixtures/books';
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: findChrome('harness/out/chrome'), headless: true });
const page = await browser.newPage();
await page.setContent(html, { waitUntil: 'load' });
await page.pdf({ path: `${out}/digital-sample.pdf`, preferCSSPageSize: true, printBackground: true });
await browser.close();
console.log(`wrote ${out}/digital-sample.pdf`);
