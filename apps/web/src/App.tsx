import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { EditStore, generateDataset, History, randomUser, type PeerUser, type Presence } from "@tessera/grid";
import { PresenceBar } from "./collab/PresenceBar.tsx";
import { roomFromLocation, serverFromLocation } from "./collab/location.ts";
import type { CollabSession, CollabSnapshot } from "./collab/session.ts";
import { Grid, type GridHandle, type SortState } from "./grid/Grid.tsx";
import { connectFormulas, type RecalcStats } from "./formulas/formulaClient.ts";
import { FpsMeter } from "./perf/FpsMeter.tsx";
import { sortColumn } from "./sort/sortClient.ts";

const SIZES = [10_000, 100_000, 1_000_000] as const;
const short = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${n / 1_000}K`);

/** A name per tab (sessionStorage, not localStorage), so two tabs side by side are two people. */
function tabUser(): PeerUser {
  try {
    const saved = JSON.parse(sessionStorage.getItem("tessera:user") ?? "null") as PeerUser | null;
    if (saved?.name && saved.color) return saved;
  } catch {
    // A broken saved value just means a new name.
  }
  const user = randomUser();
  sessionStorage.setItem("tessera:user", JSON.stringify(user));
  return user;
}

const OFFLINE_SNAPSHOT: CollabSnapshot = { online: false, restored: false, server: "off", peers: [] };
const noSubscribe = () => () => {};

export function App() {
  const [rowCount, setRowCount] = useState<number>(1_000_000);
  const { dataset, generatedMs } = useMemo(() => {
    const started = performance.now();
    const dataset = generateDataset(rowCount);
    return { dataset, generatedMs: performance.now() - started };
  }, [rowCount]);
  // Edits belong to one dataset. Each size is its own shared sheet, so switching keeps both.
  const { edits, history } = useMemo(() => {
    const edits = new EditStore(dataset);
    return { edits, history: new History(edits) };
  }, [dataset]);
  useSyncExternalStore(edits.subscribe, () => edits.version);
  const grid = useRef<GridHandle>(null);
  // One formula worker per dataset, kept in step with the edits.
  const [recalc, setRecalc] = useState<RecalcStats | null>(null);
  useEffect(() => {
    setRecalc(null);
    return connectFormulas(edits, setRecalc);
  }, [edits]);

  // Collaboration: one shared document per room and size, synced between tabs (and a server, if configured).
  const [user] = useState(tabUser);
  const [room] = useState(roomFromLocation);
  const [serverUrl] = useState(serverFromLocation);
  const [session, setSession] = useState<CollabSession | null>(null);
  useEffect(() => {
    // Loaded after the grid's first paint: Yjs and its providers stay out of the main bundle.
    let next: CollabSession | null = null;
    let cancelled = false;
    void import("./collab/session.ts").then(({ CollabSession }) => {
      if (cancelled) return;
      next = new CollabSession(edits, { room, user, serverUrl });
      setSession(next);
    });
    return () => {
      cancelled = true;
      next?.destroy();
      setSession(null);
    };
  }, [edits, room, user, serverUrl]);
  const collab = useSyncExternalStore(session?.subscribe ?? noSubscribe, () => session?.snapshot ?? OFFLINE_SNAPSHOT);
  const onPresence = useCallback((presence: Presence) => session?.setPresence(presence), [session]);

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
    const others = collab.peers.length ? " for everyone in this sheet" : "";
    if (!window.confirm(`Discard all ${edits.size.toLocaleString("en-US")} edited cells${others}? This can't be undone.`)) return;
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
            A million-row data grid in the browser. Edit, copy and paste like a spreadsheet, write formulas such as{" "}
            <code className="rounded bg-white px-1 font-mono text-[13px] text-slate-800">=SUM(F:F)</code> that recalculate in a
            background thread, and edit together in real time. Smooth scrolling, full keyboard and screen-reader support.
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
          <ToolButton onClick={discard} disabled={edits.size === 0} title="Put every cell back to its generated value, for everyone in this sheet">
            Discard edits
          </ToolButton>
        </div>

        <Stat label="Edited cells" value={edits.size.toLocaleString("en-US")} />
        <Stat label="Formulas" value={edits.formulaCount.toLocaleString("en-US")} />
        <Stat
          label="Last recalc (Web Worker)"
          value={
            recalc
              ? `${recalc.ms < 1 ? "<1" : Math.round(recalc.ms)} ms, ${recalc.evaluated.toLocaleString("en-US")} cell${recalc.evaluated === 1 ? "" : "s"}`
              : "—"
          }
        />
        <Stat label="Generated" value={`${Math.round(generatedMs)} ms`} />
        <Stat label="Last sort (Web Worker)" value={sortedMs === null ? "—" : `${Math.round(sortedMs)} ms`} />
      </div>

      <PresenceBar
        user={user}
        room={room}
        snapshot={collab}
        serverUrl={serverUrl}
        onToggleOnline={() => session?.setOnline(!collab.online)}
        onJump={(row, col) => grid.current?.goToCell(row, col)}
      />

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
          peers={collab.peers}
          onPresence={onPresence}
        />
      </main>

      <details className="text-xs text-slate-600">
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
          <dt className="font-mono">Ctrl+D</dt>
          <dd>Fill down from the top row of the selection (formulas adjust, as in Excel)</dd>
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

      <details className="-mt-2 text-xs text-slate-600">
        <summary className="cursor-pointer select-none font-medium text-slate-600">Formulas</summary>
        <div className="mt-2 space-y-2">
          <p>
            Start a cell with <span className="font-mono">=</span>. Columns are lettered A to J and a row number is the payment&apos;s
            number, so <span className="font-mono">F12</span> is the amount of PAY-0000012 wherever sorting puts it.{" "}
            <span className="font-mono">$F$1</span> stays fixed when a formula is filled or pasted; ranges look like{" "}
            <span className="font-mono">F1:F100</span> or <span className="font-mono">F:F</span> for a whole column.
          </p>
          <p>Try:</p>
          <ul className="grid gap-1 font-mono sm:grid-cols-2">
            <li>=SUM(F:F)</li>
            <li>=COUNTIF(H:H, &quot;Flagged&quot;)</li>
            <li>=SUMIF(H:H, &quot;Flagged&quot;, F:F)</li>
            <li>=ROUND(F1*0.029, 2) in Fee, then Ctrl+D</li>
            <li>=IF(I1&gt;80, &quot;Flagged&quot;, &quot;Settled&quot;) in Status</li>
            <li>=B1+30 in Date</li>
          </ul>
          <p className="font-mono">
            SUM AVERAGE MIN MAX COUNT COUNTA COUNTIF SUMIF AVERAGEIF IF IFERROR AND OR NOT ROUND ABS CONCAT LEN UPPER LOWER TRIM
            DATE YEAR MONTH DAY · + − * / ^ &amp; = &lt;&gt; &lt; &gt; &lt;= &gt;= %
          </p>
        </div>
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
    <span className="text-xs text-slate-600">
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
