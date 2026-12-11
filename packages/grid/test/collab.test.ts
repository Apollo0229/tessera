import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { bindEditStore, cellKey } from "../src/collab/binding.ts";
import { BroadcastProvider } from "../src/collab/broadcast.ts";
import { PEER_COLORS, intervalsContain, randomUser, rowIntervals, selectionRows } from "../src/collab/presence.ts";
import { generateDataset, getBaseValue } from "../src/dataset.ts";
import { EditStore, History, REMOTE } from "../src/edits.ts";
import type { CellInput } from "../src/values.ts";

// The engine compiles without host types; the test runner (Node) has timers.
declare function setTimeout(callback: () => void, ms: number): unknown;

const AMOUNT = 5;
const dataset = generateDataset(50, 3);
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((fn) => fn()));

let room = 0;
/** One simulated tab: its own store, history, Yjs doc and connection, in a shared room. */
const tab = (name: string) => {
  const store = new EditStore(dataset);
  const history = new History(store);
  const doc = new Y.Doc();
  const cells = doc.getMap<CellInput>("cells");
  const awareness = new Awareness(doc);
  const provider = new BroadcastProvider(doc, awareness, name);
  const unbind = bindEditStore(store, cells);
  cleanups.push(() => {
    provider.disconnect();
    unbind();
    awareness.destroy();
  });
  return { store, history, doc, cells, awareness, provider };
};
const pair = () => {
  const name = `test-${room++}`;
  const a = tab(name);
  const b = tab(name);
  a.provider.connect();
  b.provider.connect();
  return [a, b] as const;
};
/** BroadcastChannel delivers asynchronously; give it a few turns. */
const settle = () => new Promise<void>((resolve) => setTimeout(() => resolve(), 30));

describe("bindEditStore", () => {
  it("writes local edits into the shared map as one transaction", () => {
    const { store, history, cells, doc } = tab("solo");
    let transactions = 0;
    doc.on("afterTransaction", () => transactions++);
    history.commit("paste", [0, 1, 2].map((row) => ({ row, col: AMOUNT, value: { formula: `=${row}` } })));
    expect(transactions).toBe(1);
    expect(cells.get(cellKey(2, AMOUNT))).toEqual({ formula: "=2" });
    history.commit("clear", [{ row: 0, col: AMOUNT, value: null }]);
    expect(cells.get(cellKey(0, AMOUNT))).toBeNull(); // cleared, which is not the same as unedited
    history.commit("restore", [{ row: 1, col: AMOUNT, value: getBaseValue(dataset, AMOUNT, 1) }]);
    expect(cells.has(cellKey(1, AMOUNT))).toBe(false);
    store.clear();
    expect(cells.size).toBe(0);
  });

  it("applies edits from the map as remote changes, kept out of local undo", () => {
    const { store, history, cells, doc } = tab("solo");
    const origins: unknown[] = [];
    store.subscribeChanges((_, origin) => origins.push(origin));
    doc.transact(() => cells.set(cellKey(4, AMOUNT), 99), "elsewhere");
    expect(store.read(4, AMOUNT)).toBe(99);
    expect(origins).toEqual([REMOTE]);
    expect(history.undoLabel).toBeNull();
  });

  it("loads edits already in the document", () => {
    const doc = new Y.Doc();
    const cells = doc.getMap<CellInput>("cells");
    cells.set(cellKey(3, AMOUNT), 7);
    const store = new EditStore(dataset);
    bindEditStore(store, cells);
    expect(store.read(3, AMOUNT)).toBe(7);
  });

  it("shares edits made before binding, without overriding the document", () => {
    const doc = new Y.Doc();
    const cells = doc.getMap<CellInput>("cells");
    cells.set(cellKey(3, AMOUNT), 7);
    const store = new EditStore(dataset);
    store.apply([
      { row: 3, col: AMOUNT, value: 1 },
      { row: 5, col: AMOUNT, value: 2 },
      { row: 6, col: AMOUNT, value: null },
    ]);
    bindEditStore(store, cells);
    expect(cells.get(cellKey(3, AMOUNT))).toBe(7);
    expect(store.read(3, AMOUNT)).toBe(7);
    expect(cells.get(cellKey(5, AMOUNT))).toBe(2);
    expect(cells.has(cellKey(6, AMOUNT))).toBe(true);
    expect(cells.get(cellKey(6, AMOUNT))).toBeNull();
  });
});

