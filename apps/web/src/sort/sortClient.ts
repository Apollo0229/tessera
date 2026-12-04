import type { Dataset, SortDirection } from "@tessera/grid";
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
 * Sorts one column in the worker. Only that column is copied across (8 MB for a
 * million numbers, 2 MB for coded text), and the resulting order comes back as a
 * transferred buffer, so nothing large is cloned on the way back.
 */
export function sortColumn(dataset: Dataset, col: number, direction: SortDirection): Promise<SortResponse> {
  const column = dataset.data[col];
  if (!column) return Promise.reject(new Error(`No column ${col}`));
  const id = nextId++;
  const request: SortRequest =
    column.kind === "numeric"
      ? { id, kind: "number", values: column.values.slice(), direction }
      : { id, kind: "code", codes: column.codes.slice(), labels: column.labels, direction };
  const transfer = request.kind === "number" ? [request.values.buffer] : [request.codes.buffer];
  return new Promise((resolve) => {
    pending.set(id, resolve);
    getWorker().postMessage(request, transfer);
  });
}
