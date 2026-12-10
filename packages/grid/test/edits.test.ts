import { describe, expect, it } from "vitest";
import { generateDataset, getBaseValue } from "../src/dataset.ts";
import { EditStore, History } from "../src/edits.ts";

const AMOUNT = 5;
const STATUS = 7;

const setup = () => {
  const dataset = generateDataset(100, 1);
  const store = new EditStore(dataset);
  return { dataset, store, history: new History(store) };
};

describe("EditStore", () => {
  it("reads edits over the generated data", () => {
    const { dataset, store } = setup();
    store.apply([{ row: 3, col: AMOUNT, value: 99 }]);
    expect(store.read(3, AMOUNT)).toBe(99);
    expect(store.read(4, AMOUNT)).toBe(getBaseValue(dataset, AMOUNT, 4));
    expect(store.size).toBe(1);
  });

  it("forgets an edit that puts the generated value back", () => {
    const { dataset, store } = setup();
    store.apply([{ row: 3, col: AMOUNT, value: 99 }]);
    store.apply([{ row: 3, col: AMOUNT, value: getBaseValue(dataset, AMOUNT, 3) }]);
    expect(store.has(3, AMOUNT)).toBe(false);
    expect(store.size).toBe(0);
  });

  it("keeps an emptied cell as an edit", () => {
    const { store } = setup();
    store.apply([{ row: 0, col: STATUS, value: null }]);
    expect(store.read(0, STATUS)).toBeNull();
    expect(store.size).toBe(1);
  });

  it("notifies subscribers and bumps the version", () => {
    const { store } = setup();
    let calls = 0;
    const unsubscribe = store.subscribe(() => calls++);
    const before = store.version;
    store.apply([{ row: 1, col: AMOUNT, value: 5 }]);
    unsubscribe();
    store.apply([{ row: 2, col: AMOUNT, value: 5 }]);
    expect(calls).toBe(1);
    expect(store.version).toBe(before + 2);
  });
});

describe("History", () => {
  it("undoes and redoes a multi-cell change as one step", () => {
    const { dataset, store, history } = setup();
    const original = [0, 1, 2].map((row) => store.read(row, AMOUNT));
    history.commit("paste 3 cells", [0, 1, 2].map((row) => ({ row, col: AMOUNT, value: 1 })));
    expect([0, 1, 2].map((row) => store.read(row, AMOUNT))).toEqual([1, 1, 1]);

    expect(history.undo()?.transaction.label).toBe("paste 3 cells");
    expect([0, 1, 2].map((row) => store.read(row, AMOUNT))).toEqual(original);
    expect(store.size).toBe(0);

    history.redo();
    expect([0, 1, 2].map((row) => store.read(row, AMOUNT))).toEqual([1, 1, 1]);
    expect(getBaseValue(dataset, AMOUNT, 0)).toBe(original[0]);
  });

  it("restores earlier edits on undo, not just the generated value", () => {
    const { store, history } = setup();
    history.commit("first", [{ row: 0, col: AMOUNT, value: 10 }]);
    history.commit("second", [{ row: 0, col: AMOUNT, value: 20 }]);
    history.undo();
    expect(store.read(0, AMOUNT)).toBe(10);
  });

  it("records nothing when a change doesn't change anything", () => {
    const { dataset, history } = setup();
    expect(history.commit("same", [{ row: 0, col: AMOUNT, value: getBaseValue(dataset, AMOUNT, 0) }])).toBeNull();
    expect(history.undoLabel).toBeNull();
  });

  it("drops the redo stack after a new change", () => {
    const { history } = setup();
    history.commit("a", [{ row: 0, col: AMOUNT, value: 1 }]);
    history.undo();
    expect(history.redoLabel).toBe("a");
    history.commit("b", [{ row: 1, col: AMOUNT, value: 2 }]);
    expect(history.redoLabel).toBeNull();
  });

  it("keeps at most `limit` steps", () => {
    const { store } = setup();
    const history = new History(store, 3);
    for (let i = 1; i <= 5; i++) history.commit(`step ${i}`, [{ row: 0, col: AMOUNT, value: i }]);
    let undone = 0;
    while (history.undo()) undone++;
    expect(undone).toBe(3);
    expect(store.read(0, AMOUNT)).toBe(2);
  });
});

describe("formulas in the edit store", () => {
  it("shows a formula's result once it arrives, and its error code if it fails", () => {
    const { store } = setup();
    store.apply([{ row: 0, col: AMOUNT, value: { formula: "=1+1" } }]);
    expect(store.read(0, AMOUNT)).toBeNull();
    expect(store.formulaState(0, AMOUNT)).toBe("pending");
    store.setResults([{ row: 0, col: AMOUNT, result: 2 }]);
    expect(store.read(0, AMOUNT)).toBe(2);
    expect(store.formulaState(0, AMOUNT)).toBe("ok");
    store.setResults([{ row: 0, col: AMOUNT, result: { error: "#DIV/0!" } }]);
    expect(store.read(0, AMOUNT)).toBe("#DIV/0!");
    expect(store.formulaState(0, AMOUNT)).toBe("error");
    expect(store.formulaCount).toBe(1);
  });

  it("drops a result when the formula is replaced, and ignores results for plain cells", () => {
    const { store } = setup();
    store.apply([{ row: 0, col: AMOUNT, value: { formula: "=1" } }]);
    store.setResults([{ row: 0, col: AMOUNT, result: 1 }]);
    store.apply([{ row: 0, col: AMOUNT, value: { formula: "=2" } }]);
    expect(store.formulaState(0, AMOUNT)).toBe("pending");
    store.apply([{ row: 0, col: AMOUNT, value: 5 }]);
    store.setResults([{ row: 0, col: AMOUNT, result: 2 }]);
    expect(store.read(0, AMOUNT)).toBe(5);
    expect(store.formulaCount).toBe(0);
  });

  it("reports the edits themselves to change listeners, and null on clear", () => {
    const { store } = setup();
    const seen: unknown[] = [];
    const stop = store.subscribeChanges((changes) => seen.push(changes));
    store.apply([{ row: 1, col: AMOUNT, value: { formula: "=F1" } }]);
    store.setResults([{ row: 1, col: AMOUNT, result: 3 }]); // results are not changes
    store.clear();
    stop();
    store.apply([{ row: 1, col: AMOUNT, value: 1 }]);
    expect(seen).toEqual([[{ row: 1, col: AMOUNT, value: { formula: "=F1" } }], null]);
    expect(store.changes()).toEqual([{ row: 1, col: AMOUNT, value: 1 }]);
  });

  it("treats the same formula typed again as no change", () => {
    const { history } = setup();
    expect(history.commit("a", [{ row: 0, col: AMOUNT, value: { formula: "=1" } }])).not.toBeNull();
    expect(history.commit("b", [{ row: 0, col: AMOUNT, value: { formula: "=1" } }])).toBeNull();
    expect(history.undo()?.transaction.label).toBe("a");
  });
});
