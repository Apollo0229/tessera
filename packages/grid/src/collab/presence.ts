/** Who someone is, as shown on their cursor and in the presence bar. */
export type PeerUser = { name: string; color: string };

/**
 * What each person shares about where they are, in stored rows (record
 * positions), so it means the same thing however each person has sorted.
 */
export type Presence = {
  /** The active cell, or null when on a header. */
  cursor: { row: number; col: number } | null;
  /**
   * The selected cells: stored-row intervals, flattened as [start, end, start, end, …]
   * (inclusive), and the column span. A sorted view's rectangle covers scattered
   * stored rows, hence intervals.
   */
  selection: { rows: number[]; left: number; right: number } | null;
  /** True while their cell editor is open. */
  editing: boolean;
};

/** Sorts rows and merges them into inclusive intervals: [5, 1, 2, 3, 9] → [1, 3, 5, 5, 9, 9]. */
export function rowIntervals(rows: Iterable<number>): number[] {
  const sorted = Float64Array.from(rows).sort();
  const out: number[] = [];
  for (const row of sorted) {
    if (out.length && row <= out[out.length - 1]! + 1) out[out.length - 1] = Math.max(out[out.length - 1]!, row);
    else out.push(row, row);
  }
  return out;
}

/** Whether a row falls in any interval (binary search). */
export function intervalsContain(intervals: readonly number[], row: number): boolean {
  let lo = 0;
  let hi = intervals.length / 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (intervals[mid * 2 + 1]! < row) lo = mid + 1;
    else hi = mid;
  }
  return lo < intervals.length / 2 && intervals[lo * 2]! <= row;
}

/**
 * The stored rows of a block of on-screen rows (0-based, inclusive) as intervals.
 * Unsorted, that's one interval however tall. Sorted, each row is looked up, so
 * past `limit` rows only the cursor is shared (null here), keeping messages small.
 */
export function selectionRows(order: Uint32Array | null, top: number, bottom: number, limit = 2_000): number[] | null {
  if (!order) return [top, bottom];
  if (bottom - top + 1 > limit) return null;
  return rowIntervals(order.subarray(top, bottom + 1));
}

const ADJECTIVES = ["Amber", "Azure", "Coral", "Golden", "Indigo", "Jade", "Lilac", "Ruby", "Sage", "Teal", "Copper", "Violet"];
const ANIMALS = ["Heron", "Otter", "Fox", "Lynx", "Finch", "Badger", "Marten", "Wren", "Ibex", "Puffin", "Hare", "Koi"];
/** Distinct, readable on white, and none close to the grid's own indigo. */
/** Dark enough for white text (4.5:1 or more), and distinct from each other. */
export const PEER_COLORS = ["#be123c", "#c2410c", "#a16207", "#15803d", "#0f766e", "#0369a1", "#a21caf", "#7e22ce"];

/** A random name and color for someone who hasn't chosen one. */
export function randomUser(random: () => number = Math.random): PeerUser {
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  return { name: `${pick(ADJECTIVES)} ${pick(ANIMALS)}`, color: pick(PEER_COLORS) };
}
