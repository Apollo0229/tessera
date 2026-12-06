import type { EditStore } from "@tessera/grid";
import type { FormulaRequest, FormulaResponse } from "./protocol.ts";

export type RecalcStats = { formulas: number; evaluated: number; ms: number };

/**
 * Starts a formula worker for one edit store and keeps it in step: every edit
 * goes to the worker, and every result comes back into the store, which
 * re-renders the cells that show it. Returns a function that stops the worker.
 */
export function connectFormulas(edits: EditStore, onRecalc: (stats: RecalcStats) => void): () => void {
  const worker = new Worker(new URL("./formula.worker.ts", import.meta.url), { type: "module" });
  const send = (request: FormulaRequest) => worker.postMessage(request);

  worker.onmessage = (event: MessageEvent<FormulaResponse>) => {
    const { updates, formulas, ms } = event.data;
    edits.setResults(updates);
    if (updates.length) onRecalc({ formulas, evaluated: updates.length, ms });
  };

  send({ type: "init", rowCount: edits.dataset.rowCount, seed: edits.dataset.seed });
  const existing = edits.changes();
  if (existing.length) send({ type: "apply", changes: existing });
  const stop = edits.subscribeChanges((changes) => send(changes ? { type: "apply", changes } : { type: "clear" }));

  return () => {
    stop();
    worker.terminate();
  };
}
