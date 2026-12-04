import { createRandom } from "./random.ts";

export type ColumnFormat = "id" | "date" | "text" | "integer" | "money";

export type ColumnDef = {
  key: string;
  title: string;
  format: ColumnFormat;
  /** Width in CSS pixels. */
  width: number;
};

/**
 * Column storage is columnar and typed: one Float64Array per numeric column, and
 * dictionary-encoded Uint16Array codes for repeated text. A million rows take
 * about 56 MB with no per-row objects for the garbage collector to track, and
 * sorting can copy a single column to a worker.
 */
export type ColumnData =
  | { kind: "numeric"; values: Float64Array }
  | { kind: "coded"; codes: Uint16Array; labels: readonly string[] };

export type Dataset = {
  rowCount: number;
  seed: number;
  columns: readonly ColumnDef[];
  data: readonly ColumnData[];
};

export const COLUMNS: readonly ColumnDef[] = [
  { key: "id", title: "Payment ID", format: "id", width: 132 },
  { key: "date", title: "Date", format: "date", width: 116 },
  { key: "customer", title: "Customer", format: "text", width: 232 },
  { key: "region", title: "Region", format: "text", width: 132 },
  { key: "method", title: "Method", format: "text", width: 104 },
  { key: "amount", title: "Amount", format: "money", width: 140 },
  { key: "fee", title: "Fee", format: "money", width: 104 },
  { key: "status", title: "Status", format: "text", width: 116 },
  { key: "risk", title: "Risk score", format: "integer", width: 112 },
  { key: "invoice", title: "Invoice", format: "integer", width: 120 },
];

// Fictional name parts; combinations are generated, not taken from real companies.
const NAME_A = [
  "Amber", "Birch", "Bluestem", "Cedar", "Cobalt", "Copper", "Driftwood", "Elm", "Fable", "Fern",
  "Granite", "Harbor", "Hollow", "Ironleaf", "Juniper", "Kestrel", "Lantern", "Maple", "Meadow", "Northgate",
  "Oakridge", "Orchard", "Pinecrest", "Quarry", "Redwood", "Saltmarsh", "Silverline", "Stonebridge", "Thistle", "Willow",
];
const NAME_B = [
  "Analytics", "Bakery", "Builders", "Clinic", "Dental", "Distributors", "Farms", "Fitness", "Foods", "Freight",
  "Hardware", "Health", "Imports", "Labs", "Logistics", "Media", "Motors", "Outfitters", "Partners", "Pharmacy",
  "Robotics", "Roofing", "Studios", "Supply", "Systems", "Textiles", "Tooling", "Travel", "Vineyards", "Works",
];
const NAME_C = ["Co.", "Group", "Inc.", "LLC"];
const REGIONS = ["Midwest", "Mountain", "Northeast", "Northwest", "Pacific", "Southeast", "Southwest", "Texas"];
const METHODS = ["ACH", "Card", "Check", "RTP", "Wire"];
const STATUSES = ["Flagged", "Pending", "Returned", "Settled"];

const CUSTOMERS: readonly string[] = NAME_A.flatMap((a) => NAME_B.flatMap((b) => NAME_C.map((c) => `${a} ${b} ${c}`)));

const DAY_MS = 86_400_000;
const START_DAY = Date.UTC(2024, 0, 1) / DAY_MS;
const DAY_SPAN = Date.UTC(2026, 10, 30) / DAY_MS - START_DAY + 1;

/** Generates the demo payments ledger. Deterministic for a given seed. */
export function generateDataset(rowCount: number, seed = 20261204): Dataset {
  const random = createRandom(seed);
  const pick = (n: number) => Math.floor(random() * n);

  const id = new Float64Array(rowCount);
  const date = new Float64Array(rowCount);
  const customer = new Uint16Array(rowCount);
  const region = new Uint16Array(rowCount);
  const method = new Uint16Array(rowCount);
  const amount = new Float64Array(rowCount);
  const fee = new Float64Array(rowCount);
  const status = new Uint16Array(rowCount);
  const risk = new Float64Array(rowCount);
  const invoice = new Float64Array(rowCount);

  for (let i = 0; i < rowCount; i++) {
    id[i] = i + 1;
    date[i] = START_DAY + pick(DAY_SPAN);
    customer[i] = pick(CUSTOMERS.length);
    region[i] = pick(REGIONS.length);
    const m = pick(METHODS.length);
    method[i] = m;
    // Log-normal-ish amounts: mostly hundreds to thousands, occasionally very large.
    const cents = Math.round(Math.exp(4 + random() * 7 + random() * 2) * 100);
    amount[i] = cents / 100;
    // Card payments carry a percentage fee; wires a flat one; the rest are cheap.
    fee[i] = Math.round(METHODS[m] === "Card" ? cents * 0.029 : METHODS[m] === "Wire" ? 2500 : 25) / 100;
    const r = random();
    status[i] = r < 0.02 ? 0 : r < 0.12 ? 1 : r < 0.15 ? 2 : 3;
    risk[i] = Math.min(100, Math.floor(random() * random() * 100 + (status[i] === 0 ? 60 : 0)));
    invoice[i] = 100_000 + pick(900_000);
  }

  return {
    rowCount,
    seed,
    columns: COLUMNS,
    data: [
      { kind: "numeric", values: id },
      { kind: "numeric", values: date },
      { kind: "coded", codes: customer, labels: CUSTOMERS },
      { kind: "coded", codes: region, labels: REGIONS },
      { kind: "coded", codes: method, labels: METHODS },
      { kind: "numeric", values: amount },
      { kind: "numeric", values: fee },
      { kind: "coded", codes: status, labels: STATUSES },
      { kind: "numeric", values: risk },
      { kind: "numeric", values: invoice },
    ],
  };
}

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const integer = new Intl.NumberFormat("en-US");

/** The display text for one cell. `row` is the stored row, not its sorted position. */
export function formatCell(dataset: Dataset, col: number, row: number): string {
  const column = dataset.data[col];
  const def = dataset.columns[col];
  if (!column || !def) return "";
  if (column.kind === "coded") return column.labels[column.codes[row]!] ?? "";
  const value = column.values[row]!;
  switch (def.format) {
    case "id":
      return `PAY-${String(value).padStart(7, "0")}`;
    case "date":
      return new Date(value * DAY_MS).toISOString().slice(0, 10);
    case "money":
      return money.format(value);
    case "integer":
      return def.key === "invoice" ? `INV-${value}` : integer.format(value);
    default:
      return String(value);
  }
}

/** Whether a column's text should be right-aligned (numbers line up by digit). */
export const isNumericColumn = (def: ColumnDef) => def.format === "money" || (def.format === "integer" && def.key !== "invoice");
