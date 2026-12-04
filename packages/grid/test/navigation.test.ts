import { describe, expect, it } from "vitest";
import { moveCell } from "../src/navigation.ts";

const bounds = { rowCount: 1_000_001, colCount: 10, pageRows: 20 };
const from = { row: 500, col: 4 };

describe("moveCell", () => {
  it.each([
    ["ArrowUp", false, { row: 499, col: 4 }],
    ["ArrowDown", false, { row: 501, col: 4 }],
    ["ArrowLeft", false, { row: 500, col: 3 }],
    ["ArrowRight", false, { row: 500, col: 5 }],
    ["PageUp", false, { row: 480, col: 4 }],
    ["PageDown", false, { row: 520, col: 4 }],
    ["Home", false, { row: 500, col: 0 }],
    ["End", false, { row: 500, col: 9 }],
    ["Home", true, { row: 0, col: 0 }],
    ["End", true, { row: 1_000_000, col: 9 }],
    ["ArrowUp", true, { row: 0, col: 4 }],
    ["ArrowDown", true, { row: 1_000_000, col: 4 }],
  ] as const)("%s (ctrl: %s)", (key, ctrlKey, expected) => {
    expect(moveCell(from, { key, ctrlKey }, bounds)).toEqual(expected);
  });

  it("treats Cmd like Ctrl on macOS", () => {
    expect(moveCell(from, { key: "End", metaKey: true }, bounds)).toEqual({ row: 1_000_000, col: 9 });
  });

  it("stops at the edges instead of wrapping", () => {
    expect(moveCell({ row: 0, col: 0 }, { key: "ArrowUp" }, bounds)).toEqual({ row: 0, col: 0 });
    expect(moveCell({ row: 0, col: 0 }, { key: "ArrowLeft" }, bounds)).toEqual({ row: 0, col: 0 });
    expect(moveCell({ row: 5, col: 9 }, { key: "PageUp" }, bounds)).toEqual({ row: 0, col: 9 });
  });

  it("ignores keys the grid doesn't handle", () => {
    expect(moveCell(from, { key: "a" }, bounds)).toBeNull();
    expect(moveCell(from, { key: "Tab" }, bounds)).toBeNull();
  });
});
