import { describe, expect, it } from "vitest";
import { COLUMNS } from "../src/dataset.ts";
import { editText, formatValue, parseInput } from "../src/values.ts";

const col = (key: string) => COLUMNS.find((c) => c.key === key)!;
const ok = (key: string, text: string) => {
  const result = parseInput(col(key), text);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const error = (key: string, text: string) => {
  const result = parseInput(col(key), text);
  return result.ok ? null : result.error;
};

describe("parseInput", () => {
  it("refuses to edit read-only columns", () => {
    expect(error("id", "PAY-1")).toMatch(/can't be edited/);
  });

  it("clears a cell on empty input", () => {
    expect(ok("amount", "   ")).toBeNull();
    expect(ok("customer", "")).toBeNull();
  });

  it("reads money the way spreadsheets write it", () => {
    expect(ok("amount", "1234.5")).toBe(1234.5);
    expect(ok("amount", "$1,234.56")).toBe(1234.56);
    expect(ok("amount", "-12")).toBe(-12);
    expect(ok("amount", "(1,000.00)")).toBe(-1000);
    expect(ok("amount", ".5")).toBe(0.5);
    expect(ok("amount", "0.105")).toBe(0.11);
    expect(error("amount", "12abc")).toMatch(/amount/);
  });

  it("reads ISO and US dates and rejects impossible ones", () => {
    expect(ok("date", "2025-03-14")).toBe(Date.UTC(2025, 2, 14) / 86_400_000);
    expect(ok("date", "3/14/2025")).toBe(Date.UTC(2025, 2, 14) / 86_400_000);
    expect(error("date", "2025-02-30")).toMatch(/isn't a real date/);
    expect(error("date", "March 14")).toMatch(/Enter a date/);
  });

  it("checks whole numbers against the column's limits", () => {
    expect(ok("risk", "42")).toBe(42);
    expect(error("risk", "101")).toMatch(/above 100/);
    expect(error("risk", "-1")).toMatch(/below 0/);
    expect(error("risk", "4.5")).toMatch(/whole number/);
  });

  it("accepts an invoice with or without its prefix", () => {
    expect(ok("invoice", "INV-123456")).toBe(123456);
    expect(ok("invoice", "inv-42")).toBe(42);
    expect(ok("invoice", "777")).toBe(777);
  });

  it("matches list values in any case and returns the canonical spelling", () => {
    expect(ok("status", "settled")).toBe("Settled");
    expect(ok("method", "WIRE")).toBe("Wire");
    expect(error("status", "Done")).toBe("Use one of: Flagged, Pending, Returned, Settled.");
  });

  it("takes free text for customers, trimmed", () => {
    expect(ok("customer", "  Acme Testing Co.  ")).toBe("Acme Testing Co.");
    expect(error("customer", "x".repeat(201))).toMatch(/200/);
  });
});

describe("formatValue and editText", () => {
  it("round-trips every editable column through the editor text", () => {
    const samples: [string, number | string][] = [
      ["date", 20_000],
      ["amount", 1234.5],
      ["fee", 0.25],
      ["risk", 7],
      ["invoice", 123456],
      ["status", "Pending"],
      ["customer", "Elm Labs LLC"],
    ];
    for (const [key, value] of samples) expect(ok(key, editText(col(key), value))).toBe(value);
  });

  it("shows money with a symbol but edits it without one", () => {
    expect(formatValue(col("amount"), 1234.5)).toBe("$1,234.50");
    expect(editText(col("amount"), 1234.5)).toBe("1234.50");
  });

  it("shows empty cells as empty text", () => {
    expect(formatValue(col("amount"), null)).toBe("");
    expect(editText(col("amount"), null)).toBe("");
  });
});
