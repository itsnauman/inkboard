<p align="center"><img src="public/icons/icon-128.png" width="72" alt=""></p>

<h1 align="center">Inkboard</h1>

<p align="center">A Chrome extension for reading chess books. Click any move or diagram in a PDF<br>and the position opens on a floating board, with Stockfish beside it.</p>

![A page of Capablanca's Chess Fundamentals in the Inkboard reader, with its moves highlighted and the position after 17...Rfc8 on the floating board](docs/screenshots/board.png)

Chess books make you hold long variations in your head, or set up a board for every
note. Inkboard reads each page, figures out which words are moves and what each diagram
shows, and replays it all with the rules of chess. Click a move and the board jumps to
that position. From there you can step through the line, try your own moves, or see what
Stockfish thinks.

It handles scanned books as well as typeset ones, and reads algebraic, figurine and old
descriptive notation ("P—K 4", "Kt × B").

## Features

- Moves in the main line and in nested notes are clickable, and so are diagrams. Idea
  moves like "intending Ra1-b1-b7" show up as arrows.
- The arrow keys step through the line, and the highlight on the page follows along.
- Drag a piece to try your own move. **Book** or `Esc` takes you back to the book line.
- Stockfish runs locally and shows an evaluation bar and its best line.
- Pages without a text layer are read with OCR, in the browser.
- A move only goes on the board if it's legal. When Inkboard can't place a move, it gets
  a dashed underline, and hovering it tells you why.

| Trying your own moves | A scanned page, read by OCR |
|---|---|
| ![Playing 18...h6 on the board instead of the book move](docs/screenshots/exploring.png) | ![A scanned page of pawn endings with its moves highlighted](docs/screenshots/scan.png) |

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
3. Paste an [OpenRouter](https://openrouter.ai) API key in the reader's **Settings**.
   Inkboard sends each page to a vision model once, then keeps the reading on your machine.

If the PDF is on your disk (a `file://` tab), turn on **Allow access to file URLs** on the
extension's details page, or drop the file on the reader instead.

## Credits

The board is [chessground](https://github.com/lichess-org/chessground) (GPL-3.0) with the
Merida pieces by Armando Hernandez Marroquin (GPL-2.0-or-later), taken from
[lichess](https://github.com/lichess-org/lila). The engine is
[Stockfish](https://stockfishchess.org) (GPL-3.0). [PDF.js](https://mozilla.github.io/pdf.js/) renders the pages and
[Tesseract.js](https://github.com/naptha/tesseract.js) does the OCR (both Apache-2.0). Inkboard also uses
[chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause),
[Lucide](https://lucide.dev) icons (ISC), and the Instrument Sans and DM Mono fonts (OFL-1.1).

The sample pages in `tests/fixtures/books` come from J. R. Capablanca's *Chess
Fundamentals* (1921), which is in the public domain.

## License

[GPL-3.0-or-later](LICENSE).
