import type * as Y from "yjs";
import { REMOTE, type CellChange, type EditStore } from "../edits.ts";
import type { CellInput } from "../values.ts";

/** Map key for a cell: its stored row and column, e.g. "11:5". */
export const cellKey = (row: number, col: number) => `${row}:${col}`;

function parseKey(key: string): { row: number; col: number } {
  const colon = key.indexOf(":");
  return { row: Number(key.slice(0, colon)), col: Number(key.slice(colon + 1)) };
}

/**
 * Keeps an edit store and a shared Yjs map of the same edits in step.
 *
 * Local edits (the store's change events) are written into the map in one Yjs
 * transaction each, so a paste of thousands of cells travels as one update.
 * Edits arriving in the map from elsewhere (other tabs, a server, IndexedDB) are
 * applied to the store marked REMOTE, so they render and recalculate but are not
 * written back or added to this user's undo history.
 *
 * The map holds only edits, never the generated data: a missing key means the
 * cell shows its generated value; null means it was cleared. Yjs resolves two
 * people setting the same cell at once the same way on every peer, so everyone
 * ends up with the same value.
 */
export function bindEditStore(store: EditStore, cells: Y.Map<CellInput>): () => void {
  const doc = cells.doc;
  if (!doc) throw new Error("The map must belong to a Y.Doc.");
  const origin = { binding: store };

  const existing: CellChange[] = [];
  cells.forEach((value, key) => existing.push({ ...parseKey(key), value }));
  if (existing.length) store.apply(existing, REMOTE);

  // Edits made before binding (the app loads collaboration after the grid) join the document.
  const local = store.changes().filter(({ row, col }) => !cells.has(cellKey(row, col)));
  if (local.length) {
    doc.transact(() => {
      for (const { row, col, value } of local) if (value !== undefined) cells.set(cellKey(row, col), value);
    }, origin);
  }

  const stopStore = store.subscribeChanges((changes, from) => {
    if (from === REMOTE) return;
    doc.transact(() => {
      if (changes === null) {
        cells.clear();
        return;
      }
      for (const { row, col } of changes) {
        // The store's own reading of the cell, so a value set back to the generated one becomes a deletion.
        const value = store.get(row, col);
        const key = cellKey(row, col);
        if (value === undefined) cells.delete(key);
        else cells.set(key, value);
      }
    }, origin);
  });

  const observer = (event: Y.YMapEvent<CellInput>, transaction: Y.Transaction) => {
    if (transaction.origin === origin) return;
    const changes: CellChange[] = [];
    for (const key of event.keysChanged) changes.push({ ...parseKey(key), value: cells.get(key) });
    if (changes.length) store.apply(changes, REMOTE);
  };
  cells.observe(observer);

  return () => {
    stopStore();
    cells.unobserve(observer);
  };
}
