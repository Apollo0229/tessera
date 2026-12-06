import { describe, expect, it } from "vitest";
import { generateDataset, getBaseValue } from "../src/dataset.ts";
import type { CellChange } from "../src/edits.ts";
import { FormulaEngine } from "../src/formula/engine.ts";
import { DAY_MS } from "../src/values.ts";

// Columns: A id, B date, C customer, D region, E method, F amount, G fee, H status, I risk, J invoice.
const B = 1, C = 2, F = 5, G = 6, H = 7, I = 8;

const setup = (rows = 20) => {
  const dataset = generateDataset(rows, 7);
  const engine = new FormulaEngine(dataset);
  const set = (row: number, col: number, value: CellChange["value"]) => engine.apply([{ row, col, value }]);
  const formula = (row: number, col: number, text: string) => set(row, col, { formula: text });
  return { dataset, engine, set, formula, base: (row: number, col: number) => getBaseValue(dataset, col, row) };
};

describe("FormulaEngine", () => {
  it("evaluates arithmetic over cells, with Excel's rules", () => {
    const { engine, set, formula } = setup();
    set(0, F, 10);
    set(1, F, 4);
    formula(2, F, "=F1*2+F2/4-2^2");
    expect(engine.read(2, F)).toBe(17);
    formula(3, F, "=F1/0");
    expect(engine.read(3, F)).toEqual({ error: "#DIV/0!" });
    formula(4, F, "=-50%");
    expect(engine.read(4, F)).toBe(-0.5);
  });

  it("aggregates ranges, skipping text and empty cells", () => {
    const { engine, set, formula } = setup();
    for (let row = 0; row < 5; row++) set(row, F, row + 1); // 1..5
    set(2, F, null); // empty: skipped, not zero
    formula(10, G, "=SUM(F1:F5)");
    formula(11, G, "=AVERAGE(F1:F5)");
    formula(12, G, "=MIN(F1:F5)+MAX(F1:F5)");
    formula(13, I, "=COUNT(F1:F5, C1:C5)");
    formula(14, I, "=COUNTA(C1:C5)");
    expect(engine.read(10, G)).toBe(12);
    expect(engine.read(11, G)).toBe(3);
    expect(engine.read(12, G)).toBe(6);
    expect(engine.read(13, I)).toBe(4);
    expect(engine.read(14, I)).toBe(5);
  });

  it("sums a whole column of a million rows", () => {
    const dataset = generateDataset(1_000_000, 3);
    const engine = new FormulaEngine(dataset);
    let expected = 0;
    const amounts = dataset.data[F]!;
    if (amounts.kind === "numeric") for (const v of amounts.values) expected += v;
    const started = Date.now();
    const [update] = engine.apply([{ row: 0, col: C, value: { formula: "=SUM(F:F)" } }]);
    expect(Date.now() - started).toBeLessThan(500);
    expect(Number(update!.result)).toBeCloseTo(expected, 2);
  });

  it("recalculates only what depends on a change, through chains", () => {
    const { engine, set, formula } = setup();
    set(0, F, 100);
    formula(0, G, "=F1*0.1");
    formula(1, G, "=G1+1");
    formula(5, I, "=SUM(G1:G2)");
    formula(9, I, "=1+1"); // unrelated
    const updates = set(0, F, 200);
    expect(updates.map((u) => [u.row, u.col, u.result])).toEqual([
      [0, G, 20],
      [1, G, 21],
      [5, I, 41],
    ]);
  });

  it("finds formulas through ranges and whole columns", () => {
    const { engine, set, formula } = setup();
    formula(0, G, "=SUM(F5:F8)");
    formula(1, G, "=COUNTIF(F:F, \">0\")");
    expect(set(9, F, 1).map((u) => u.row)).toEqual([1]); // outside F5:F8, inside F:F
    expect(set(6, F, 1).map((u) => u.row).sort()).toEqual([0, 1]);
    expect(engine.formulaCount).toBe(2);
  });

  it("marks loops as #CYCLE!, and recovers when the loop is broken", () => {
    const { engine, formula, set } = setup();
    formula(0, F, "=F2+1");
    formula(1, F, "=F1+1");
    formula(2, F, "=F1*2");
    expect(engine.read(0, F)).toEqual({ error: "#CYCLE!" });
    expect(engine.read(1, F)).toEqual({ error: "#CYCLE!" });
    expect(engine.read(2, F)).toEqual({ error: "#CYCLE!" }); // downstream of the loop
    set(1, F, 5);
    expect(engine.read(0, F)).toBe(6);
    expect(engine.read(2, F)).toBe(12);
    formula(3, F, "=SUM(F:F)"); // a range that includes itself
    expect(engine.read(3, F)).toEqual({ error: "#CYCLE!" });
  });

  it("handles a chain of 100,000 formulas without overflowing the stack", () => {
    const dataset = generateDataset(100_000, 1);
    const engine = new FormulaEngine(dataset);
    const changes: CellChange[] = [{ row: 0, col: G, value: 1 }];
    for (let row = 1; row < 100_000; row++) changes.push({ row, col: G, value: { formula: `=G${row}+1` } });
    // Applied in reverse, so evaluation order must come from the dependencies, not the input.
    changes.reverse();
    engine.apply(changes);
    expect(engine.read(99_999, G)).toBe(100_000);
  });

  it("propagates errors through references and ranges, and IFERROR catches them", () => {
    const { engine, formula } = setup();
    formula(0, F, "=1/0");
    formula(1, F, "=F1+1");
    formula(2, G, "=SUM(F1:F5)");
    formula(3, G, "=IFERROR(F2, 0)");
    expect(engine.read(1, F)).toEqual({ error: "#DIV/0!" });
    expect(engine.read(2, G)).toEqual({ error: "#DIV/0!" });
    expect(engine.read(3, G)).toBe(0);
  });

  it("counts and sums with criteria on text and number columns", () => {
    const { engine, formula, base } = setup(200);
    let flagged = 0;
    let flaggedAmount = 0;
    let big = 0;
    for (let row = 0; row < 200; row++) {
      if (base(row, H) === "Flagged") {
        flagged++;
        flaggedAmount += base(row, F) as number;
      }
      if ((base(row, F) as number) > 1000) big++;
    }
    formula(0, I, '=COUNTIF(H:H, "flagged")');
    formula(1, G, '=SUMIF(H1:H200, "Flagged", F1:F200)');
    formula(2, I, '=COUNTIF(F:F, ">1000")');
    formula(3, I, '=COUNTIF(H:H, "<>Flagged")');
    expect(engine.read(0, I)).toBe(flagged);
    expect(engine.read(1, G)).toBeCloseTo(flaggedAmount, 6);
    expect(engine.read(2, I)).toBe(big);
    expect(engine.read(3, I)).toBe(200 - flagged);
  });

  it("fits results to the column: list values, numbers, text", () => {
    const { engine, formula } = setup();
    formula(0, H, '=IF(1>0, "flagged", "settled")');
    expect(engine.read(0, H)).toBe("Flagged"); // matched to the list's spelling
    formula(1, H, '="Lost"');
    expect(engine.read(1, H)).toEqual({ error: "#VALUE!" });
    formula(2, F, '="abc"');
    expect(engine.read(2, F)).toEqual({ error: "#VALUE!" });
    formula(3, C, "=0.1+0.2");
    expect(engine.read(3, C)).toBe("0.3");
    formula(4, F, "=TRUE");
    expect(engine.read(4, F)).toBe(1);
  });

  it("has the everyday functions", () => {
    const { engine, formula } = setup();
    const cases: [string, unknown][] = [
      ["=ROUND(2.345, 2)", 2.35],
      ["=ROUND(-2.5)", -3],
      ["=ROUND(1.005, 2)", 1.01],
      ["=ABS(-4)", 4],
      ['=LEN("tessera")', 7],
      ['=UPPER("a")&LOWER("B")&TRIM("  c   d ")', "Abc d"],
      ['=CONCAT("a", 1, TRUE)', "a1TRUE"],
      ["=AND(1, TRUE, 2>1)", "TRUE"],
      ["=OR(0, FALSE)", "FALSE"],
      ["=NOT(0)", "TRUE"],
      ["=YEAR(DATE(2025, 3, 14))&\"-\"&MONTH(DATE(2025,3,14))&\"-\"&DAY(DATE(2025,3,14))", "2025-3-14"],
      ['="b">"A"', "TRUE"],
      ["=2<\"1\"", "TRUE"], // numbers sort before text
    ];
    cases.forEach(([text, expected], row) => {
      formula(row, C, text); // a free-text column shows any result
      expect(String(engine.read(row, C)), text).toBe(String(expected));
    });
    formula(0, B, "=DATE(2025, 3, 14)+30");
    expect(engine.read(0, B)).toBe(Date.UTC(2025, 3, 13) / DAY_MS);
  });

  it("puts generated values back when edits and formulas are removed", () => {
    const { engine, set, formula, base } = setup();
    formula(0, G, "=F1*2");
    set(0, F, 50);
    expect(engine.read(0, G)).toBe(100);
    set(0, F, undefined);
    expect(engine.read(0, F)).toBe(base(0, F));
    expect(engine.read(0, G)).toBe((base(0, F) as number) * 2);
    set(0, G, undefined);
    expect(engine.read(0, G)).toBe(base(0, G));
    expect(engine.formulaCount).toBe(0);
    set(3, C, "Edited Co.");
    formula(4, I, "=1");
    engine.clear();
    expect(engine.read(3, C)).toBe(base(3, C));
    expect(engine.read(4, I)).toBe(base(4, I));
  });

  it("shows #ERROR! for formula text that doesn't parse", () => {
    const { engine, formula } = setup();
    formula(0, F, "=SUM(");
    expect(engine.read(0, F)).toEqual({ error: "#ERROR!" });
  });
});
