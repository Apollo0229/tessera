export type SortDirection = "asc" | "desc";

/**
 * Row order for a numeric column. Stable: equal values keep their original order,
 * in both directions, so re-sorting never shuffles ties.
 */
export function sortByNumber(values: Float64Array, direction: SortDirection): Uint32Array {
  const order = identityOrder(values.length);
  const sign = direction === "asc" ? 1 : -1;
  order.sort((a, b) => (values[a]! - values[b]!) * sign || a - b);
  return order;
}

/**
 * Row order for a dictionary-encoded text column, by label. A counting sort:
 * linear time and stable, so a million rows take a few milliseconds.
 */
export function sortByCode(codes: Uint16Array, labels: readonly string[], direction: SortDirection): Uint32Array {
  // Rank each code by its label's alphabetical position.
  const byLabel = labels.map((_, code) => code).sort((a, b) => labels[a]!.localeCompare(labels[b]!));
  if (direction === "desc") byLabel.reverse();
  const rank = new Uint32Array(labels.length);
  byLabel.forEach((code, position) => (rank[code] = position));

  const counts = new Uint32Array(labels.length + 1);
  for (let i = 0; i < codes.length; i++) counts[rank[codes[i]!]! + 1]!++;
  for (let r = 1; r < counts.length; r++) counts[r]! += counts[r - 1]!;

  const order = new Uint32Array(codes.length);
  for (let i = 0; i < codes.length; i++) order[counts[rank[codes[i]!]!]!++] = i;
  return order;
}

export function identityOrder(length: number): Uint32Array {
  const order = new Uint32Array(length);
  for (let i = 0; i < length; i++) order[i] = i;
  return order;
}
