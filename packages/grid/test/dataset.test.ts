import { describe, expect, it } from "vitest";
import { formatCell, generateDataset } from "../src/dataset.ts";

describe("generateDataset", () => {
  it("is deterministic for a seed, so every collaborator sees the same data", () => {
    const a = generateDataset(1_000, 42);
    const b = generateDataset(1_000, 42);
    for (let col = 0; col < a.columns.length; col++) {
      for (const row of [0, 1, 500, 999]) expect(formatCell(a, col, row)).toBe(formatCell(b, col, row));
    }
  });

  it("differs for a different seed", () => {
    const a = generateDataset(100, 1);
    const b = generateDataset(100, 2);
    const amounts = (ds: typeof a) => Array.from({ length: 100 }, (_, row) => formatCell(ds, 5, row));
    expect(amounts(a)).not.toEqual(amounts(b));
  });

  it("formats every column as display text", () => {
    const ds = generateDataset(10, 42);
    const row = ds.columns.map((_, col) => formatCell(ds, col, 0));
    expect(row[0]).toBe("PAY-0000001");
    expect(row[1]).toMatch(/^202[4-6]-\d\d-\d\d$/);
    expect(row[5]).toMatch(/^\$[\d,]+\.\d\d$/);
    expect(row[9]).toMatch(/^INV-\d{6}$/);
    expect(row.every((text) => text.length > 0)).toBe(true);
  });

  it("generates a million rows", () => {
    const ds = generateDataset(1_000_000);
    expect(ds.rowCount).toBe(1_000_000);
    expect(formatCell(ds, 0, 999_999)).toBe("PAY-1000000");
  });
});
