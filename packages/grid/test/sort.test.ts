import { describe, expect, it } from "vitest";
import { generateDataset } from "../src/dataset.ts";
import { EditStore } from "../src/edits.ts";
import { sortByCode, sortByNumber, sortInput, sortRows } from "../src/sort.ts";

describe("sortByNumber", () => {
  const values = new Float64Array([3, 1, 2, 1, 3]);

  it("sorts ascending and keeps ties in their original order", () => {
    expect([...sortByNumber(values, "asc")]).toEqual([1, 3, 2, 0, 4]);
  });

  it("sorts descending and still keeps ties in their original order", () => {
    expect([...sortByNumber(values, "desc")]).toEqual([0, 4, 2, 1, 3]);
  });
});

describe("sortByCode", () => {
  const labels = ["Pending", "Flagged", "Settled"];
  const codes = new Uint16Array([2, 0, 1, 0, 2, 1]);

  it("orders by label text, not by code, and is stable", () => {
    // Flagged (1): rows 2, 5 · Pending (0): rows 1, 3 · Settled (2): rows 0, 4
    expect([...sortByCode(codes, labels, "asc")]).toEqual([2, 5, 1, 3, 0, 4]);
  });

  it("reverses the label order for descending, still stable", () => {
    expect([...sortByCode(codes, labels, "desc")]).toEqual([0, 4, 1, 3, 2, 5]);
  });
});

describe("on the demo dataset", () => {
  const ds = generateDataset(50_000, 7);

  it("produces a permutation that is ordered by the column", () => {
    const amount = ds.data[5];
    if (amount?.kind !== "numeric") throw new Error("amount should be numeric");
    const order = sortByNumber(amount.values, "asc");
    expect(new Set(order).size).toBe(ds.rowCount);
    for (let i = 1; i < order.length; i++) {
      expect(amount.values[order[i]!]!).toBeGreaterThanOrEqual(amount.values[order[i - 1]!]!);
    }
  });
});

describe("empty cells", () => {
  it("sort last in both directions for numbers", () => {
    const values = new Float64Array([2, NaN, 1, NaN, 3]);
    expect([...sortByNumber(values, "asc")]).toEqual([2, 0, 4, 1, 3]);
    expect([...sortByNumber(values, "desc")]).toEqual([4, 0, 2, 1, 3]);
  });

  it("sort last in both directions for text", () => {
    const labels = ["b", "", "a"];
    const codes = new Uint16Array([0, 1, 2, 1]);
    expect([...sortByCode(codes, labels, "asc")]).toEqual([2, 0, 1, 3]);
    expect([...sortByCode(codes, labels, "desc")]).toEqual([0, 2, 1, 3]);
  });
});

describe("sortInput", () => {
  it("sorts what the grid shows, edits included, without touching the dataset", () => {
    const ds = generateDataset(1_000, 3);
    const store = new EditStore(ds);
    store.apply([
      { row: 500, col: 5, value: -1 },
      { row: 600, col: 5, value: null },
      { row: 10, col: 7, value: "Zzz new status" },
    ]);
    const amounts = sortRows(sortInput(store, 5), "asc");
    expect(amounts[0]).toBe(500);
    expect(amounts[amounts.length - 1]).toBe(600);
    const statuses = sortRows(sortInput(store, 7), "desc");
    expect(statuses[0]).toBe(10);
    const original = ds.data[5];
    if (original?.kind !== "numeric") throw new Error("amount should be numeric");
    expect(original.values[500]).not.toBe(-1);
  });
});

describe("sortByNumber matches a comparison sort", () => {
  /** The straightforward definition: by value, ties by row, empties last. */
  const reference = (values: Float64Array, direction: "asc" | "desc") => {
    const sign = direction === "asc" ? 1 : -1;
    return [...values.keys()].sort((a, b) => {
      const [x, y] = [values[a]!, values[b]!];
      if (x !== x || y !== y) return x !== x && y !== y ? a - b : x !== x ? 1 : -1;
      return (x - y) * sign || a - b;
    });
  };
  let seed = 12345;
  const random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);

  const cases: Record<string, () => number> = {
    "amounts with cents": () => Math.round(random() * 1e7) / 100,
    "signed, with many ties": () => Math.floor(random() * 21) - 10,
    "tiny, huge and special": () =>
      [0, -0, NaN, Infinity, -Infinity, Number.MIN_VALUE, -Number.MIN_VALUE, Number.MAX_VALUE, 1e-300, -1e300, 0.1, -0.1][Math.floor(random() * 12)]!,
    "wide range": () => (random() - 0.5) * 10 ** Math.floor(random() * 40 - 20),
    "integers only (skips the low passes)": () => Math.floor(random() * 1000),
  };

  for (const [name, next] of Object.entries(cases)) {
    it(name, () => {
      const values = Float64Array.from({ length: 5000 }, next);
      expect([...sortByNumber(values, "asc")]).toEqual(reference(values, "asc"));
      expect([...sortByNumber(values, "desc")]).toEqual(reference(values, "desc"));
    });
  }

  it("handles empty input, one row and all-empty columns", () => {
    expect([...sortByNumber(new Float64Array(0), "asc")]).toEqual([]);
    expect([...sortByNumber(new Float64Array([4]), "desc")]).toEqual([0]);
    expect([...sortByNumber(new Float64Array([NaN, NaN, NaN]), "asc")]).toEqual([0, 1, 2]);
    expect([...sortByNumber(new Float64Array([7, 7, 7]), "desc")]).toEqual([0, 1, 2]);
  });
});
