import { describe, expect, it } from "vitest";
import { parseTsv, toTsv } from "../src/clipboard.ts";
import { rangeBetween, rangeContains, rangeSize } from "../src/selection.ts";

describe("TSV clipboard text", () => {
  it("reads what Excel puts on the clipboard, including the trailing line break", () => {
    expect(parseTsv("a\tb\r\nc\td\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("reads a single copied cell", () => {
    expect(parseTsv("$1,234.56\r\n")).toEqual([["$1,234.56"]]);
  });

  it("keeps empty fields", () => {
    expect(parseTsv("a\t\tc")).toEqual([["a", "", "c"]]);
    expect(parseTsv("\n")).toEqual([]);
  });

  it("handles quoted fields with tabs, line breaks and quotes", () => {
    expect(parseTsv('"multi\nline"\t"say ""hi"""\tplain')).toEqual([["multi\nline", 'say "hi"', "plain"]]);
  });

  it("round-trips through toTsv", () => {
    const rows = [
      ["Elm Labs LLC", "$1,234.56", ""],
      ["tab\there", 'quote "x"', "line\nbreak"],
    ];
    expect(parseTsv(toTsv(rows))).toEqual(rows);
  });
});

describe("cell ranges", () => {
  it("normalizes corners given in any order", () => {
    expect(rangeBetween({ row: 9, col: 1 }, { row: 2, col: 4 })).toEqual({ top: 2, bottom: 9, left: 1, right: 4 });
  });

  it("knows its size and members", () => {
    const range = rangeBetween({ row: 1, col: 1 }, { row: 3, col: 2 });
    expect(rangeSize(range)).toBe(6);
    expect(rangeContains(range, 2, 2)).toBe(true);
    expect(rangeContains(range, 4, 2)).toBe(false);
  });
});
