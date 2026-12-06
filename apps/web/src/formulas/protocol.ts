import type { CellChange, ResultUpdate } from "@tessera/grid";

export type FormulaRequest =
  | { type: "init"; rowCount: number; seed: number }
  | { type: "apply"; changes: readonly CellChange[] }
  | { type: "clear" };

export type FormulaResponse = {
  updates: ResultUpdate[];
  /** Formulas on the sheet after this change. */
  formulas: number;
  /** Time spent recalculating, in milliseconds. */
  ms: number;
};
