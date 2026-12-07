<p align="center"><img src="public/icons/icon-128.png" width="72" alt=""></p>

<h1 align="center">Inkboard</h1>

<p align="center">A Chrome extension for reading chess books. Every move and diagram in a PDF<br>becomes clickable, and opens on a floating board with Stockfish beside it.</p>

![A page of Capablanca's Chess Fundamentals in the Inkboard reader, with its moves highlighted and the position after 17...Rfc8 on the floating board](docs/screenshots/board.png)

Chess books ask you to keep long variations in your head, or to set up a board for
every note. Inkboard reads each page, works out which words are moves and what each
diagram shows, and replays everything with the rules of chess. Click any move and the
board shows the position. From there you can step through the line, try your own
moves, and see an engine evaluation.

It works on scanned books as well as typeset ones. It reads algebraic, figurine and
old descriptive notation ("P—K 4", "Kt × B").

## Features

- **Click a move, see the position.** Moves in the main line, moves in nested notes, and
  diagrams are all clickable. Idea moves ("intending Ra1-b1-b7") are drawn as arrows.
- **Step through the line** with the arrow keys. The page highlight follows the board.
- **Try your own moves** by dragging a piece. **Book** or `Esc` returns to the book line.
- **Stockfish** runs locally and shows an evaluation bar and its best line.
- **Scans work too.** Pages with no text layer are read with OCR, in the browser.
- **Nothing is guessed.** A move is only placed if it is legal. A move that cannot be
  placed is shown with a dashed underline, and its tooltip says why.

| Trying your own moves | A scanned page, read by OCR |
|---|---|
| ![Playing 18...h6 on the board instead of the book move](docs/screenshots/exploring.png) | ![A scanned page of pawn endings with its moves highlighted](docs/screenshots/scan.png) |

## Install

Inkboard isn't in the Chrome Web Store yet. Build it and load it unpacked:

```sh
git clone https://github.com/itsnauman/inkboard.git
cd inkboard
npm install
npm run build
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and
   choose the `dist` folder.
2. Open a chess PDF in a tab and click the Inkboard button in the toolbar, or right-click
   the page and choose **Open in Inkboard**. You can also open the reader and drop a file
   on it.
3. In the reader, open **Settings** and paste an [OpenRouter](https://openrouter.ai) API key.

For PDFs opened from your disk (`file://` tabs), turn on **Allow access to file URLs** on
the extension's details page, or drop the file on the reader instead.

### Keys

| | |
|---|---|
| `←` `→` `Home` `End` | Step through the line |
| `F` | Flip the board |
| `B` | Collapse the board |
| `E` | Engine on or off |
| `Esc` | Back to the book line, then close the board |

## Cost and privacy

Inkboard reads each page once, by sending its image to a vision model through
OpenRouter. The reading is then cached on your computer. With the default model
(`google/gemini-3.8-flash`), a page costs about 1 to 2 cents. Pages with no chess on them
are skipped. The toolbar shows what the open book has cost so far, and **Read whole book**
shows an estimate before it starts.

Page images go to OpenRouter and the model's provider, and nowhere else. Your API key is
kept in the extension's own storage. Nothing is collected about you.

## How it works

```
page ──► PERCEIVE (once per page, cached)              ──► ASSEMBLE (whole book, in milliseconds)
          render the page, find diagrams from pixels,        replay every move with the rules,
          get word boxes (text layer, or OCR for scans),     build the game trees, match diagrams
          one model call for the moves, one per diagram      to positions, repair or flag misreads
```

- `src/perceive/` reads one page. The model points at the words that make up each move,
  so the highlights sit exactly on the print.
- `src/assemble/` builds the game trees, with no model involved. A move is accepted only
  if it is legal. A misread move is repaired when exactly one correction is legal, and
  is otherwise left visibly unplaced. Descriptive notation is resolved here, against the
  position, rather than by the model.
- `src/perceive/recheck.ts` takes a second look where replaying fails. It re-reads a
  diagram against the moves that follow it, or re-reads one move from a magnified crop.
- `src/reader/` holds the PDF.js reader, the page overlay and the reading queue.
  `src/board/` and `src/engine/` hold the board and Stockfish.

## Development

| Command | What it does |
|---|---|
| `npm test` | Unit tests (no network) |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Build the extension into `dist/` |
| `npm run dev` | The reader page on a dev server |
| `npm run bakeoff` | Read sample pages with the full pipeline and report how many moves replay legally |
| `npm run e2e` | Load the built extension into Chrome for Testing and drive it end to end |
| `npm run fixtures` | Rebuild the sample PDFs in `tests/fixtures/books` |

The bake-off, the end-to-end test and the dev server need an OpenRouter key in `.env`,
as `OPEN_ROUTER_KEY=...`. The key is never bundled into the extension. The harness also
needs the poppler tools (`brew install poppler`). The end-to-end test needs Chrome for
Testing:

```sh
npx @puppeteer/browsers install chrome@stable --path harness/out/chrome
SCREENSHOTS=docs/screenshots npm run e2e   # also retakes the screenshots above
```

### Sample books

The tests use only books that may be shared. They are in `tests/fixtures/books`:

- `chess-fundamentals-games.pdf` and `chess-fundamentals-endings-scan.pdf` are excerpts
  from J. R. Capablanca's *Chess Fundamentals* (1921), which is in the public domain. They
  were cut from the [Internet Archive's scan](https://archive.org/details/chessfundamental00capa).
  The games keep the scan's text layer. The endings are page images only, to exercise OCR.
- `digital-sample.pdf` is a born-digital page written for this project, in figurine
  notation.

Please don't add pages from books still under copyright, even as test fixtures.

## Known limits

- Accuracy is measured by self-consistency: moves replay legally, and diagrams match
  the replayed game. A misreading that happens to be legal gets through.
- Promotion on the board is always to a queen.
- There are no tools yet to correct a move or diagram by hand, and no PGN export.

## Credits

The board is [chessground](https://github.com/lichess-org/chessground) (GPL-3.0), with the
Merida pieces by Armando Hernandez Marroquin (GPL-2.0-or-later) from
[lichess](https://github.com/lichess-org/lila). The engine is
[Stockfish](https://stockfishchess.org) (GPL-3.0). PDFs are rendered with
[PDF.js](https://mozilla.github.io/pdf.js/) and OCR is done by
[Tesseract.js](https://github.com/naptha/tesseract.js) (both Apache-2.0). Also used:
[chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause),
[Lucide](https://lucide.dev) icons (ISC), and Open Sans (OFL-1.1).

## License

[GPL-3.0-or-later](LICENSE).
