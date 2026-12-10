import { getBaseValue, type Dataset } from "./dataset.ts";
import { isErrorValue, type FormulaResult, type ResultUpdate } from "./formula/engine.ts";
import { isFormula, sameInput, type CellInput, type CellValue } from "./values.ts";

/** One cell to change: a value or a formula. `value: undefined` restores the generated value. */
export type CellChange = { row: number; col: number; value: CellInput | undefined };

/**
 * Changes as applied, or null when everything was cleared. `origin` says where
 * they came from: undefined for this user's own edits, REMOTE for edits that
 * arrived from collaborators (which must not be sent back out).
 */
export type ChangeListener = (changes: readonly CellChange[] | null, origin: unknown) => void;

/** The origin of edits made by someone else and applied here. */
export const REMOTE = "remote";

export type FormulaState = "pending" | "error" | "ok";

/**
 * Edits live in a layer over the generated data instead of being written into it:
 * the base data stays identical for everyone (same seed), and the edit layer is
 * small, so it can be undone, counted, and later shared between collaborators.
 * Rows here are stored rows, never sorted positions.
 */
export class EditStore {
  readonly dataset: Dataset;
  #columns = new Map<number, Map<number, CellInput>>();
  /** Results computed (elsewhere, by the formula engine) for formula cells. */
  #results = new Map<number, Map<number, FormulaResult>>();
  #size = 0;
  #formulas = 0;
  #version = 0;
  #listeners = new Set<() => void>();
  #changeListeners = new Set<ChangeListener>();

  constructor(dataset: Dataset) {
    this.dataset = dataset;
  }

  /** Changes on every update; a cheap way for React to know when to re-read. */
  get version() {
    return this.#version;
  }

  /** How many cells currently differ from the generated data. */
  get size() {
    return this.#size;
  }

  /** How many edited cells hold a formula. */
  get formulaCount() {
    return this.#formulas;
  }

  /** What the cell was set to (a value or a formula), or undefined when it is unedited. */
  get(row: number, col: number): CellInput | undefined {
    return this.#columns.get(col)?.get(row);
  }

  has(row: number, col: number): boolean {
    return this.#columns.get(col)?.has(row) ?? false;
  }

  /**
   * The value the cell shows: the edit if there is one, otherwise the generated
   * value. A formula cell shows its result: an error as its code ("#DIV/0!"), and
   * null until the result arrives.
   */
  read(row: number, col: number): CellValue {
    const edited = this.#columns.get(col)?.get(row);
    if (edited === undefined) return getBaseValue(this.dataset, col, row);
    if (!isFormula(edited)) return edited;
    const result = this.#results.get(col)?.get(row);
    return result === undefined ? null : isErrorValue(result) ? result.error : result;
  }

