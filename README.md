# Tessera

A million-row data grid in the browser that you edit like a spreadsheet, built to stay smooth, keyboard-friendly and screen-reader friendly at that size. Real-time multi-user editing is next on the roadmap.

> Work in progress. The grid and editing are in place; formulas and collaboration are coming.

## What works today

- **1,000,000 rows, about 27 in the DOM.** Only the rows on screen (plus a few above and below) exist as elements. Row elements are reused as the window moves, so scrolling rewrites text instead of creating and destroying nodes.
- **Past the browser height limit.** A million 32 px rows need 32 million pixels, more than browsers allow for one element. Tessera caps the scroll area at 8 million pixels and maps the scrollbar onto the full content (4:1 at a million rows); at smaller sizes scrolling is native.
- **Sorting off the main thread.** Clicking a header (or pressing Enter on it) copies just that column to a Web Worker and transfers the resulting row order back. Text columns use a linear-time counting sort; numbers use a stable comparison sort. The page keeps scrolling while it runs.
- **Keyboard and screen readers.** Follows the WAI-ARIA data grid pattern: one tab stop, `aria-activedescendant`, `aria-rowcount`/`aria-rowindex` for the full million, `aria-sort` on the sorted header. Arrows, Page Up/Down, Home/End, Ctrl+Home/End (Cmd on macOS). The active row stays in the DOM even when scrolled away, so assistive tech never points at a missing element.
- **Columnar, typed storage.** Each numeric column is one `Float64Array`; repeated text is dictionary-encoded into `Uint16Array` codes. A million rows take about 56 MB and no per-row objects.
- **Spreadsheet-style editing.** Type to replace a cell, or Enter / F2 / double-click to edit it; Enter and Tab save and move, Escape cancels. Every column validates what it accepts (dates, money, whole numbers with limits, fixed lists) and explains a rejected value in place, announced to screen readers too.
- **Selection, copy, cut and paste.** Shift+arrows, Shift+click, drag, Ctrl+A. The clipboard speaks tab-separated text, so blocks copy to and from Excel and Google Sheets; one value pasted over a selection fills it. Invalid or read-only cells in a paste are skipped and reported, not silently dropped.
- **Undo and redo as transactions.** A paste of thousands of cells, a clear or a cut is one step. Undo jumps to the cell it changed, even when the grid is sorted.
- **Edits are a layer, not a rewrite.** Changes live in a small edit store over the generated data (which stays identical for everyone), so they're cheap to count, undo, sort by, and later share between collaborators. Setting a cell back to its original value removes the edit.
- **Live FPS meter** and timings for data generation and sorting, so the numbers are visible, not claimed.

The data is a fictional payments ledger generated from a fixed seed, so every visitor (and, later, every collaborator) sees the same rows.

## Measured so far

Headless Microsoft Edge, 1440 × 900, software rendering (no GPU), production build. Main-thread time comes from the browser's own counters (script + style + layout + paint per frame).

| Scenario | Result |
| --- | --- |
| Generate 1,000,000 rows | about 80 ms |
| Sort 1,000,000 amounts (worker) | 300–850 ms depending on machine load; the page stays responsive |
| Wheel-style scrolling, 100 px per frame | 60 FPS, about 5.4 ms of main-thread work per frame |
| Scrollbar drag, about 2,800 rows per frame | 60 FPS, about 7.5 ms per frame; 50–55 FPS on a busier day |

The worst case is a fast scrollbar drag, where every visible row shows new data every frame. Adding editing changed none of these numbers measurably (same machine, same session, before and after).

## Project layout

```
packages/grid   framework-free engine (unit-tested): dataset, value parsing, edit store and
                undo history, selection ranges, clipboard TSV, scroll math, keyboard moves, sorting
apps/web        React 19 demo: the grid and cell editor, the sort worker, the FPS meter
```

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # engine unit tests
npm run typecheck
npm run build
```

## Roadmap

1. ~~Cell editing, undo/redo, copy and paste (including from Excel)~~ Done
2. Formulas computed in a worker
3. Real-time multi-user editing with Yjs: live cursors and selections, offline edits that merge on reconnect, per-user undo
4. End-to-end and accessibility tests (Playwright, axe)
5. Faster numeric sort (radix) and the 60 FPS scrollbar-drag case

## License

MIT
