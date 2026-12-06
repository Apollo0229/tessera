import type { ColumnDef } from "./dataset.ts";

/**
 * What a cell holds. Numbers for numeric columns (dates are whole days since
 * 1970-01-01, money is dollars), text for text columns, null for an empty cell.
 */
export type CellValue = number | string | null;

/** A formula as typed, e.g. "=SUM(F1:F10)". Its result is computed separately, in a worker. */
export type Formula = { formula: string };

/** What a cell was set to: a plain value or a formula. */
export type CellInput = CellValue | Formula;

export const isFormula = (input: CellInput | undefined): input is Formula => typeof input === "object" && input !== null;

export const sameInput = (a: CellInput | undefined, b: CellInput | undefined) =>
  a === b || (isFormula(a) && isFormula(b) && a.formula === b.formula);

export const DAY_MS = 86_400_000;

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const integer = new Intl.NumberFormat("en-US");

/** The text a cell shows. */
export function formatValue(def: ColumnDef, value: CellValue): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  switch (def.format) {
    case "id":
      return `PAY-${String(value).padStart(7, "0")}`;
    case "date":
      return new Date(value * DAY_MS).toISOString().slice(0, 10);
    case "money":
      return money.format(value);
    case "integer":
      return def.prefix ? `${def.prefix}${value}` : integer.format(value);
    default:
      return String(value);
  }
}

/** The text the editor starts with: like the display, but without currency symbols or separators. */
export function editText(def: ColumnDef, value: CellValue): string {
  if (value === null) return "";
  if (typeof value === "number" && def.format === "money") return value.toFixed(2);
  if (typeof value === "number" && def.format === "integer" && !def.prefix) return String(value);
  return formatValue(def, value);
}

export type ParseResult = { ok: true; value: CellValue } | { ok: false; error: string };

const fail = (error: string): ParseResult => ({ ok: false, error });

/**
 * Turns typed or pasted text into a cell value for a column, or explains why it
 * can't. Accepts the forms people actually paste from spreadsheets: "$1,234.56",
 * "(12.00)" for negatives, "3/14/2025" as well as "2025-03-14", any letter case
 * for list values. Empty text clears the cell.
 */
export function parseInput(def: ColumnDef, raw: string): ParseResult {
  if (def.readOnly) return fail(`${def.title} can't be edited.`);
  const text = raw.trim();
  if (text === "") return { ok: true, value: null };

  switch (def.format) {
    case "date": {
      const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
      const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
      const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : us ? [us[3], us[1], us[2]] : [];
      if (!y || !m || !d) return fail("Enter a date like 2025-03-14 or 3/14/2025.");
      const ms = Date.UTC(Number(y), Number(m) - 1, Number(d));
      const date = new Date(ms);
      if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) {
        return fail(`${text} isn't a real date.`);
      }
      return { ok: true, value: ms / DAY_MS };
    }
    case "money": {
      const negative = /^\(.*\)$/.test(text) || text.startsWith("-");
      const digits = text.replace(/^\(|\)$/g, "").replace(/^-/, "").replace(/^\$/, "").replace(/,/g, "");
      if (!/^\d+(\.\d+)?$|^\.\d+$/.test(digits)) return fail("Enter an amount like 1234.56 or $1,234.56.");
      const cents = Math.round(Number(digits) * 100);
      return { ok: true, value: (negative ? -cents : cents) / 100 };
    }
    case "integer": {
      const body = def.prefix && text.toUpperCase().startsWith(def.prefix) ? text.slice(def.prefix.length) : text;
      const plain = body.replace(/,/g, "");
      if (!/^-?\d+$/.test(plain)) return fail(`Enter a whole number${def.prefix ? `, like ${def.prefix}123456` : ""}.`);
      const n = Number(plain);
      if (def.min !== undefined && n < def.min) return fail(`${def.title} can't be below ${def.min}.`);
      if (def.max !== undefined && n > def.max) return fail(`${def.title} can't be above ${def.max}.`);
      return { ok: true, value: n };
    }
    case "text": {
      if (!def.options) return text.length > 200 ? fail("Keep it under 200 characters.") : { ok: true, value: text };
      const match = def.options.find((option) => option.toLowerCase() === text.toLowerCase());
      return match ? { ok: true, value: match } : fail(`Use one of: ${def.options.join(", ")}.`);
    }
    default:
      return fail(`${def.title} can't be edited.`);
  }
}
