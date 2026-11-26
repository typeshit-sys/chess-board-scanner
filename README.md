# Board Scanner

A browser-based chess study tool: Stockfish analysis of any position, with (coming in Phase 2)
board recognition from screenshots. No build step and no internet needed once downloaded.

## Run it (Windows)

```powershell
python -m http.server 8123
```

Then open <http://localhost:8123>. (Opening `index.html` directly doesn't work, because browsers block
Web Workers on `file://` pages.)

## Run it on a Chromebook (or anywhere)

Open the hosted copy: <https://typeshit-sys.github.io/chess-board-scanner/>
(it updates a minute after each `git push`). Or run it locally:
- Turn on Linux (Settings → Advanced → Developers), copy the folder in, run the same
  `python3 -m http.server 8123`, and open `http://localhost:8123` in Chrome.

## Chrome side panel extension

The same app can run in Chrome's side panel, next to the page you're reading, with a
**Scan this tab** button (no screenshot needed).

Install (Windows, Mac or Chromebook):
1. Download this repository: on GitHub, **Code → Download ZIP**, then unzip it
   (on a Chromebook, double-click the ZIP in Files and copy the folder out of it).
2. Open `chrome://extensions`, turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder (the one containing `manifest.json`).
4. Pin it from the puzzle-piece menu, then click the knight icon to open the panel.

To update it, download the ZIP again, replace the folder, and click the reload arrow on the
extension's card. (School or work Chromebooks may block Developer mode.)

**Fair play:** the panel switches itself off while the active tab is a chess.com or lichess game
or puzzle page (finished games included, since they share the URL). Use the site's Analysis or
Game Review page for finished games. The rules are in `js/live-guard.js`.

## Scanning a screenshot

Click **Scan a screenshot…**, paste an image (<kbd>Ctrl</kbd>+<kbd>V</kbd>), or drop one on the page.
On Windows, <kbd>Win</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> copies a screen region to the clipboard.
On a Chromebook, screenshots are copied to the clipboard automatically.

The review dialog shows what was detected. Fix any wrong squares, check whose move it is, then
click **Analyze position**. Every confirmed scan teaches the scanner the piece shapes you used
(stored in this browser only), so repeat scans of the same style get more accurate.

**How it works** (no machine learning libraries, all plain JS):
1. `js/vision/detect.js` finds the 8x8 grid: columns/rows where brightness alternates light/dark
   are scored, the best 9 evenly spaced lines win, and candidates are ranked by how well the
   squares alternate in colour.
2. `js/vision/features.js` removes each square's background, strips coordinate labels (they're
   drawn in the other square's colour, in corners against the board edge) and slivers of
   neighbouring squares, fills the piece into a solid silhouette and scales it to 24x24.
3. `js/vision/scan.js` matches silhouettes against reference shapes (k-nearest neighbours) from 12
   bundled lichess piece sets plus your learned ones, decides white/black per board, guesses the
   orientation, and applies chess rules (one king per side, no pawns on the back rank).

**Accuracy test:** open <http://localhost:8123/test.html>. It renders synthetic screenshots for
each piece set *with that set removed from the references*, so it measures unseen styles. Add
`?learn` to also measure accuracy after confirming two scans. Results at the time of writing
(120 screenshots): 100% boards found, 98.6% squares correct, 59% boards fully correct, 100%
orientation, about 0.15 s per scan.

**Real screenshots:** `test.html?real` scans the files listed in `samples/truth.json` and
`samples/private/truth.json` (git-ignored, for screenshots of other sites) and reports wrong
squares. On 10 chess.com boards (green and wood themes, labels on, some flipped) plus one app
screenshot: 99.9% squares, 10/11 boards fully correct (was 96.9% and 1/10 before label and
texture handling).

For development, `python serve.py` serves on port 8123 without browser caching, so edited
modules are picked up on reload.

## Layout

| Path | What |
|---|---|
| `index.html`, `style.css` | Page and styles |
| `js/app.js` | App state, controls, rendering of engine lines and eval bar |
| `js/board.js` | Click-to-move board with best-move arrows |
| `js/engine.js` | Stockfish Web Worker wrapper (UCI, MultiPV, scores from White's view) |
| `js/scan-ui.js` | Scan review dialog (outline redraw, piece editing, side to move, castling) |
| `manifest.json`, `extension/`, `js/extension.js` | Chrome side panel extension (tab capture) |
| `js/live-guard.js` | Pages where the extension switches itself off |
| `js/vision/` | Board detection, square features, templates, scan pipeline, test harness |
| `test.html` | Scanner accuracy test page |
| `samples/` | Example screenshots |
| `vendor/` | Stockfish 10 (WASM + asm.js fallback, GPLv3), chess.js 1.0.0, piece sets (see `vendor/pieces/LICENSES.md`) |

## Roadmap

1. ✅ Engine + board + FEN input
2. ✅ Screenshot → board detection → piece recognition → FEN, with a review/edit step
3. Import your finished chess.com games via the public API for review
4. Possible upgrade: a small trained neural network if template matching isn't accurate enough on real screenshots
