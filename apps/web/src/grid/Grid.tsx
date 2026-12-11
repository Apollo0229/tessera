import {
  memo,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
} from "react";
import {
  cellAddress,
  columnLetter,
  computeViewport,
  entryText,
  formatValue,
  intervalsContain,
  isFormula,
  isFormulaText,
  isNumericColumn,
  moveCell,
  parseEntry,
  parseFormula,
  parseTsv,
  rangeBetween,
  rangeCols,
  rangeRows,
  rangeSize,
  scrollGeometry,
  scrollTopToReveal,
  selectionRows,
  shiftFormula,
  toTsv,
  type Cell,
  type CellChange,
  type CellRange,
  type Dataset,
  type EntryResult,
  type FormulaParse,
  type HistoryStep,
  type Presence,
  type EditStore,
  type History,
  type SortDirection,
  REMOTE,
} from "@tessera/grid";
import type { Peer } from "../collab/session.ts";
import { CellEditor } from "./CellEditor.tsx";

export type SortState = { col: number; direction: SortDirection } | null;

/** What the toolbar can ask the grid to do. */
export type GridHandle = {
  undo(): void;
  redo(): void;
  /** Moves to a cell given by stored row, e.g. to a collaborator's cursor. */
  goToCell(row: number, col: number): void;
};

type GridProps = {
  dataset: Dataset;
  edits: EditStore;
  history: History;
  /** Display position → stored row. Null means the stored order. */
  order: Uint32Array | null;
  sort: SortState;
  /** Column currently being sorted in the worker, if any. */
  pendingSortCol: number | null;
  onSort: (col: number) => void;
  /** Other people in the sheet, drawn as colored cursors and selections. */
  peers?: readonly Peer[];
  /** Called when this user's cursor, selection or editing changes, to share it. */
  onPresence?: (presence: Presence) => void;
  ref?: Ref<GridHandle>;
};

const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 40;
/** Rows are positioned relative to an anchor that only moves every ANCHOR_ROWS rows, so most rows keep identical props while scrolling and React skips them. */
const ANCHOR_ROWS = 64;
const OVERSCAN = 6;
/** Copy, paste and clear work on at most this many cells at once. */
const MAX_BULK_CELLS = 100_000;

const STATUS_COLOR: Record<string, string> = {
  Settled: "bg-emerald-500",
  Pending: "bg-amber-400",
  Returned: "bg-slate-400",
  Flagged: "bg-rose-500",
};

/** A selection is two corners; the active cell is normally the `focus` corner. Rows are grid rows (data starts at 1). */
type Selection = { anchor: Cell; focus: Cell };
/** `clash` is set when someone else changes the cell while it is being edited. */
type Editing = { row: number; col: number; text: string; error: string | null; clash: string | null };
/**
 * The formulas in the last copy or cut, by position in the copied block, with the
 * stored row and column each came from. The clipboard itself only carries text
 * (so it works with other apps); when that same text is pasted back here, the
 * formulas are pasted instead, with references moved as in a spreadsheet.
 */
type CopiedFormulas = { text: string; moved: boolean; formulas: Map<string, { formula: string; row: number; col: number }> };

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);
const count = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

