import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  computeViewport,
  formatCell,
  isNumericColumn,
  moveCell,
  scrollGeometry,
  scrollTopToReveal,
  type Cell,
  type Dataset,
  type SortDirection,
} from "@tessera/grid";

export type SortState = { col: number; direction: SortDirection } | null;

type GridProps = {
  dataset: Dataset;
  /** Display position → stored row. Null means the stored order. */
  order: Uint32Array | null;
  sort: SortState;
  /** Column currently being sorted in the worker, if any. */
  pendingSortCol: number | null;
  onSort: (col: number) => void;
};

const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 40;
/** Rows are positioned relative to an anchor that only moves every ANCHOR_ROWS rows, so most rows keep identical props while scrolling and React skips them. */
const ANCHOR_ROWS = 64;
const OVERSCAN = 6;

const STATUS_COLOR: Record<string, string> = {
  Settled: "bg-emerald-500",
  Pending: "bg-amber-400",
  Returned: "bg-slate-400",
  Flagged: "bg-rose-500",
};

export function Grid({ dataset, order, sort, pendingSortCol, onSort }: GridProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const idPrefix = useId();
  const [scrollTop, setScrollTop] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Row 0 is the header; data rows are 1-based in grid coordinates.
  const [active, setActive] = useState<Cell>({ row: 1, col: 0 });

  const { rowCount, columns } = dataset;
  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = 0;
    for (const def of columns) {
      out.push(x);
      x += def.width;
    }
    out.push(x);
    return out;
  }, [columns]);
  const totalWidth = lefts[lefts.length - 1]!;

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A new dataset starts at the top with the first cell active.
  useEffect(() => {
    const el = scrollRef.current!;
    el.scrollTop = 0;
    setScrollTop(0);
    setActive((cell) => ({ row: Math.min(cell.row, rowCount), col: cell.col }));
  }, [dataset, rowCount]);

  const viewportHeight = Math.max(0, size.height - HEADER_HEIGHT);
  // Header and row backgrounds span the whole grid even when the columns are narrower.
  const layerWidth = Math.max(totalWidth, size.width);
  const scrollInput = { rowCount, rowHeight: ROW_HEIGHT, viewportHeight };
  const geometry = scrollGeometry(scrollInput);
  const viewport = computeViewport({ ...scrollInput, scrollTop, overscan: OVERSCAN });
  // Rows are keyed by slot (row number modulo the largest possible window), not by row
  // number. The window never holds more rows than `slots`, so its keys are always a
  // subset of the same set, and when it moves React rewrites the text of existing row
  // elements instead of destroying and creating DOM nodes.
  const slots = Math.ceil(viewportHeight / ROW_HEIGHT) + 1 + 2 * OVERSCAN;
  const pageRows = Math.max(1, Math.floor(viewportHeight / ROW_HEIGHT) - 1);

  const anchor = Math.floor(viewport.first / ANCHOR_ROWS) * ANCHOR_ROWS;
  const layerOffset = HEADER_HEIGHT + anchor * ROW_HEIGHT - viewport.realTop;

  // Render the visible window, plus the active row wherever it is, so
  // aria-activedescendant always points at an element that exists.
  const rows: number[] = [];
  for (let v = viewport.first; v < viewport.last; v++) rows.push(v);
  const activeView = active.row - 1;
  if (activeView >= 0 && activeView < rowCount && (activeView < viewport.first || activeView >= viewport.last)) rows.push(activeView);

  const cellId = (cell: Cell) => (cell.row === 0 ? `${idPrefix}-h${cell.col}` : `${idPrefix}-r${cell.row - 1}-c${cell.col}`);

  const reveal = (cell: Cell) => {
    const el = scrollRef.current!;
    if (cell.row === 0) {
      // The header is always on screen; moving to it (Ctrl+Home, Ctrl+Up) also returns to the first rows.
      el.scrollTop = 0;
    } else {
      const next = scrollTopToReveal({ ...scrollInput, scrollTop: el.scrollTop, row: cell.row - 1 });
      if (next !== el.scrollTop) el.scrollTop = next;
    }
    const left = lefts[cell.col]!;
    const right = lefts[cell.col + 1]!;
    if (left < el.scrollLeft) el.scrollLeft = left;
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (active.row === 0 && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      onSort(active.col);
      return;
    }
    const next = moveCell(active, event, { rowCount: rowCount + 1, colCount: columns.length, pageRows });
    if (!next) return;
    event.preventDefault();
    setActive(next);
    reveal(next);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-row]");
    if (!target) return;
    const cell = { row: Number(target.dataset.row), col: Number(target.dataset.col) };
    setActive(cell);
    if (cell.row === 0) onSort(cell.col);
  };

  const ariaSort = (col: number) =>
    sort?.col === col ? (sort.direction === "asc" ? "ascending" : "descending") : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        ref={scrollRef}
        role="grid"
        tabIndex={0}
        aria-label={`Payments, ${rowCount.toLocaleString("en-US")} rows`}
        aria-rowcount={rowCount + 1}
        aria-colcount={columns.length}
        aria-activedescendant={cellId(active)}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className="relative min-h-0 flex-1 overflow-auto overscroll-contain rounded-xl border border-slate-200 bg-white outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      >
        {/* The visible layer sticks to the top; the spacer below it supplies the scroll range. */}
        <div role="presentation" className="sticky top-0 overflow-hidden" style={{ height: size.height, width: layerWidth, contain: "strict" }}>
          <div
            role="row"
            aria-rowindex={1}
            className="absolute top-0 left-0 z-10 flex border-b border-slate-200 bg-slate-50/95 backdrop-blur"
            style={{ height: HEADER_HEIGHT, width: layerWidth }}
          >
            {columns.map((def, col) => {
              const isActive = active.row === 0 && active.col === col;
              const direction = sort?.col === col ? sort.direction : null;
              return (
                <div
                  key={def.key}
                  id={cellId({ row: 0, col })}
                  role="columnheader"
                  aria-colindex={col + 1}
                  aria-sort={ariaSort(col)}
                  data-row={0}
                  data-col={col}
                  className={`flex shrink-0 cursor-pointer select-none items-center gap-1 px-3 text-xs font-semibold uppercase tracking-wide text-slate-600 hover:bg-slate-100 ${
                    isNumericColumn(def) ? "justify-end" : ""
                  } ${isActive ? "outline-2 -outline-offset-2 outline-indigo-500" : ""}`}
                  style={{ width: def.width }}
                >
                  {def.title}
                  <span aria-hidden className="w-3 text-indigo-600">
                    {pendingSortCol === col ? <Spinner /> : direction === "asc" ? "↑" : direction === "desc" ? "↓" : ""}
                  </span>
                </div>
              );
            })}
          </div>

          <div role="presentation" className="absolute left-0 top-0 will-change-transform" style={{ transform: `translateY(${layerOffset}px)` }}>
            {rows.map((v, i) => (
              <Row
                key={i < viewport.last - viewport.first ? v % slots : "active"}
                view={v}
                stored={order ? order[v]! : v}
                top={(v - anchor) * ROW_HEIGHT}
                activeCol={activeView === v ? active.col : -1}
                dataset={dataset}
                width={layerWidth}
                idPrefix={idPrefix}
              />
            ))}
          </div>
        </div>
        <div aria-hidden style={{ height: Math.max(0, geometry.scrollHeight - viewportHeight), width: 1 }} />
      </div>

      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 px-1 font-mono text-xs text-slate-500">
        <span>
          {active.row === 0
            ? `Header · ${columns[active.col]?.title}`
            : `Row ${active.row.toLocaleString("en-US")} of ${rowCount.toLocaleString("en-US")} · ${columns[active.col]?.title}`}
        </span>
        <span>{rows.length} rows in the DOM</span>
        {geometry.ratio > 1 && <span>scroll mapped {geometry.ratio.toFixed(2)}:1 (browser height cap)</span>}
      </p>
    </div>
  );
}

