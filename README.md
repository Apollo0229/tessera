# Tessera

A million-row data grid in the browser that you edit like a spreadsheet, with formulas computed in a background thread and real-time editing together, built to stay smooth, keyboard-friendly and screen-reader friendly at that size.

**[Live demo](https://apollo0229.github.io/tessera/)** · open it in two tabs side by side to edit together.

![Tessera: a million-row payments grid with a filled-down formula, a selection, and another person's cursor and "editing" tag](docs/screenshot.png)

Things to try: type `=SUM(F:F)` in a cell, click a header to sort a million rows, select a range and press Ctrl+D, drag the scrollbar from top to bottom, or switch one tab Offline, edit in both, and switch it back.

## What it does

- **1,000,000 rows, about 27 in the DOM.** Only the rows on screen (plus a few above and below) exist as elements. Row elements are reused as the window moves, so scrolling rewrites text instead of creating and destroying nodes.
- **Past the browser height limit.** A million 32 px rows need 32 million pixels, more than browsers allow for one element. Tessera caps the scroll area at 8 million pixels and maps the scrollbar onto the full content (4:1 at a million rows); at smaller sizes scrolling is native.
- **Sorting off the main thread.** Clicking a header (or pressing Enter on it) copies just that column to a Web Worker and transfers the resulting row order back. Text columns use a linear-time counting sort; numbers use a stable LSD radix sort on the bits of each float (four 16-bit passes, skipping passes where every row has the same digit). The page keeps scrolling while it runs.
- **Keyboard and screen readers.** Follows the WAI-ARIA data grid pattern: one tab stop, `aria-activedescendant`, `aria-rowcount`/`aria-rowindex` for the full million, `aria-sort` on the sorted header. Arrows, Page Up/Down, Home/End, Ctrl+Home/End (Cmd on macOS). The active row stays in the DOM even when scrolled away, so assistive tech never points at a missing element.
- **Columnar, typed storage.** Each numeric column is one `Float64Array`; repeated text is dictionary-encoded into `Uint16Array` codes. A million rows take about 56 MB and no per-row objects.
- **Spreadsheet-style editing.** Type to replace a cell, or Enter / F2 / double-click to edit it; Enter and Tab save and move, Escape cancels. Every column validates what it accepts (dates, money, whole numbers with limits, fixed lists) and explains a rejected value in place, announced to screen readers too.
- **Selection, copy, cut and paste.** Shift+arrows, Shift+click, drag, Ctrl+A. The clipboard speaks tab-separated text, so blocks copy to and from Excel and Google Sheets; one value pasted over a selection fills it. Invalid or read-only cells in a paste are skipped and reported, not silently dropped.
- **Undo and redo as transactions.** A paste of thousands of cells, a clear or a cut is one step. Undo jumps to the cell it changed, even when the grid is sorted.
- **Edits are a layer, not a rewrite.** Changes live in a small edit store over the generated data (which stays identical for everyone), so they're cheap to count, undo, sort by, and later share between collaborators. Setting a cell back to its original value removes the edit.
- **Formulas, computed off the main thread.** Start a cell with `=`: arithmetic, comparisons, `&`, and 25 functions (`SUM`, `AVERAGE`, `COUNTIF`, `SUMIF`, `IF`, `IFERROR`, `ROUND`, `DATE`, …), with cell references (`F12`, `$F$1`), ranges (`F1:F100`) and whole columns (`F:F`). A hand-written tokenizer and recursive-descent parser explain mistakes in words ("There's no function called SUMM") right in the cell editor.
- **Incremental recalculation.** The engine runs in a Web Worker with its own copy of the sheet, edits and results written into typed columns, so `=SUM(F:F)` over a million rows is one tight loop. A change recalculates only the formulas that read it, directly or through a range (found by binary search), in dependency order; loops show `#CYCLE!` instead of hanging, and errors such as `#DIV/0!` propagate as in Excel.
- **References follow payments, not screen rows.** Row numbers in formulas are payment numbers (`F12` is the amount of PAY-0000012), so sorting never changes what a formula means. Ctrl+D fills down, and copy/paste inside the grid keeps formulas, moving relative references as a spreadsheet does. A formula bar shows the active cell's address and formula.
- **Editing together, live.** Open the sheet in another tab and both edit at once: edits, formulas, cursors and selections appear in each other's view as they happen, with a colored ring and name tag per person. Click someone in the presence bar to jump to their cell; arrivals and departures are announced to screen readers. Cursors are shared in record positions, so they land on the right payment even when each person has sorted differently.
- **Conflict-free merging (Yjs CRDT).** The edit layer is a shared Yjs map that the grid's edit store stays bound to. Two people changing the same cell end up with the same value on every screen; edits made while offline (there's an Online/Offline switch) merge on reconnect, in both directions. IndexedDB keeps the sheet in the browser, so offline work survives a reload.
- **Told when you clash.** If someone else has an editor open on your cell, a note says so. If they save first, the note shows their value: Enter replaces it with yours, Escape keeps theirs. Nothing is overwritten silently.
- **Undo that only undoes you.** Each person's history holds only their own actions, and undo never overwrites a cell someone else has changed since; it keeps their value and says so ("Kept 1 cell someone else changed since").
- **No server needed in one browser.** Tabs sync directly over a BroadcastChannel, which is why the static demo collaborates. Different browsers or machines sync through the small server in `apps/server` (the standard y-websocket protocol on Yjs 13); point the app at it with `?sync=ws://host:1234` or `VITE_SYNC_URL`.
- **Tested in a real browser.** 24 Playwright tests drive the built app the way a person would (keyboard, mouse, clipboard, several tabs at once), and axe scans each state for WCAG 2.2 AA problems. They run in CI on every pull request, next to 126 unit tests.
- **Small first load.** Yjs and the collaboration providers load after the grid's first paint; the sync-server client loads only when a server is configured.
- **Live FPS meter** and timings for data generation and sorting, so the numbers are visible, not claimed.

The data is a fictional payments ledger generated from a fixed seed, so every visitor and every collaborator sees the same rows; only the edits are shared.

## Measured so far

Headless Microsoft Edge, 1440 × 900, software rendering (no GPU), production build. Main-thread time comes from the browser's own counters (script + style + layout + paint per frame).

| Scenario | Result |
| --- | --- |
| Generate 1,000,000 rows | about 80 ms |
| Sort 1,000,000 amounts (worker) | about 40 ms in the worker, 95 ms from click to sorted; no frame over 17 ms meanwhile (was 300–850 ms with a comparison sort) |
| Main bundle | 269 KB, 87 KB gzipped (collaboration loads separately: 87 KB, 26 KB gzipped) |
| Wheel-style scrolling, 100 px per frame | 60 FPS, about 5.4 ms of main-thread work per frame |
| Scrollbar drag, about 2,800 rows per frame | 60 FPS, about 7.5 ms per frame; 50–55 FPS on a busier day |
| `=SUM(F:F)`, `=COUNTIF(H:H, "Flagged")`, `=SUMIF(…)` over 1,000,000 rows (worker) | 3–11 ms each |
| Fill 99,999 formulas down a column (100K rows) | about 180 ms on the main thread, 330 ms in the worker |
| Edit a cell read by 99,999 filled formulas plus a `SUM` over them | under 1 ms (only the 2 affected formulas run) |

The worst case is a fast scrollbar drag, where every visible row shows new data every frame. Adding editing, then formulas, then collaboration changed none of the scrolling numbers measurably (each compared with the previous version on the same machine in the same session).

## Project layout

```
packages/grid   framework-free engine (unit-tested): dataset, value parsing, edit store and
                undo history, selection ranges, clipboard TSV, scroll math, keyboard moves, sorting,
                formula parser and incremental recalculation engine, Yjs binding, tab-to-tab sync,
                presence helpers
apps/web        React 19 demo: the grid, cell editor and formula bar, the sort and formula
                workers, the collaboration session and presence bar, the FPS meter;
                e2e/ holds the Playwright and axe browser tests
apps/server     optional sync server for collaborating across machines (Node, ws, Yjs)
```

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # engine and server tests
npm run build && npm run e2e -w @tessera/web   # browser tests (Playwright + axe)
npm run typecheck
npm run build
```

To edit together, open the same address in a second tab: tabs share a room (`#room=demo` by default; any `#room=name` makes a separate sheet). To collaborate across machines, run the sync server and point the app at it:

```bash
npm start -w @tessera/server              # ws://localhost:1234 (PORT and HOST to change)
# then open http://localhost:5173/?sync=ws://localhost:1234
```

The browser tests need a browser: run `npx playwright install chromium` once, or use one you have with `PW_CHANNEL=msedge` (or `chrome`).

## Known limits and next ideas

- The public demo has no sync server, so it collaborates between tabs of one browser. Run `apps/server` to edit across machines; it keeps rooms in memory only.
- Copying out of the grid copies values; formulas are kept only when pasting inside it.
- Formula references aren't highlighted on the grid while you type them.

## License

MIT
