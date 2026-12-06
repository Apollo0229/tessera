import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { EditStore, generateDataset, History } from "@tessera/grid";
import { Grid, type GridHandle, type SortState } from "./grid/Grid.tsx";
import { FpsMeter } from "./perf/FpsMeter.tsx";
import { sortColumn } from "./sort/sortClient.ts";

const SIZES = [10_000, 100_000, 1_000_000] as const;
const short = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${n / 1_000}K`);

export function App() {
  const [rowCount, setRowCount] = useState<number>(1_000_000);
  const { dataset, generatedMs } = useMemo(() => {
    const started = performance.now();
    const dataset = generateDataset(rowCount);
    return { dataset, generatedMs: performance.now() - started };
  }, [rowCount]);
  // Edits belong to one dataset; a new row count starts with a clean slate.
  const { edits, history } = useMemo(() => {
    const edits = new EditStore(dataset);
    return { edits, history: new History(edits) };
  }, [dataset]);
  useSyncExternalStore(edits.subscribe, () => edits.version);
  const grid = useRef<GridHandle>(null);

  const [sort, setSort] = useState<SortState>(null);
  const [order, setOrder] = useState<Uint32Array | null>(null);
  const [pendingSortCol, setPendingSortCol] = useState<number | null>(null);
  const [sortedMs, setSortedMs] = useState<number | null>(null);
  // Only the latest request may apply; a slow sort finishing late is ignored.
  const latest = useRef(0);
  // The sort most recently asked for, which may still be running. Header clicks
  // cycle from this, so quick repeated clicks don't repeat the same step.
  const requested = useRef<SortState>(null);

  const changeSize = (n: number) => {
    if (n !== rowCount && edits.size > 0 && !window.confirm(`Switching size discards your ${edits.size} edited cells. Continue?`)) return;
    latest.current++;
    requested.current = null;
    setRowCount(n);
    setSort(null);
    setOrder(null);
    setPendingSortCol(null);
    setSortedMs(null);
  };

  const onSort = (col: number) => {
    // Cycle: ascending → descending → original order.
    const current = requested.current;
    const direction = current?.col !== col ? "asc" : current.direction === "asc" ? "desc" : null;
    requested.current = direction ? { col, direction } : null;
    const request = ++latest.current;
    if (!direction) {
      setSort(null);
      setOrder(null);
      setPendingSortCol(null);
      return;
    }
    setPendingSortCol(col);
    void sortColumn(edits, col, direction).then(({ order, ms }) => {
      if (request !== latest.current) return;
      setOrder(order);
      setSort({ col, direction });
      setSortedMs(ms);
      setPendingSortCol(null);
    });
  };

  const discard = () => {
    if (!window.confirm(`Discard all ${edits.size} edited cells? This can't be undone.`)) return;
    history.clear();
    edits.clear();
  };

  return (
    <div className="flex h-dvh flex-col gap-4 bg-slate-100 p-4 text-slate-900 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Logo /> Tessera
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            A million-row data grid in the browser. Edit, select, copy and paste like a spreadsheet, with smooth scrolling and
            full keyboard and screen-reader support.
          </p>
        </div>
        <FpsMeter />
      </header>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <div role="group" aria-label="Number of rows" className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
          {SIZES.map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={rowCount === n}
              onClick={() => changeSize(n)}
              className={`rounded-md px-3 py-1 font-medium transition-colors ${
                rowCount === n ? "bg-indigo-600 text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {short(n)} rows
            </button>
          ))}
        </div>

        <div role="group" aria-label="Edit history" className="inline-flex gap-1">
          <ToolButton onClick={() => grid.current?.undo()} disabled={!history.undoLabel} title={history.undoLabel ? `Undo ${history.undoLabel} (Ctrl+Z)` : "Nothing to undo"}>
            ↶ Undo
          </ToolButton>
          <ToolButton onClick={() => grid.current?.redo()} disabled={!history.redoLabel} title={history.redoLabel ? `Redo ${history.redoLabel} (Ctrl+Y)` : "Nothing to redo"}>
            ↷ Redo
          </ToolButton>
          <ToolButton onClick={discard} disabled={edits.size === 0} title="Put every cell back to its generated value">
            Discard edits
          </ToolButton>
        </div>

        <Stat label="Edited cells" value={edits.size.toLocaleString("en-US")} />
        <Stat label="Generated" value={`${Math.round(generatedMs)} ms`} />
        <Stat label="Last sort (Web Worker)" value={sortedMs === null ? "—" : `${Math.round(sortedMs)} ms`} />
      </div>

      <main className="min-h-0 flex-1">
        <Grid
          ref={grid}
          dataset={dataset}
          edits={edits}
          history={history}
          order={order}
          sort={sort}
          pendingSortCol={pendingSortCol}
          onSort={onSort}
        />
      </main>

      <details className="text-xs text-slate-500">
        <summary className="cursor-pointer select-none font-medium text-slate-600">Keyboard shortcuts</summary>
        <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
          <dt className="font-mono">Arrows, Page Up/Down, Home/End, Ctrl+Home/End</dt>
          <dd>Move</dd>
          <dt className="font-mono">Shift + any move, Shift+click, drag</dt>
          <dd>Select a range</dd>
          <dt className="font-mono">Type, Enter, F2, double-click</dt>
          <dd>Edit (Enter/Tab saves and moves, Escape cancels)</dd>
          <dt className="font-mono">Ctrl+C, Ctrl+X, Ctrl+V</dt>
          <dd>Copy, cut, paste (works with Excel and Google Sheets)</dd>
          <dt className="font-mono">Delete, Backspace</dt>
          <dd>Clear the selection</dd>
          <dt className="font-mono">Ctrl+Z, Ctrl+Y</dt>
          <dd>Undo, redo</dd>
          <dt className="font-mono">Ctrl+A</dt>
          <dd>Select all</dd>
          <dt className="font-mono">Enter on a header</dt>
          <dd>Sort</dd>
        </dl>
      </details>
    </div>
  );
}

function ToolButton({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <span className="text-xs text-slate-500">
      {label} <span className="font-mono font-semibold text-slate-800">{value}</span>
    </span>
  );
}

function Logo() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-7">
      <rect x="2" y="2" width="9" height="9" rx="2" className="fill-indigo-600" />
      <rect x="13" y="2" width="9" height="9" rx="2" className="fill-indigo-300" />
      <rect x="2" y="13" width="9" height="9" rx="2" className="fill-indigo-400" />
      <rect x="13" y="13" width="9" height="9" rx="2" className="fill-indigo-600" />
    </svg>
  );
}
