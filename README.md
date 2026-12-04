# Tessera

A million-row data grid in the browser, built to stay smooth, keyboard-friendly and screen-reader friendly at that size. Real-time multi-user editing is next on the roadmap.

> Work in progress. The grid itself is in place; editing and collaboration are coming.

## What works today

- **1,000,000 rows, about 27 in the DOM.** Only the rows on screen (plus a few above and below) exist as elements. Row elements are reused as the window moves, so scrolling rewrites text instead of creating and destroying nodes.
- **Past the browser height limit.** A million 32 px rows need 32 million pixels, more than browsers allow for one element. Tessera caps the scroll area at 8 million pixels and maps the scrollbar onto the full content (4:1 at a million rows); at smaller sizes scrolling is native.
- **Sorting off the main thread.** Clicking a header (or pressing Enter on it) copies just that column to a Web Worker and transfers the resulting row order back. Text columns use a linear-time counting sort; numbers use a stable comparison sort. The page keeps scrolling while it runs.
- **Keyboard and screen readers.** Follows the WAI-ARIA data grid pattern: one tab stop, `aria-activedescendant`, `aria-rowcount`/`aria-rowindex` for the full million, `aria-sort` on the sorted header. Arrows, Page Up/Down, Home/End, Ctrl+Home/End (Cmd on macOS). The active row stays in the DOM even when scrolled away, so assistive tech never points at a missing element.
- **Columnar, typed storage.** Each numeric column is one `Float64Array`; repeated text is dictionary-encoded into `Uint16Array` codes. A million rows take about 56 MB and no per-row objects.
- **Live FPS meter** and timings for data generation and sorting, so the numbers are visible, not claimed.

The data is a fictional payments ledger generated from a fixed seed, so every visitor (and, later, every collaborator) sees the same rows.

## Measured so far

Headless Microsoft Edge, 1440 × 900, software rendering (no GPU), production build:

| Scenario | Result |
| --- | --- |
| Generate 1,000,000 rows | about 80 ms |
| Sort 1,000,000 amounts (worker) | about 650–850 ms, page stays responsive |
| Wheel-style scrolling, 100 px per frame | about 60 FPS |
| Scrollbar drag, about 2,800 rows per frame | about 50–55 FPS |

The worst case is a fast scrollbar drag, where every visible row shows new data every frame. Making that hold 60 FPS without a GPU is on the list.

## Project layout

```
packages/grid   framework-free engine: dataset, scroll math, keyboard moves, sorting (unit-tested)
apps/web        React 19 demo: the grid component, the sort worker, the FPS meter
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

1. Cell editing, undo/redo, copy and paste (including from Excel)
2. Formulas computed in a worker
3. Real-time multi-user editing with Yjs: live cursors and selections, offline edits that merge on reconnect, per-user undo
4. End-to-end and accessibility tests (Playwright, axe)
5. Faster numeric sort (radix) and the 60 FPS scrollbar-drag case

## License

MIT
