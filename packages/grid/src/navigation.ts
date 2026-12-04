/** A position in the grid. Row 0 is the header row; data rows start at 1. */
export type Cell = { row: number; col: number };

export type NavBounds = {
  /** Rows including the header. */
  rowCount: number;
  colCount: number;
  /** Rows that fit on one screen, for Page Up / Page Down. */
  pageRows: number;
};

export type NavKey = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
};

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

/**
 * Where the active cell moves for a key press, following the WAI-ARIA data grid
 * keyboard pattern. Returns null for keys the grid doesn't handle.
 */
export function moveCell(cell: Cell, { key, ctrlKey = false, metaKey = false }: NavKey, bounds: NavBounds): Cell | null {
  const ctrl = ctrlKey || metaKey;
  const lastRow = bounds.rowCount - 1;
  const lastCol = bounds.colCount - 1;
  const at = (row: number, col: number): Cell => ({ row: clamp(row, 0, lastRow), col: clamp(col, 0, lastCol) });

  switch (key) {
    case "ArrowUp":
      return ctrl ? at(0, cell.col) : at(cell.row - 1, cell.col);
    case "ArrowDown":
      return ctrl ? at(lastRow, cell.col) : at(cell.row + 1, cell.col);
    case "ArrowLeft":
      return ctrl ? at(cell.row, 0) : at(cell.row, cell.col - 1);
    case "ArrowRight":
      return ctrl ? at(cell.row, lastCol) : at(cell.row, cell.col + 1);
    case "PageUp":
      return at(cell.row - Math.max(1, bounds.pageRows), cell.col);
    case "PageDown":
      return at(cell.row + Math.max(1, bounds.pageRows), cell.col);
    case "Home":
      return ctrl ? at(0, 0) : at(cell.row, 0);
    case "End":
      return ctrl ? at(lastRow, lastCol) : at(cell.row, lastCol);
    default:
      return null;
  }
}
