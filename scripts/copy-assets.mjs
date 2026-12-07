// PDF.js, the OCR engine and the chess engine load data and WASM at run time. An extension may
// not fetch code or data from a CDN, so everything they need is copied into
// public/ and shipped with the build.
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';

const pdfjs = 'node_modules/pdfjs-dist';
rmSync('public/pdfjs', { recursive: true, force: true });
mkdirSync('public/pdfjs', { recursive: true });
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) cpSync(`${pdfjs}/${dir}`, `public/pdfjs/${dir}`, { recursive: true });
cpSync(`${pdfjs}/web/images`, 'public/pdfjs/images', { recursive: true });

// OCR for scanned pages: the worker script, the LSTM engine builds and English language
// data. The worker picks the build the browser supports; every Chrome recent enough to
// run this extension has SIMD, so the slower plain build is left out to save 4 MB.
rmSync('public/tesseract', { recursive: true, force: true });
mkdirSync('public/tesseract/core', { recursive: true });
mkdirSync('public/tesseract/lang', { recursive: true });
cpSync('node_modules/tesseract.js/dist/worker.min.js', 'public/tesseract/worker.min.js');
for (const file of readdirSync('node_modules/tesseract.js-core')) {
  if (/-(relaxedsimd|simd)-lstm\.wasm\.js$/.test(file)) cpSync(`node_modules/tesseract.js-core/${file}`, `public/tesseract/core/${file}`);
}
cpSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'public/tesseract/lang/eng.traineddata.gz');

// The chess engine: the small single-threaded build, which needs no special page headers.
// Stockfish is GPL-3; its licence travels with it.
rmSync('public/stockfish', { recursive: true, force: true });
mkdirSync('public/stockfish', { recursive: true });
for (const file of ['bin/stockfish-19-lite-single.js', 'bin/stockfish-19-lite-single.wasm', 'Copying.txt']) {
  cpSync(`node_modules/stockfish/${file}`, `public/stockfish/${file.split('/').pop()}`);
}

console.log('copied PDF.js, OCR and engine assets to public/');
