import type { EditStore } from "./edits.ts";
import { isFormula } from "./values.ts";

export type SortDirection = "asc" | "desc";

/**
 * Row order for a numeric column. Stable: equal values keep their original order,
 * in both directions, so re-sorting never shuffles ties. Empty cells (NaN) go
 * last in both directions, as in spreadsheets.
 */
export function sortByNumber(values: Float64Array, direction: SortDirection): Uint32Array {
  const order = identityOrder(values.length);
  const sign = direction === "asc" ? 1 : -1;
  order.sort((a, b) => {
    const x = values[a]!;
    const y = values[b]!;
    const xEmpty = x !== x;
    const yEmpty = y !== y;
    if (xEmpty || yEmpty) return xEmpty === yEmpty ? a - b : xEmpty ? 1 : -1;
    return (x - y) * sign || a - b;
  });
  return order;
}

/**
 * Row order for a dictionary-encoded text column, by label. A counting sort:
 * linear time and stable, so a million rows take a few milliseconds. An empty
 * label sorts last in both directions.
 */
export function sortByCode(codes: Uint16Array | Uint32Array, labels: readonly string[], direction: SortDirection): Uint32Array {
  // Rank each code by its label's alphabetical position, empties at the end.
  const codesByLabel = labels.map((_, code) => code).filter((code) => labels[code] !== "");
  codesByLabel.sort((a, b) => labels[a]!.localeCompare(labels[b]!));
  if (direction === "desc") codesByLabel.reverse();
  labels.forEach((label, code) => label === "" && codesByLabel.push(code));
  const rank = new Uint32Array(labels.length);
  codesByLabel.forEach((code, position) => (rank[code] = position));

  const counts = new Uint32Array(labels.length + 1);
  for (let i = 0; i < codes.length; i++) counts[rank[codes[i]!]! + 1]!++;
  for (let r = 1; r < counts.length; r++) counts[r]! += counts[r - 1]!;

  const order = new Uint32Array(codes.length);
  for (let i = 0; i < codes.length; i++) order[counts[rank[codes[i]!]!]!++] = i;
  return order;
}

export function identityOrder(length: number): Uint32Array {
  const order = new Uint32Array(length);
  for (let i = 0; i < length; i++) order[i] = i;
  return order;
}

/** One column, copied with edits applied, ready to sort (or to send to a worker). */
export type SortInput =
  | { kind: "number"; values: Float64Array }
  | { kind: "code"; codes: Uint32Array; labels: string[] };

/**
 * Copies a column and writes the edit layer into the copy, so sorting sees what
 * the grid shows (formula results included). Only edited cells are visited after
 * the copy, not every row.
 */
export function sortInput(store: EditStore, col: number): SortInput {
  const column = store.dataset.data[col];
  if (!column) throw new Error(`No column ${col}`);
  const edits = store.column(col);

  if (column.kind === "numeric") {
    const values = column.values.slice();
    if (edits) {
      for (const [row, input] of edits) {
        const value = isFormula(input) ? store.read(row, col) : input;
        values[row] = typeof value === "number" ? value : NaN;
      }
    }
    return { kind: "number", values };
  }

  const codes = Uint32Array.from(column.codes);
  const labels = [...column.labels];
  if (edits) {
    const codeOf = new Map(labels.map((label, code) => [label, code]));
    for (const [row, input] of edits) {
      const value = isFormula(input) ? store.read(row, col) : input;
      const label = value === null ? "" : String(value);
      let code = codeOf.get(label);
      if (code === undefined) {
        code = labels.push(label) - 1;
        codeOf.set(label, code);
      }
      codes[row] = code;
    }
  }
  return { kind: "code", codes, labels };
}

export function sortRows(input: SortInput, direction: SortDirection): Uint32Array {
  return input.kind === "number" ? sortByNumber(input.values, direction) : sortByCode(input.codes, input.labels, direction);
}
