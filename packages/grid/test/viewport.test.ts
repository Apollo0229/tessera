import { describe, expect, it } from "vitest";
import { computeViewport, scrollGeometry, scrollTopToReveal } from "../src/viewport.ts";

const base = { rowHeight: 32, viewportHeight: 640 };

describe("scrollGeometry", () => {
  it("is native (ratio 1) when the rows fit under the cap", () => {
    const g = scrollGeometry({ ...base, rowCount: 10_000 });
    expect(g.scrollHeight).toBe(320_000);
    expect(g.ratio).toBe(1);
  });

  it("caps a million rows and maps the scrollbar onto the full content", () => {
    const g = scrollGeometry({ ...base, rowCount: 1_000_000 });
    expect(g.contentHeight).toBe(32_000_000);
    expect(g.scrollHeight).toBe(8_000_000);
    expect(g.ratio).toBeCloseTo((32_000_000 - 640) / (8_000_000 - 640), 10);
  });

  it("handles an empty grid", () => {
    expect(scrollGeometry({ ...base, rowCount: 0 })).toMatchObject({ scrollHeight: 0, maxScrollTop: 0, ratio: 1 });
  });
});

describe("computeViewport", () => {
  it("renders the first screen plus overscan at the top", () => {
    const v = computeViewport({ ...base, rowCount: 1_000_000, scrollTop: 0, overscan: 4 });
    expect(v).toMatchObject({ first: 0, firstVisible: 0, lastVisible: 20, last: 24, firstTop: 0 });
  });

  it("reaches the very last row when scrolled to the bottom of a capped grid", () => {
    const { maxScrollTop } = scrollGeometry({ ...base, rowCount: 1_000_000 });
    const v = computeViewport({ ...base, rowCount: 1_000_000, scrollTop: maxScrollTop, overscan: 0 });
    expect(v.lastVisible).toBe(1_000_000);
    expect(v.firstVisible).toBe(1_000_000 - 20);
  });

  it("keeps the row offset small at any depth, so transforms stay precise", () => {
    const v = computeViewport({ ...base, rowCount: 1_000_000, scrollTop: 5_123_457, overscan: 6 });
    expect(Math.abs(v.firstTop)).toBeLessThanOrEqual(7 * 32);
  });

  it("clamps out-of-range scroll positions", () => {
    const v = computeViewport({ ...base, rowCount: 100, scrollTop: -50 });
    expect(v.firstVisible).toBe(0);
  });
});

describe("scrollTopToReveal", () => {
  const input = { ...base, rowCount: 1_000_000 };

  it("leaves the scroll position alone when the row is already visible", () => {
    expect(scrollTopToReveal({ ...input, scrollTop: 0, row: 5 })).toBe(0);
  });

  it.each([0, 1, 19, 20, 777_777, 999_999])("brings row %i fully into view from anywhere", (row) => {
    for (const scrollTop of [0, 3_000_000, 7_999_360]) {
      const next = scrollTopToReveal({ ...input, scrollTop, row });
      const v = computeViewport({ ...input, scrollTop: next, overscan: 0 });
      expect(row * 32).toBeGreaterThanOrEqual(v.realTop);
      expect(row * 32 + 32).toBeLessThanOrEqual(v.realTop + 640 + 1e-6);
    }
  });
});
