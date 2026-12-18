<p align="center"><img src="public/icons/icon-128.png" width="72" alt=""></p>

<h1 align="center">Inkboard</h1>
<p align="center">
  <a href="docs/media/inkboard.mp4">
    <img src="docs/media/inkboard.webp" width="960" alt="Inkboard opens a PDF diagram and follows the queen trade in the notes, revealing White’s doubled c-pawns and Black’s open b-file.">
  </a>
</p>
<p align="center">
  <a href="docs/media/inkboard.mp4">Watch the demo in 1080p (36 seconds, MP4)</a><br>
  <em>Svidler–Hracek, 2011 · Practical Chess, Month 09, Game 01, pages 2–3</em>
</p>

<p align="center">Inkboard is a Chrome extension for reading chess books. Click a move or diagram in a PDF<br>to see the position on a board beside the page or floating over it. Play your own moves and see what Stockfish thinks.</p>

![Inkboard in side-by-side mode with 5.Nxc6 highlighted in the Scotch Game and Stockfish suggesting 5...bxc6](docs/screenshots/svidler-hracek.png)

*Svidler–Hracek, 2011 · Practical Chess, Month 09, Game 01, page 1*

In the Scotch Game above, Svidler just played **5.Nxc6**. Press **→** to see
Hracek recapture with **5...bxc6**. Curious about the quieter **5.Nc3**?
Click it in the notes. The board switches to that line, and the highlight in
the PDF follows you as you play through it.

## Try a different reply

In *Bartels–Carlsen* (2000), Carlsen played **5...Na5**. What if he'd taken
the pawn with **5...Nxd5** instead? The notes give **6.Nxf7 Kxf7 7.Qf3+**.
Click **7.Qf3+** to pick up the line there.

![Inkboard in dark mode with 7.Qf3+ selected in the notes, 7...Ke8 selected on the move strip, and a Stockfish arrow from c4 to d5](docs/screenshots/bartels-carlsen.png)

*Bartels–Carlsen, 2000 · Practical Chess, Month 11, Game 01, page 1*

The notes continue with **7...Ke6**. Try dragging the king back to **e8**
instead. You'll see **7...Ke8** in the move strip and Stockfish's suggestion,
**8.Bxd5**, on the board. Click **Book** or press **Esc** to return to the notes.

## Open a book

![Inkboard Library with the Open PDF button and an interactive Scandinavian Defense example](docs/screenshots/library.png)

The first time you open the Library, you can play through a few moves of
the Scandinavian Defense. Click **Open PDF** or drop a file anywhere in the
reader. The Library lists your recent books and remembers where you left off
in each one.

Choose a layout in **Settings → Board layout**.

- **Side by side** keeps the board on the right while you scroll through the
  PDF on the left. Play from the starting position or click a move or diagram
  in the book.
- **Floating** opens the board over the page when you click a move or diagram.
  Drag the title bar to move it or the bottom corner to resize it.

Use **←** and **→** to step through a line. Click **Engine** or press **E**
to see how Stockfish evaluates the position and what it would play next.
Stockfish runs on your computer.

Inkboard reads algebraic, figurine and old descriptive notation ("P—K 4",
"Kt × B"). If a move has a dashed underline, hover over it to see why
Inkboard couldn't place it.

Open **Reader options** (•••) to check progress, analyze the whole book
or restore the PDF's original colors in dark mode.

## Install

Inkboard isn't on the Chrome Web Store yet. To build it yourself, use
Node.js 24 or later and run these commands.

```sh
git clone https://github.com/itsnauman/inkboard.git
cd inkboard
npm install
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `dist` folder.
3. Open a chess PDF in Chrome. Click the Inkboard toolbar button or
   right-click the page and choose **Open in Inkboard**.

If you're opening a PDF from disk in a `file://` tab, turn on **Allow access
to file URLs** in Inkboard's extension details. You can also skip that step
and drop the file directly into the reader.

## When do I need an API key?

Inkboard can read clear digital scores and familiar diagrams without a key.
It runs OCR on scanned pages in your browser. If it needs help reading a
scan or figuring out a move or diagram, you can add an
[OpenRouter](https://openrouter.ai) API key in **Settings**.

With a key, Inkboard sends the text and images it needs to
[DeepSeek V4.1 Flash 1017](https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017)
through OpenRouter. OpenRouter charges for those requests. Inkboard saves
the results in your browser.

## Credits

Inkboard uses [chessground](https://github.com/lichess-org/chessground) (GPL-3.0) with custom SVG pieces
and [Stockfish](https://stockfishchess.org) (GPL-3.0) for analysis.
[PDF.js](https://mozilla.github.io/pdf.js/) renders the pages and
[Tesseract.js](https://github.com/naptha/tesseract.js) handles OCR (both Apache-2.0).

Inkboard also uses [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause),
[Astryx](https://astryx.atmeta.com/) with its Neutral theme (MIT), [Lucide](https://lucide.dev) icons (ISC), and the Figtree font (OFL-1.1).

The sample pages in `tests/fixtures/books` come from J. R. Capablanca's *Chess
Fundamentals* (1921), which is in the public domain.

## License

[GPL-3.0-or-later](LICENSE).