export function Grid({ dataset, edits, history, order, sort, pendingSortCol, onSort, peers = NO_PEERS, onPresence, ref }: GridProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const idPrefix = useId();
  const editsVersion = useSyncExternalStore(edits.subscribe, () => edits.version);
  const [scrollTop, setScrollTop] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Row 0 is the header; data rows are 1-based in grid coordinates.
  const [active, setActive] = useState<Cell>({ row: 1, col: 0 });
  const [selection, setSelection] = useState<Selection | null>(null);
  const [editing, setEditingState] = useState<Editing | null>(null);
  // The editor's blur handler must see changes made earlier in the same event, so it reads a ref.
  const editingRef = useRef<Editing | null>(null);
  const setEditing = (next: Editing | null) => {
    editingRef.current = next;
    setEditingState(next);
  };
  const [message, setMessage] = useState({ text: "", n: 0 });
  const announce = (text: string) => setMessage((m) => ({ text, n: m.n + 1 }));
  const dragAnchor = useRef<Cell | null>(null);
  const copied = useRef<CopiedFormulas | null>(null);

  const { rowCount, columns } = dataset;
  const bounds = { rowCount, colCount: columns.length };
  const lastCol = columns.length - 1;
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
    setSelection(null);
    setEditing(null);
  }, [dataset, rowCount]);

  const viewportHeight = Math.max(0, size.height - HEADER_HEIGHT);
  const layerWidth = Math.max(totalWidth, size.width);
  const scrollInput = { rowCount, rowHeight: ROW_HEIGHT, viewportHeight };
  const geometry = scrollGeometry(scrollInput);
  const viewport = computeViewport({ ...scrollInput, scrollTop, overscan: OVERSCAN });
  const pageRows = Math.max(1, Math.floor(viewportHeight / ROW_HEIGHT) - 1);
  // Rows are keyed by slot (row number modulo the largest possible window), not by row
  // number. The window never holds more rows than `slots`, so its keys are always a
  // subset of the same set, and when it moves React rewrites the text of existing row
  // elements instead of destroying and creating DOM nodes.
  const slots = Math.ceil(viewportHeight / ROW_HEIGHT) + 1 + 2 * OVERSCAN;

  const anchor = Math.floor(viewport.first / ANCHOR_ROWS) * ANCHOR_ROWS;
  const layerOffset = HEADER_HEIGHT + anchor * ROW_HEIGHT - viewport.realTop;

  // Render the visible window, plus the active row wherever it is, so
  // aria-activedescendant always points at an element that exists.
  const rows: number[] = [];
  for (let v = viewport.first; v < viewport.last; v++) rows.push(v);
  const activeView = active.row - 1;
  if (activeView >= 0 && activeView < rowCount && (activeView < viewport.first || activeView >= viewport.last)) rows.push(activeView);

  // The selected rectangle, in grid rows. A lone active data cell counts as a 1×1 selection.
  const range: CellRange | null = selection
    ? rangeBetween(selection.anchor, selection.focus)
    : active.row > 0
      ? rangeBetween(active, active)
      : null;

  /** Stored row for a grid row (1-based). */
  const stored = (gridRow: number) => (order ? order[gridRow - 1]! : gridRow - 1);
  /** Grid row for a stored row, or 0 when it isn't shown. */
  const gridRowOf = (storedRow: number) => (order ? order.indexOf(storedRow) : storedRow) + 1;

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

  const goTo = (cell: Cell) => {
    setActive(cell);
    setSelection(null);
    reveal(cell);
  };

  // ── Editing ─────────────────────────────────────────────────────────────

  const startEdit = (cell: Cell, replaceWith?: string) => {
    if (cell.row === 0) return;
    const def = columns[cell.col]!;
    if (def.readOnly) {
      announce(`${def.title} can't be edited.`);
      return;
    }
    reveal(cell);
    setActive(cell);
    setSelection(null);
    const row = stored(cell.row);
    setEditing({ ...cell, text: replaceWith ?? entryText(def, edits.get(row, cell.col) ?? edits.read(row, cell.col)), error: null, clash: null });
  };

  // Someone else changing the cell being edited: say so, and let Enter (yours) or Escape (theirs) decide.
  const editingCell = editing ? `${stored(editing.row)}:${editing.col}` : null;
  useEffect(() => {
    if (!editingCell) return;
    const [row, col] = editingCell.split(":").map(Number) as [number, number];
    return edits.subscribeChanges((changes, origin) => {
      if (origin !== REMOTE || (changes && !changes.some((c) => c.row === row && c.col === col))) return;
      const current = editingRef.current;
      if (!current) return;
      const def = columns[col]!;
      const input = edits.get(row, col);
      const theirs = input !== undefined && isFormula(input) ? input.formula : formatValue(def, edits.read(row, col)) || "empty";
      const clash = `Someone else changed this cell to ${theirs}. Enter replaces it with yours; Escape keeps theirs.`;
      setEditing({ ...current, clash });
      announce(clash);
    });
  }, [editingCell, edits, columns]);

  const focusGrid = () => scrollRef.current?.focus({ preventScroll: true });

  /** Saves the editor's text. Returns false (and keeps the editor open) when the text isn't valid. */
  const commitEdit = (move?: { rows: number; cols: number }) => {
    const current = editingRef.current;
    if (!current) return true;
    const def = columns[current.col]!;
    const parsed = parseEntry(def, current.text, bounds);
    if (!parsed.ok) {
      setEditing({ ...current, error: parsed.error });
      announce(parsed.error);
      return false;
    }
    const { input } = parsed;
    const done = history.commit(`edit ${def.title} in row ${current.row.toLocaleString("en-US")}`, [
      { row: stored(current.row), col: current.col, value: input },
    ]);
    setEditing(null);
    focusGrid();
    if (done) announce(`${def.title} set to ${isFormula(input) ? `formula ${input.formula}` : formatValue(def, input) || "empty"}.`);
    if (move) goTo({ row: clamp(current.row + move.rows, 1, rowCount), col: clamp(current.col + move.cols, 0, lastCol) });
    return true;
  };

  const cancelEdit = () => {
    setEditing(null);
    focusGrid();
  };

  // Clicking away saves; text that can't be saved is dropped rather than trapping focus.
  const onEditorBlur = () => {
    const current = editingRef.current;
    if (!current || commitEdit()) return;
    setEditing(null);
    announce(`Discarded “${current.text}”: not a valid ${columns[current.col]!.title}.`);
  };

  // ── Bulk operations ─────────────────────────────────────────────────────

  const clearRange = (target: CellRange, verb: "clear" | "cut"): boolean => {
    if (rangeSize(target) > MAX_BULK_CELLS) {
      announce(`Select at most ${MAX_BULK_CELLS.toLocaleString("en-US")} cells to ${verb}.`);
      return false;
    }
    const changes: CellChange[] = [];
    for (let r = target.top; r <= target.bottom; r++) {
      const row = stored(r);
      for (let c = target.left; c <= target.right; c++) if (!columns[c]!.readOnly) changes.push({ row, col: c, value: null });
    }
    const done = history.commit(`${verb} ${count(changes.length, "cell")}`, changes);
    if (verb === "clear") announce(done ? `Cleared ${count(done.cells.length, "cell")}.` : "Nothing to clear.");
    return true;
  };

  const copyText = (target: CellRange, moved: boolean): string | null => {
    if (rangeSize(target) > MAX_BULK_CELLS) {
      announce(`Select at most ${MAX_BULK_CELLS.toLocaleString("en-US")} cells to copy.`);
      return null;
    }
    const out: string[][] = [];
    const formulas: CopiedFormulas["formulas"] = new Map();
    for (let r = target.top; r <= target.bottom; r++) {
      const row = stored(r);
      const line: string[] = [];
      for (let c = target.left; c <= target.right; c++) {
        line.push(formatValue(columns[c]!, edits.read(row, c)));
        const input = edits.get(row, c);
        if (isFormula(input)) formulas.set(`${r - target.top},${c - target.left}`, { formula: input.formula, row, col: c });
      }
      out.push(line);
    }
    const text = toTsv(out);
    copied.current = formulas.size ? { text, moved, formulas } : null;
    return text;
  };

  /**
   * A formula going into a cell other than the one it was written for: relative
   * references move by the same distance (in stored rows, so a sorted view
   * doesn't change what "one row down" means). Each distinct text is parsed once.
   */
  const checkedFormulas = new Map<string, FormulaParse>();
  const formulaFor = (text: string, rows: number, cols: number): EntryResult => {
    let parsed = checkedFormulas.get(text);
    if (!parsed) checkedFormulas.set(text, (parsed = parseFormula(text, bounds)));
    if (!parsed.ok) return parsed;
    return { ok: true, input: { formula: rows || cols ? shiftFormula(parsed.text, rows, cols, bounds) : parsed.text } };
  };

  const paste = (text: string) => {
    if (!range) {
      announce("Choose a cell to paste into.");
      return;
    }
    const matrix = parseTsv(text);
    if (matrix.length === 0) return;
    const ours = copied.current?.text === text ? copied.current : null;
    // One copied value pasted over a selection fills it, as in Excel.
    const fill = matrix.length === 1 && matrix[0]!.length === 1 && rangeSize(range) > 1;
    const area: CellRange = fill
      ? range
      : {
          top: range.top,
          left: range.left,
          bottom: Math.min(rowCount, range.top + matrix.length - 1),
          right: Math.min(lastCol, range.left + Math.max(...matrix.map((line) => line.length)) - 1),
        };
    if (rangeSize(area) > MAX_BULK_CELLS) {
      announce(`Paste at most ${MAX_BULK_CELLS.toLocaleString("en-US")} cells at once.`);
      return;
    }
    const changes: CellChange[] = [];
    let readOnly = 0;
    let invalid = 0;
    let firstError = "";
    for (let r = area.top; r <= area.bottom; r++) {
      const row = stored(r);
      for (let c = area.left; c <= area.right; c++) {
        const raw = fill ? matrix[0]![0]! : matrix[r - area.top]?.[c - area.left];
        if (raw === undefined) continue;
        const def = columns[c]!;
        if (def.readOnly) {
          readOnly++;
          continue;
        }
        const source = ours?.formulas.get(fill ? "0,0" : `${r - area.top},${c - area.left}`);
        const parsed: EntryResult = source
          ? formulaFor(source.formula, ours!.moved ? 0 : row - source.row, ours!.moved ? 0 : c - source.col)
          : fill && isFormulaText(raw)
            ? formulaFor(raw, row - stored(area.top), c - area.left)
            : parseEntry(def, raw, bounds);
        if (parsed.ok) changes.push({ row, col: c, value: parsed.input });
        else {
          invalid++;
          firstError ||= `${def.title}: ${parsed.error}`;
        }
      }
    }
    history.commit(`paste ${count(changes.length, "cell")}`, changes);
    setActive({ row: area.top, col: area.left });
    setSelection(rangeSize(area) > 1 ? { anchor: { row: area.bottom, col: area.right }, focus: { row: area.top, col: area.left } } : null);
    const skipped = [readOnly && `${readOnly} read-only`, invalid && `${invalid} invalid (${firstError})`].filter(Boolean).join(", ");
    announce(`Pasted ${count(changes.length, "cell")}.${skipped ? ` Skipped ${skipped}.` : ""}`);
  };

  /** Ctrl+D: copies the top row of the selection into the rows below it (or, for one row, the row above into it). */
  const fillDown = () => {
    if (!range) return;
    const sourceRow = range.top === range.bottom ? range.top - 1 : range.top;
    if (sourceRow < 1) {
      announce("Nothing above to fill down from.");
      return;
    }
    if ((range.bottom - sourceRow) * rangeCols(range) > MAX_BULK_CELLS) {
      announce(`Fill at most ${MAX_BULK_CELLS.toLocaleString("en-US")} cells at once.`);
      return;
    }
    const from = stored(sourceRow);
    const changes: CellChange[] = [];
    for (let c = range.left; c <= range.right; c++) {
      if (columns[c]!.readOnly) continue;
      const input = edits.get(from, c);
      const value = isFormula(input) ? input : edits.read(from, c);
      for (let r = sourceRow + 1; r <= range.bottom; r++) {
        const row = stored(r);
        changes.push({ row, col: c, value: isFormula(value) ? { formula: shiftFormula(value.formula, row - from, 0, bounds) } : value });
      }
    }
    const done = history.commit(`fill down ${count(changes.length, "cell")}`, changes);
    announce(done ? `Filled down ${count(changes.length, "cell")}.` : "Nothing to fill.");
  };

  const showTransaction = (verb: "Undid" | "Redid", step: HistoryStep | null) => {
    if (!step) {
      announce(verb === "Undid" ? "Nothing to undo." : "Nothing to redo.");
      return;
    }
    const { transaction, kept } = step;
    const first = transaction.cells[0]!;
    const gridRow = gridRowOf(first.row);
    if (gridRow > 0) goTo({ row: gridRow, col: first.col });
    // Undo never overwrites a collaborator's later change; say when that happened.
    const note = kept ? ` Kept ${count(kept, "cell")} someone else changed since.` : "";
    announce(`${verb} ${transaction.label}.${note}`);
  };
  const undo = () => showTransaction("Undid", history.undo());
  const redo = () => showTransaction("Redid", history.redo());
  const goToCell = (row: number, col: number) => {
    const gridRow = gridRowOf(row);
    if (gridRow > 0) goTo({ row: gridRow, col });
    focusGrid();
  };
  useImperativeHandle(ref, () => ({ undo, redo, goToCell }));

  // Clipboard events go to the document, not to a non-editable element, so the
  // grid listens there and acts only while it has focus. Using the events (not
  // navigator.clipboard) means no permission prompt.
  const clipboard = useRef({ copy: (_e: ClipboardEvent) => {}, cut: (_e: ClipboardEvent) => {}, paste: (_e: ClipboardEvent) => {} });
  clipboard.current = {
    copy: (e) => {
      if (document.activeElement !== scrollRef.current || !range || !e.clipboardData) return;
      const text = copyText(range, false);
      if (text === null) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", text);
      announce(`Copied ${count(rangeSize(range), "cell")}.`);
    },
    cut: (e) => {
      if (document.activeElement !== scrollRef.current || !range || !e.clipboardData) return;
      const text = copyText(range, true);
      if (text === null) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", text);
      if (clearRange(range, "cut")) announce(`Cut ${count(rangeSize(range), "cell")}.`);
    },
    paste: (e) => {
      if (document.activeElement !== scrollRef.current || !e.clipboardData) return;
      e.preventDefault();
      paste(e.clipboardData.getData("text/plain"));
    },
  };
  useEffect(() => {
    const copy = (e: ClipboardEvent) => clipboard.current.copy(e);
    const cut = (e: ClipboardEvent) => clipboard.current.cut(e);
    const pasteEvent = (e: ClipboardEvent) => clipboard.current.paste(e);
    document.addEventListener("copy", copy);
    document.addEventListener("cut", cut);
    document.addEventListener("paste", pasteEvent);
    return () => {
      document.removeEventListener("copy", copy);
      document.removeEventListener("cut", cut);
      document.removeEventListener("paste", pasteEvent);
    };
  }, []);

  // ── Keyboard and pointer ────────────────────────────────────────────────

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return; // keys typed into the cell editor
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key;

    if (mod && !event.altKey) {
      const letter = key.toLowerCase();
      if (letter === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (letter === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (letter === "d" && active.row > 0) {
        event.preventDefault();
        fillDown();
        return;
      }
      if (letter === "a") {
        event.preventDefault();
        if (active.row === 0) setActive({ row: 1, col: active.col });
        setSelection({ anchor: { row: 1, col: 0 }, focus: { row: rowCount, col: lastCol } });
        announce(`Selected all ${count(rowCount * columns.length, "cell")}.`);
        return;
      }
    }

    if (active.row === 0 && (key === "Enter" || key === " ")) {
      event.preventDefault();
      onSort(active.col);
      return;
    }
    if (key === "Enter" || key === "F2") {
      event.preventDefault();
      startEdit(active);
      return;
    }
    if ((key === "Delete" || key === "Backspace") && range) {
      event.preventDefault();
      clearRange(range, "clear");
      return;
    }
    if (key === "Escape" && selection) {
      event.preventDefault();
      setSelection(null);
      return;
    }
    // Typing a character starts editing and replaces the cell, as in spreadsheets.
    if (key.length === 1 && !mod && !event.altKey && active.row > 0) {
      event.preventDefault();
      startEdit(active, key);
      return;
    }

    const next = moveCell(active, event, { rowCount: rowCount + 1, colCount: columns.length, pageRows });
    if (!next) return;
    event.preventDefault();
    if (event.shiftKey && active.row > 0 && next.row > 0) {
      setSelection({ anchor: selection?.anchor ?? active, focus: next });
      setActive(next);
      reveal(next);
    } else {
      goTo(next);
    }
  };

  const cellAt = (x: number, y: number): Cell | null => {
    const target = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-row]");
    return target ? { row: Number(target.dataset.row), col: Number(target.dataset.col) } : null;
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const cell = cellAt(event.clientX, event.clientY);
    if (!cell) return;
    if (cell.row === 0) {
      setActive(cell);
      setSelection(null);
      onSort(cell.col);
      return;
    }
    if (event.shiftKey && active.row > 0) {
      setSelection({ anchor: selection?.anchor ?? active, focus: cell });
      setActive(cell);
      return;
    }
    setActive(cell);
    setSelection(null);
    dragAnchor.current = cell;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = dragAnchor.current;
    if (!start || !(event.buttons & 1)) return;
    const cell = cellAt(event.clientX, event.clientY);
    if (!cell || cell.row === 0 || (cell.row === active.row && cell.col === active.col)) return;
    setSelection({ anchor: start, focus: cell });
    setActive(cell);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    dragAnchor.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onDoubleClick = (event: { clientX: number; clientY: number }) => {
    const cell = cellAt(event.clientX, event.clientY);
    if (cell && cell.row > 0) startEdit(cell);
  };

  const ariaSort = (col: number) =>
    sort?.col === col ? (sort.direction === "asc" ? "ascending" : "descending") : undefined;

  const editingDef = editing ? columns[editing.col] : undefined;
  // Others with an editor open on the same cell.
  const coEditors = editing
    ? peers
        .filter((p) => p.editing && p.cursor?.row === stored(editing.row) && p.cursor.col === editing.col)
        .map((p) => p.user.name)
    : [];
  const coEditing = coEditors.length ? `${coEditors.join(" and ")} ${coEditors.length > 1 ? "are" : "is"} editing this cell too.` : null;
  useEffect(() => {
    if (coEditing) announce(coEditing);
  }, [coEditing]);
  const multi = range !== null && rangeSize(range) > 1;

  // Share where this user is, in stored rows so it means the same in every sort order.
  const editingOpen = editing !== null;
  useEffect(() => {
    if (!onPresence) return;
    const cursor = active.row > 0 ? { row: order ? order[active.row - 1]! : active.row - 1, col: active.col } : null;
    let shared: Presence["selection"] = null;
    if (selection) {
      const r = rangeBetween(selection.anchor, selection.focus);
      const rows = selectionRows(order, r.top - 1, r.bottom - 1);
      if (rows) shared = { rows, left: r.left, right: r.right };
    }
    onPresence({ cursor, selection: shared, editing: editingOpen });
  }, [onPresence, active.row, active.col, selection, editingOpen, order]);

  // Other people's cursors and selections, for the rows on screen.
  const peerCells = new Map<number, PeerCell[]>();
  const tags: { view: number; col: number; peer: Peer }[] = [];
  if (peers.length) {
    for (const v of rows) {
      const row = order ? order[v]! : v;
      const cells: PeerCell[] = [];
      for (const peer of peers) {
        const sel = peer.selection;
        if (sel && intervalsContain(sel.rows, row)) for (let c = sel.left; c <= sel.right; c++) cells.push({ col: c, color: peer.user.color, cursor: false });
        if (peer.cursor?.row === row) {
          cells.push({ col: peer.cursor.col, color: peer.user.color, cursor: true });
          tags.push({ view: v, col: peer.cursor.col, peer });
        }
      }
      if (cells.length) peerCells.set(v, cells);
    }
  }

  // The formula bar shows the active cell's address and what it holds: the formula itself for a formula cell.
  const activeRow = active.row > 0 ? stored(active.row) : -1;
  const activeInput = activeRow >= 0 ? edits.get(activeRow, active.col) : undefined;
  const address = activeRow >= 0 ? cellAddress(activeRow, active.col) : columnLetter(active.col);
  const contents = editing
    ? editing.text
    : isFormula(activeInput)
      ? activeInput.formula
      : activeRow >= 0
        ? formatValue(columns[active.col]!, edits.read(activeRow, active.col))
        : columns[active.col]!.title;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* A visual aid: the same information reaches screen readers through the cell itself. */}
      <div aria-hidden className="mb-2 flex items-center gap-2 font-mono text-xs">
        <span className="w-24 shrink-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-center font-semibold text-slate-700">{address}</span>
        <span className="font-serif text-sm italic text-slate-600">fx</span>
        <span className="min-w-0 flex-1 truncate rounded-md border border-slate-300 bg-white px-2 py-1.5 text-slate-800">{contents || "\u00a0"}</span>
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          role="grid"
          tabIndex={0}
          aria-label={`Payments, ${rowCount.toLocaleString("en-US")} rows`}
          aria-rowcount={rowCount + 1}
          aria-colcount={columns.length}
          aria-multiselectable
          aria-activedescendant={editing ? undefined : cellId(active)}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={onDoubleClick}
          onScroll={(event) => {
            setScrollTop(event.currentTarget.scrollTop);
            setScrollLeft(event.currentTarget.scrollLeft);
          }}
          className="relative h-full select-none overflow-auto overscroll-contain rounded-xl border border-slate-200 bg-white outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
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
                    className={`flex shrink-0 cursor-pointer items-center gap-1 px-3 text-xs font-semibold uppercase tracking-wide text-slate-600 hover:bg-slate-100 ${
                      isNumericColumn(def) ? "justify-end" : ""
                    } ${isActive ? "outline-2 -outline-offset-2 outline-indigo-500" : ""}`}
                    style={{ width: def.width }}
                  >
                    <span className="font-mono text-[10px] font-normal text-slate-500">{columnLetter(col)}</span>
                    {def.title}
                    <span aria-hidden className="w-3 text-indigo-600">
                      {pendingSortCol === col ? <Spinner /> : direction === "asc" ? "↑" : direction === "desc" ? "↓" : ""}
                    </span>
                  </div>
                );
              })}
            </div>

            <div role="presentation" className="absolute left-0 top-0 will-change-transform" style={{ transform: `translateY(${layerOffset}px)` }}>
              {rows.map((v, i) => {
                const gridRow = v + 1;
                const inRange = multi && gridRow >= range.top && gridRow <= range.bottom;
                return (
                  <Row
                    key={i < viewport.last - viewport.first ? v % slots : "active"}
                    view={v}
                    stored={order ? order[v]! : v}
                    top={(v - anchor) * ROW_HEIGHT}
                    activeCol={activeView === v && !editing ? active.col : -1}
                    selLeft={inRange ? range.left : -1}
                    selRight={inRange ? range.right : -1}
                    dataset={dataset}
                    edits={edits}
                    editsVersion={editsVersion}
                    width={layerWidth}
                    idPrefix={idPrefix}
                    peerCells={peerCells.get(v) ?? NO_PEER_CELLS}
                  />
                );
              })}
              {tags.map(({ view, col, peer }) => (
                <span
                  key={peer.id}
                  aria-hidden
                  className="pointer-events-none absolute z-10 whitespace-nowrap rounded-t px-1.5 text-[10px] font-semibold leading-4 text-white"
                  style={{ top: (view - anchor) * ROW_HEIGHT - 16, left: lefts[col]!, backgroundColor: peer.user.color }}
                >
                  {peer.user.name}
                  {peer.editing ? " · editing" : ""}
                </span>
              ))}
            </div>
          </div>
          <div aria-hidden style={{ height: Math.max(0, geometry.scrollHeight - viewportHeight), width: 1 }} />
        </div>
        {/* The editor sits over the grid, not in it: a grid may only contain rows. */}
        {editing && editingDef && (
          <div className="pointer-events-none absolute inset-px overflow-hidden rounded-xl">
            <div className="absolute inset-0 *:pointer-events-auto" style={{ transform: `translateX(${-scrollLeft}px)` }}>
              <CellEditor
                key={`${editing.row}:${editing.col}`}
                def={editingDef}
                text={editing.text}
                error={editing.error}
                notice={editing.clash ?? coEditing}
                label={`${editingDef.title}, row ${editing.row.toLocaleString("en-US")}`}
                top={HEADER_HEIGHT + (editing.row - 1) * ROW_HEIGHT - viewport.realTop}
                left={lefts[editing.col]!}
                width={editingDef.width}
                height={ROW_HEIGHT}
                limit={layerWidth}
                onChange={(text) => setEditing({ ...editing, text, error: null })}
                onCommit={commitEdit}
                onCancel={cancelEdit}
                onBlur={onEditorBlur}
              />
            </div>
          </div>
        )}
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {message.text}
        {message.n % 2 ? "​" : ""}
      </div>
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 px-1 font-mono text-xs text-slate-600">
        <span>
          {active.row === 0
            ? `Header · ${columns[active.col]?.title}`
            : `Row ${active.row.toLocaleString("en-US")} of ${rowCount.toLocaleString("en-US")} · ${columns[active.col]?.title}`}
        </span>
        {multi && (
          <span>
            {rangeRows(range).toLocaleString("en-US")} × {rangeCols(range)} selected
          </span>
        )}
        <span>{rows.length} rows in the DOM</span>
        {geometry.ratio > 1 && <span>scroll mapped {geometry.ratio.toFixed(2)}:1 (browser height cap)</span>}
        {message.text && <span className="text-indigo-700">{message.text}</span>}
      </p>
    </div>
  );
}

