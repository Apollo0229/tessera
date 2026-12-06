import type { ColumnDef } from "../dataset.ts";
import { editText, isFormula, parseInput, type CellInput } from "../values.ts";
import { isFormulaText, parseFormula, type Bounds } from "./parse.ts";

export type EntryResult = { ok: true; input: CellInput } | { ok: false; error: string };

/**
 * What a person typed or pasted, turned into a cell input: a formula when it
 * starts with "=", otherwise a value checked against the column.
 */
export function parseEntry(def: ColumnDef, raw: string, bounds: Bounds): EntryResult {
  if (!isFormulaText(raw)) {
    const parsed = parseInput(def, raw);
    return parsed.ok ? { ok: true, input: parsed.value } : parsed;
  }
  if (def.readOnly) return { ok: false, error: `${def.title} can't be edited.` };
  const parsed = parseFormula(raw, bounds);
  return parsed.ok ? { ok: true, input: { formula: parsed.text } } : parsed;
}

/** The text the editor starts with: the formula itself for a formula cell. */
export const entryText = (def: ColumnDef, input: CellInput) => (isFormula(input) ? input.formula : editText(def, input));
