import type { Cell } from "./navigation.ts";

/** A rectangle of cells, inclusive on all sides. */
export type CellRange = { top: number; left: number; bottom: number; right: number };

/** The rectangle spanned by two corner cells, in either order. */
export function rangeBetween(a: Cell, b: Cell): CellRange {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}

export function rangeContains(range: CellRange, row: number, col: number): boolean {
  return row >= range.top && row <= range.bottom && col >= range.left && col <= range.right;
}

export const rangeRows = (range: CellRange) => range.bottom - range.top + 1;
export const rangeCols = (range: CellRange) => range.right - range.left + 1;
export const rangeSize = (range: CellRange) => rangeRows(range) * rangeCols(range);
