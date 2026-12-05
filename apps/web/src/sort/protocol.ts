import type { SortDirection, SortInput } from "@tessera/grid";

export type SortRequest = { id: number; input: SortInput; direction: SortDirection };

export type SortResponse = { id: number; order: Uint32Array; ms: number };
