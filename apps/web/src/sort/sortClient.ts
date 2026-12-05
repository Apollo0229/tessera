import { sortInput, type EditStore, type SortDirection } from "@tessera/grid";
import type { SortRequest, SortResponse } from "./protocol.ts";

let worker: Worker | null = null;
let nextId = 0;
const pending = new Map<number, (response: SortResponse) => void>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./sort.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<SortResponse>) => {
      pending.get(event.data.id)?.(event.data);
      pending.delete(event.data.id);
    };
  }
  return worker;
}

/**
 * Sorts one column in the worker, edits included. Only that column is copied
 * across (8 MB for a million numbers, 4 MB of text codes), and both the copy and
 * the resulting order are transferred rather than cloned.
 */
export function sortColumn(edits: EditStore, col: number, direction: SortDirection): Promise<SortResponse> {
  const input = sortInput(edits, col);
  const id = nextId++;
  const request: SortRequest = { id, input, direction };
  const transfer = input.kind === "number" ? [input.values.buffer] : [input.codes.buffer];
  return new Promise((resolve) => {
    pending.set(id, resolve);
    getWorker().postMessage(request, transfer);
  });
}
