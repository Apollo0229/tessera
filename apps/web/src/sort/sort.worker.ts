import { sortByCode, sortByNumber } from "@tessera/grid";
import type { SortRequest, SortResponse } from "./protocol.ts";

// The app compiles against the DOM types, which clash with the WebWorker ones,
// so the worker's global scope is described here with just what it uses.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SortRequest>) => void) | null;
  postMessage(message: SortResponse, transfer: Transferable[]): void;
};

// Sorting a million rows takes long enough to drop frames, so it runs here,
// off the main thread. The page keeps scrolling while it works.
scope.onmessage = (event) => {
  const request = event.data;
  const started = performance.now();
  const order =
    request.kind === "number"
      ? sortByNumber(request.values, request.direction)
      : sortByCode(request.codes, request.labels, request.direction);
  scope.postMessage({ id: request.id, order, ms: performance.now() - started }, [order.buffer]);
};