type RowProps = {
  view: number;
  stored: number;
  top: number;
  activeCol: number;
  dataset: Dataset;
  width: number;
  idPrefix: string;
};

const Row = memo(function Row({ view, stored, top, activeCol, dataset, width, idPrefix }: RowProps) {
  return (
    <div
      role="row"
      aria-rowindex={view + 2}
      className={`absolute left-0 flex border-b border-slate-100 text-sm ${view % 2 ? "bg-slate-50/60" : "bg-white"}`}
      style={{ top, height: ROW_HEIGHT, width }}
    >
      {dataset.columns.map((def, col) => {
        const text = formatCell(dataset, col, stored);
        return (
          <div
            key={def.key}
            id={`${idPrefix}-r${view}-c${col}`}
            role="gridcell"
            aria-colindex={col + 1}
            data-row={view + 1}
            data-col={col}
            className={`flex shrink-0 items-center gap-2 truncate px-3 text-slate-800 ${
              isNumericColumn(def) ? "justify-end tabular-nums" : ""
            } ${def.format === "id" || def.format === "date" ? "font-mono text-[13px] text-slate-600" : ""} ${
              activeCol === col ? "bg-indigo-50 outline-2 -outline-offset-2 outline-indigo-500" : ""
            }`}
            style={{ width: def.width }}
          >
            {def.key === "status" && <span aria-hidden className={`size-2 rounded-full ${STATUS_COLOR[text] ?? "bg-slate-300"}`} />}
            {text}
          </div>
        );
      })}
    </div>
  );
});

function Spinner() {
  return <span className="inline-block size-3 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />;
}