type RowProps = {
  view: number;
  stored: number;
  top: number;
  activeCol: number;
  /** Selected columns in this row (inclusive), or -1 when none. */
  selLeft: number;
  selRight: number;
  dataset: Dataset;
  edits: EditStore;
  /** Not read directly: a changed version makes React re-render rows after an edit. */
  editsVersion: number;
  width: number;
  idPrefix: string;
  /** Collaborators' cursors and selections in this row. */
  peerCells: readonly PeerCell[];
};

/** A cell in someone else's selection, or under their cursor. */
type PeerCell = { col: number; color: string; cursor: boolean };
const NO_PEERS: readonly Peer[] = [];
const NO_PEER_CELLS: readonly PeerCell[] = [];

/** Inline style for collaborators on a cell: a tint for selections, a ring for a cursor. */
function peerStyle(cells: readonly PeerCell[], col: number): CSSProperties | undefined {
  let style: CSSProperties | undefined;
  for (const cell of cells) {
    if (cell.col !== col) continue;
    style ??= {};
    if (cell.cursor) style.boxShadow = `inset 0 0 0 2px ${cell.color}`;
    else style.backgroundColor = `${cell.color}1f`;
  }
  return style;
}

const Row = memo(function Row({ view, stored, top, activeCol, selLeft, selRight, dataset, edits, width, idPrefix, peerCells }: RowProps) {
  return (
    <div
      role="row"
      aria-rowindex={view + 2}
      className={`absolute left-0 flex border-b border-slate-100 text-sm ${view % 2 ? "bg-slate-50/60" : "bg-white"}`}
      style={{ top, height: ROW_HEIGHT, width }}
    >
      {dataset.columns.map((def, col) => {
        const formula = edits.formulaState(stored, col);
        const input = formula ? edits.get(stored, col) : undefined;
        const text = formula === "pending" ? "…" : formatValue(def, edits.read(stored, col));
        const edited = edits.has(stored, col);
        const selected = col >= selLeft && col <= selRight;
        return (
          <div
            key={def.key}
            id={`${idPrefix}-r${view}-c${col}`}
            role="gridcell"
            aria-colindex={col + 1}
            aria-selected={selected || activeCol === col}
            aria-readonly={def.readOnly || undefined}
            aria-description={isFormula(input) ? `Formula ${input.formula}` : undefined}
            data-row={view + 1}
            data-col={col}
            className={`relative flex shrink-0 items-center gap-2 truncate px-3 text-slate-800 ${
              isNumericColumn(def) ? "justify-end tabular-nums" : ""
            } ${def.format === "id" || def.format === "date" ? "font-mono text-[13px] text-slate-600" : ""} ${
              selected ? "bg-indigo-100/70" : ""
            } ${activeCol === col ? "bg-indigo-50 outline-2 -outline-offset-2 outline-indigo-500" : ""} ${
              formula === "error" ? "font-medium text-rose-700" : formula === "pending" ? "text-slate-500" : ""
            }`}
            style={{ width: def.width, ...(peerCells.length ? peerStyle(peerCells, col) : undefined) }}
          >
            {def.key === "status" && text && formula !== "error" && <span aria-hidden className={`size-2 rounded-full ${STATUS_COLOR[text] ?? "bg-slate-300"}`} />}
            {text}
            {edited && (
              <span
                aria-hidden
                title={formula ? "Formula" : "Edited"}
                className={`absolute right-0 top-0 size-0 border-l-[7px] border-t-[7px] border-l-transparent ${
                  formula ? "border-t-emerald-500" : "border-t-indigo-500"
                }`}
              />
            )}
          </div>
        );
      })}
    </div>
  );
});

function Spinner() {
  return <span className="inline-block size-3 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />;
}