describe("BroadcastProvider", () => {
  it("shares edits between tabs as they happen", async () => {
    const [a, b] = pair();
    a.history.commit("edit", [{ row: 0, col: AMOUNT, value: 123 }]);
    await settle();
    expect(b.store.read(0, AMOUNT)).toBe(123);
    b.history.commit("edit", [{ row: 1, col: AMOUNT, value: { formula: "=F1*2" } }]);
    await settle();
    expect(a.store.get(1, AMOUNT)).toEqual({ formula: "=F1*2" });
  });

  it("catches a late tab up on everything so far", async () => {
    const name = `test-${room++}`;
    const a = tab(name);
    a.provider.connect();
    a.history.commit("edit", [{ row: 2, col: AMOUNT, value: 5 }]);
    const b = tab(name);
    b.provider.connect();
    await settle();
    expect(b.store.read(2, AMOUNT)).toBe(5);
  });

  it("merges edits made while offline, on both sides, when reconnecting", async () => {
    const [a, b] = pair();
    b.provider.disconnect();
    a.history.commit("a", [{ row: 0, col: AMOUNT, value: 1 }]);
    b.history.commit("b", [{ row: 1, col: AMOUNT, value: 2 }]);
    await settle();
    expect(b.store.read(0, AMOUNT)).not.toBe(1);
    b.provider.connect();
    await settle();
    for (const t of [a, b]) {
      expect(t.store.read(0, AMOUNT)).toBe(1);
      expect(t.store.read(1, AMOUNT)).toBe(2);
    }
  });

  it("settles on the same value when two people change one cell at once", async () => {
    const [a, b] = pair();
    a.provider.disconnect();
    b.provider.disconnect();
    a.history.commit("a", [{ row: 0, col: AMOUNT, value: 111 }]);
    b.history.commit("b", [{ row: 0, col: AMOUNT, value: 222 }]);
    a.provider.connect();
    b.provider.connect();
    await settle();
    expect(a.store.read(0, AMOUNT)).toBe(b.store.read(0, AMOUNT));
    expect([111, 222]).toContain(a.store.read(0, AMOUNT));
  });

  it("shares who is here, and forgets someone who goes offline", async () => {
    const [a, b] = pair();
    a.awareness.setLocalState({ user: { name: "Amber Heron", color: "#e11d48" }, cursor: { row: 3, col: 2 } });
    await settle();
    expect(b.awareness.getStates().get(a.doc.clientID)).toMatchObject({ cursor: { row: 3, col: 2 } });
    a.provider.disconnect();
    await settle();
    expect(b.awareness.getStates().has(a.doc.clientID)).toBe(false);
    expect(a.awareness.getStates().has(b.doc.clientID)).toBe(false); // offline sees no one else
  });
});

describe("per-user undo", () => {
  it("undoes only this user's changes", async () => {
    const [a, b] = pair();
    a.history.commit("a", [{ row: 0, col: AMOUNT, value: 1 }]);
    b.history.commit("b", [{ row: 1, col: AMOUNT, value: 2 }]);
    await settle();
    a.history.undo();
    await settle();
    expect(b.store.read(0, AMOUNT)).toBe(getBaseValue(dataset, AMOUNT, 0));
    expect(b.store.read(1, AMOUNT)).toBe(2);
  });

  it("keeps a cell someone else changed since, and says so", async () => {
    const [a, b] = pair();
    a.history.commit("paste", [0, 1].map((row) => ({ row, col: AMOUNT, value: 1 })));
    await settle();
    b.history.commit("b", [{ row: 1, col: AMOUNT, value: 50 }]);
    await settle();
    const step = a.history.undo();
    expect(step?.kept).toBe(1);
    await settle();
    for (const t of [a, b]) {
      expect(t.store.read(0, AMOUNT)).toBe(getBaseValue(dataset, AMOUNT, 0));
      expect(t.store.read(1, AMOUNT)).toBe(50);
    }
  });
});

describe("presence helpers", () => {
  it("merges rows into intervals and finds rows in them", () => {
    const intervals = rowIntervals([9, 1, 2, 3, 5, 3]);
    expect(intervals).toEqual([1, 3, 5, 5, 9, 9]);
    expect([0, 1, 3, 4, 5, 6, 9, 10].map((row) => intervalsContain(intervals, row))).toEqual([false, true, true, false, true, false, true, false]);
  });

  it("describes a selection in stored rows, sorted or not", () => {
    expect(selectionRows(null, 10, 500_000)).toEqual([10, 500_000]);
    const order = Uint32Array.from([7, 3, 4, 0, 9]);
    expect(selectionRows(order, 0, 2)).toEqual([3, 4, 7, 7]);
    expect(selectionRows(order, 0, 4, 3)).toBeNull();
  });

  it("makes up a name and a color", () => {
    const user = randomUser(() => 0);
    expect(user.name).toBe("Amber Heron");
    expect(user.color).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("peer colors", () => {
  /** WCAG relative luminance of a #rrggbb color. */
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  it.each(PEER_COLORS)("white initials on %s meet 4.5:1", (color) => {
    expect(1.05 / (luminance(color) + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
