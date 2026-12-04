import type { SortDirection } from "@tessera/grid";

export type SortRequest =
  | { id: number; kind: "number"; values: Float64Array; direction: SortDirection }
  | { id: number; kind: "code"; codes: Uint16Array; labels: readonly string[]; direction: SortDirection };

export type SortResponse = { id: number; order: Uint32Array; ms: number };