  /** For a formula cell, whether its result is waiting, an error, or fine; undefined for other cells. */
  formulaState(row: number, col: number): FormulaState | undefined {
    if (!isFormula(this.#columns.get(col)?.get(row))) return undefined;
    const result = this.#results.get(col)?.get(row);
    return result === undefined ? "pending" : isErrorValue(result) ? "error" : "ok";
  }

  /** Every edited cell of one column, for sorting. Formula inputs, not results: use read() for those. */
  column(col: number): ReadonlyMap<number, CellInput> | undefined {
    return this.#columns.get(col);
  }

  /** Every edit as a change, e.g. to bring a newly started formula worker up to date. */
  changes(): CellChange[] {
    const out: CellChange[] = [];
    for (const [col, column] of this.#columns) for (const [row, value] of column) out.push({ row, col, value });
    return out;
  }

  /**
   * Applies changes as one update. A value equal to the generated one removes the
   * edit, so putting a cell back by hand leaves no trace of having been changed.
   */
  apply(changes: readonly CellChange[], origin?: unknown): void {
    for (const { row, col, value } of changes) {
      let column = this.#columns.get(col);
      const previous = column?.get(row);
      if (isFormula(previous)) {
        this.#formulas--;
        this.#results.get(col)?.delete(row);
      }
      if (value === undefined || value === getBaseValue(this.dataset, col, row)) {
        if (previous !== undefined) {
          column!.delete(row);
          this.#size--;
        }
        continue;
      }
      if (!column) this.#columns.set(col, (column = new Map()));
      column.set(row, value);
      if (previous === undefined) this.#size++;
      if (isFormula(value)) this.#formulas++;
    }
    this.#notify();
    for (const listener of this.#changeListeners) listener(changes, origin);
  }

  /** Stores results computed for formula cells. Results for cells that no longer hold a formula are dropped. */
  setResults(updates: readonly ResultUpdate[]): void {
    if (updates.length === 0) return;
    for (const { row, col, result } of updates) {
      if (!isFormula(this.#columns.get(col)?.get(row))) continue;
      let column = this.#results.get(col);
      if (!column) this.#results.set(col, (column = new Map()));
      column.set(row, result);
    }
    this.#notify();
  }

  clear(origin?: unknown): void {
    this.#columns.clear();
    this.#results.clear();
    this.#size = 0;
    this.#formulas = 0;
    this.#notify();
    for (const listener of this.#changeListeners) listener(null, origin);
  }

  /** For rendering: called after any change, results included. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** For the formula engine (and later, collaborators): called with the edits themselves. */
  subscribeChanges(listener: ChangeListener): () => void {
    this.#changeListeners.add(listener);
    return () => this.#changeListeners.delete(listener);
  }

  #notify(): void {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }
}

/** A recorded change: what each cell was before and after. */
export type Transaction = {
  label: string;
  cells: { row: number; col: number; before: CellInput | undefined; after: CellInput | undefined }[];
};

/** An undo or redo: the transaction, and how many of its cells were left alone because someone else changed them since. */
export type HistoryStep = { transaction: Transaction; kept: number };

/**
 * Undo and redo as a command history. Each user action (an edit, a paste of
 * thousands of cells, a clear) is one transaction, so one Ctrl+Z reverses it all.
 *
 * The history holds only this user's actions, never collaborators', and undo
 * reverses a cell only if it still holds what this user put there. A cell that
 * someone else has changed since keeps their value: undo never erases other
 * people's work.
 */
export class History {
  #store: EditStore;
  #undo: Transaction[] = [];
  #redo: Transaction[] = [];
  #limit: number;

  constructor(store: EditStore, limit = 200) {
    this.#store = store;
    this.#limit = limit;
  }

  /** Applies the changes and records them. Returns null when nothing actually changed. */
  commit(label: string, changes: readonly CellChange[]): Transaction | null {
    const cells: Transaction["cells"] = [];
    for (const { row, col, value } of changes) {
      const before = this.#store.get(row, col);
      const after = value === undefined || value === getBaseValue(this.#store.dataset, col, row) ? undefined : value;
      if (!sameInput(before, after)) cells.push({ row, col, before, after });
    }
    if (cells.length === 0) return null;
    this.#store.apply(cells.map(({ row, col, after }) => ({ row, col, value: after })));
    const transaction = { label, cells };
    this.#undo.push(transaction);
    if (this.#undo.length > this.#limit) this.#undo.shift();
    this.#redo = [];
    return transaction;
  }

  undo(): HistoryStep | null {
    const transaction = this.#undo.pop();
    if (!transaction) return null;
    this.#redo.push(transaction);
    return { transaction, kept: this.#revert(transaction, "after", "before") };
  }

  redo(): HistoryStep | null {
    const transaction = this.#redo.pop();
    if (!transaction) return null;
    this.#undo.push(transaction);
    return { transaction, kept: this.#revert(transaction, "before", "after") };
  }

  /** Sets each cell that still holds `from` back to `to`; returns how many were changed by someone else and kept. */
  #revert(transaction: Transaction, from: "before" | "after", to: "before" | "after"): number {
    const changes: CellChange[] = [];
    let kept = 0;
    for (const cell of transaction.cells) {
      if (sameInput(this.#store.get(cell.row, cell.col), cell[from])) changes.push({ row: cell.row, col: cell.col, value: cell[to] });
      else kept++;
    }
    if (changes.length) this.#store.apply(changes);
    return kept;
  }

  /** Forgets every step, e.g. after the edits themselves were discarded. */
  clear(): void {
    this.#undo = [];
    this.#redo = [];
  }

  get undoLabel(): string | null {
    return this.#undo.at(-1)?.label ?? null;
  }

  get redoLabel(): string | null {
    return this.#redo.at(-1)?.label ?? null;
  }
}
