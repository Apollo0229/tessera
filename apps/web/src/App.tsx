import { useMemo, useRef, useState } from "react";
import { generateDataset } from "@tessera/grid";
import { Grid, type SortState } from "./grid/Grid.tsx";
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

  const [sort, setSort] = useState<SortState>(null);
  const [order, setOrder] = useState<Uint32Array | null>(null);
  const [pendingSortCol, setPendingSortCol] = useState<number | null>(null);
  const [sortedMs, setSortedMs] = useState<number | null>(null);
  // Only the latest request may apply; a slow sort finishing late is ignored.
  const latest = useRef(0);

  const changeSize = (n: number) => {
    latest.current++;
    setRowCount(n);
    setSort(null);
    setOrder(null);
    setPendingSortCol(null);
    setSortedMs(null);
  };

  const onSort = (col: number) => {
    // Cycle: ascending → descending → original order.
    const direction = sort?.col !== col ? "asc" : sort.direction === "asc" ? "desc" : null;
    const request = ++latest.current;
    if (!direction) {
      setSort(null);
      setOrder(null);
      setPendingSortCol(null);
      return;
    }
    setPendingSortCol(col);
    void sortColumn(dataset, col, direction).then(({ order, ms }) => {
      if (request !== latest.current) return;
      setOrder(order);
      setSort({ col, direction });
      setSortedMs(ms);
      setPendingSortCol(null);
    });
  };

  return (
    <div className="flex h-dvh flex-col gap-4 bg-slate-100 p-4 text-slate-900 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Logo /> Tessera
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            A million-row data grid in the browser. Smooth scrolling, sorting off the main thread, and full keyboard and
            screen-reader support.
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
        <Stat label="Generated" value={`${Math.round(generatedMs)} ms`} />
        <Stat label="Last sort (Web Worker)" value={sortedMs === null ? "—" : `${Math.round(sortedMs)} ms`} />
        <span className="text-xs text-slate-500">
          Keys: arrows, Page Up/Down, Home/End, Ctrl+Home/End. Enter on a column header sorts.
        </span>
      </div>

      <main className="min-h-0 flex-1">
        <Grid dataset={dataset} order={order} sort={sort} pendingSortCol={pendingSortCol} onSort={onSort} />
      </main>
    </div>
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
