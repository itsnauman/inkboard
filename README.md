<p align="center"><img src="public/icons/icon-128.png" width="72" alt=""></p>

<h1 align="center">Inkboard</h1>

<p align="center">A Chrome extension for reading chess books. Click any move or diagram in a PDF<br>and the position opens on a floating or side-by-side board, with Stockfish beside it.</p>

![Inkboard in side-by-side mode with 5.Nxc6 highlighted in the Scotch Game and Stockfish suggesting 5...bxc6](docs/screenshots/svidler-hracek.png)

*Svidler–Hracek, 2011 · Practical Chess, Month 09, Game 01, page 1*

In **Side by side** mode, the board stays on the right as you scroll the PDF.
Click **5.Nxc6** in the Scotch Game above to see the knight capture.
Press **→** to see Black recapture with **5...bxc6**, or click **5.Nc3** in the
notes to follow the quieter alternative. The highlight tracks your place in the PDF.

## Try a different reply

In *Bartels–Carlsen* (2000), Carlsen played **5...Na5**. What happens if Black
takes the pawn with **5...Nxd5** instead? Click **7.Qf3+** in the notes to see
the position after **6.Nxf7 Kxf7 7.Qf3+**.

![Inkboard in dark mode with 7.Qf3+ selected in the notes, 7...Ke8 selected on the move strip, and a Stockfish arrow from c4 to d5](docs/screenshots/bartels-carlsen.png)

*Bartels–Carlsen, 2000 · Practical Chess, Month 11, Game 01, page 1*

The notes continue with **7...Ke6**. Here we dragged the king back to **e8**
instead. The move strip shows **7...Ke8**, and Stockfish suggests **8.Bxd5**.
Click **Book** or press **Esc** to return to the notes.

## Open a book

![Inkboard Library with the Open PDF button and an interactive Scandinavian Defense example](docs/screenshots/library.png)

Before you open your first PDF, try the Scandinavian Defense in the Library.
Click **Open PDF** or drop a file anywhere in the reader. The Library lists
recent books and remembers the last page you read in each one.

- Choose **Settings → Board layout → Side by side** to keep the analysis board
  on the right while you scroll the PDF on the left. Play moves from the starting
  position or select a move or diagram in the book.
- In **Floating** mode, click a move or diagram to open the board. Drag its title
  bar to move it or resize it from the bottom corner.
- Use **←** and **→** to step through a line. Toggle **Engine** or press **E**
  for a local Stockfish evaluation and suggested continuation.
- Open **Reader options** (•••) to check page analysis, read the whole book,
  or restore the original PDF colors in dark mode.
- Inkboard reads algebraic, figurine and old descriptive notation ("P—K 4",
  "Kt × B"). It uses in-browser OCR for scanned pages. Hover over a dashed
  underline to see why Inkboard couldn't place a move.

## Install

Inkboard isn't on the Chrome Web Store yet, so build it and load it unpacked:

```sh
git clone https://github.com/itsnauman/inkboard.git
cd inkboard
npm install
npm run build
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and
   pick the `dist` folder.
2. Open a chess PDF in a tab and click the Inkboard toolbar button, or right-click the
   page and choose **Open in Inkboard**. You can also open the reader and drop a file on it.
3. Inkboard can read clear digital scores and familiar diagrams without a key.
   For scans and uncertain readings, add an [OpenRouter](https://openrouter.ai) API key in
   **Settings**. Inkboard sends the needed text and images to
   [DeepSeek V4.1 Flash 1017](https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017)
   and saves completed readings in this browser. These requests cost money.

If the PDF is on your disk (a `file://` tab), turn on **Allow access to file URLs** on the
extension's details page, or drop the file on the reader instead.

## Credits

The board is [chessground](https://github.com/lichess-org/chessground) (GPL-3.0) with custom SVG pieces. The engine is
[Stockfish](https://stockfishchess.org) (GPL-3.0). [PDF.js](https://mozilla.github.io/pdf.js/) renders the pages and
[Tesseract.js](https://github.com/naptha/tesseract.js) does the OCR (both Apache-2.0). Inkboard also uses
[chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause),
[Astryx](https://astryx.atmeta.com/) with its Neutral theme (MIT), [Lucide](https://lucide.dev) icons (ISC), and the Figtree font (OFL-1.1).

The sample pages in `tests/fixtures/books` come from J. R. Capablanca's *Chess
Fundamentals* (1921), which is in the public domain.

## License

[GPL-3.0-or-later](LICENSE).
