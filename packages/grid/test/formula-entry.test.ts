import { describe, expect, it } from "vitest";
import { COLUMNS } from "../src/dataset.ts";
import { entryText, parseEntry } from "../src/formula/entry.ts";

const bounds = { rowCount: 100, colCount: COLUMNS.length };
const [ID, , , , , AMOUNT] = COLUMNS;

describe("parseEntry", () => {
  it("turns text starting with = into a tidied formula", () => {
    expect(parseEntry(AMOUNT!, "=sum(f1:f3)", bounds)).toEqual({ ok: true, input: { formula: "=SUM(F1:F3)" } });
  });

  it("checks other text against the column as before", () => {
    expect(parseEntry(AMOUNT!, "$1,200", bounds)).toEqual({ ok: true, input: 1200 });
    expect(parseEntry(AMOUNT!, "=", bounds)).toMatchObject({ ok: false });
  });

  it("reports formula mistakes and refuses read-only columns", () => {
    expect(parseEntry(AMOUNT!, "=F200", bounds)).toEqual({ ok: false, error: "Row 200 is past the last row (100)." });
    expect(parseEntry(ID!, "=1", bounds)).toEqual({ ok: false, error: "Payment ID can't be edited." });
  });

  it("starts the editor with the formula, not its result", () => {
    expect(entryText(AMOUNT!, { formula: "=F1*2" })).toBe("=F1*2");
    expect(entryText(AMOUNT!, 12.5)).toBe("12.50");
  });
});
