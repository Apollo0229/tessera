import { getBaseValue, type Dataset } from "./dataset.ts";
import type { CellValue } from "./values.ts";

/** One cell to change. `value: undefined` restores the generated value. */
export type CellChange = { row: number; col: number; value: CellValue | undefined };

/**
 * Edits live in a layer over the generated data instead of being written into it:
 * the base data stays identical for everyone (same seed), and the edit layer is
 * small, so it can be undone, counted, and later shared between collaborators.
 * Rows here are stored rows, never sorted positions.
 */
export class EditStore {
  readonly dataset: Dataset;
  #columns = new Map<number, Map<number, CellValue>>();
  #size = 0;
  #version = 0;
  #listeners = new Set<() => void>();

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

  /** The edited value, or undefined when the cell is unedited. */
  get(row: number, col: number): CellValue | undefined {
    return this.#columns.get(col)?.get(row);
  }

  has(row: number, col: number): boolean {
    return this.#columns.get(col)?.has(row) ?? false;
  }

  /** The value the cell shows: the edit if there is one, otherwise the generated value. */
  read(row: number, col: number): CellValue {
    const edited = this.#columns.get(col)?.get(row);
    return edited !== undefined ? edited : getBaseValue(this.dataset, col, row);
  }

  /** Every edited cell of one column, for sorting. */
  column(col: number): ReadonlyMap<number, CellValue> | undefined {
    return this.#columns.get(col);
  }

  /**
   * Applies changes as one update. A value equal to the generated one removes the
   * edit, so putting a cell back by hand leaves no trace of having been changed.
   */
  apply(changes: readonly CellChange[]): void {
    for (const { row, col, value } of changes) {
      let column = this.#columns.get(col);
      const had = column?.has(row) ?? false;
      if (value === undefined || value === getBaseValue(this.dataset, col, row)) {
        if (had) {
          column!.delete(row);
          this.#size--;
        }
        continue;
      }
      if (!column) this.#columns.set(col, (column = new Map()));
      column.set(row, value);
      if (!had) this.#size++;
    }
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  clear(): void {
    this.#columns.clear();
    this.#size = 0;
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
}

/** A recorded change: what each cell was before and after. */
export type Transaction = {
  label: string;
  cells: { row: number; col: number; before: CellValue | undefined; after: CellValue | undefined }[];
};

/**
 * Undo and redo as a command history. Each user action (an edit, a paste of
 * thousands of cells, a clear) is one transaction, so one Ctrl+Z reverses it all.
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
      if (before !== after) cells.push({ row, col, before, after });
    }
    if (cells.length === 0) return null;
    this.#store.apply(cells.map(({ row, col, after }) => ({ row, col, value: after })));
    const transaction = { label, cells };
    this.#undo.push(transaction);
    if (this.#undo.length > this.#limit) this.#undo.shift();
    this.#redo = [];
    return transaction;
  }

  undo(): Transaction | null {
    const transaction = this.#undo.pop();
    if (!transaction) return null;
    this.#store.apply(transaction.cells.map(({ row, col, before }) => ({ row, col, value: before })));
    this.#redo.push(transaction);
    return transaction;
  }

  redo(): Transaction | null {
    const transaction = this.#redo.pop();
    if (!transaction) return null;
    this.#store.apply(transaction.cells.map(({ row, col, after }) => ({ row, col, value: after })));
    this.#undo.push(transaction);
    return transaction;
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
