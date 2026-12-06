import { FormulaEngine, generateDataset } from "@tessera/grid";
import type { FormulaRequest, FormulaResponse } from "./protocol.ts";

// The DOM and WebWorker type libraries clash, so the worker scope is described
// here with just what it uses (as in the sort worker).
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<FormulaRequest>) => void) | null;
  postMessage(message: FormulaResponse): void;
};

// The worker rebuilds the same data from the seed instead of receiving 56 MB
// from the page, then follows the page's edits. Formulas are evaluated here, so a
// SUM over a million cells never blocks scrolling or typing.
let engine: FormulaEngine | null = null;

scope.onmessage = (event) => {
  const request = event.data;
  if (request.type === "init") {
    engine = new FormulaEngine(generateDataset(request.rowCount, request.seed));
    return;
  }
  if (!engine) return;
  const started = performance.now();
  let updates: FormulaResponse["updates"] = [];
  if (request.type === "clear") engine.clear();
  else updates = engine.apply(request.changes);
  scope.postMessage({ updates, formulas: engine.formulaCount, ms: performance.now() - started });
};
