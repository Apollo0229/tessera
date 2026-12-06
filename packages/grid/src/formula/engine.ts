import type { ColumnDef, Dataset } from "../dataset.ts";
import type { CellChange } from "../edits.ts";
import { DAY_MS, isFormula, type CellValue } from "../values.ts";
import { parseFormula, type Ast, type Bounds, type ErrorCode, type RangeRef } from "./parse.ts";

export type ErrorValue = { error: ErrorCode };
/** What a formula cell shows: a value, or an error such as #DIV/0!. */
export type FormulaResult = CellValue | ErrorValue;
export type ResultUpdate = { row: number; col: number; result: FormulaResult };

export const isErrorValue = (value: unknown): value is ErrorValue => typeof value === "object" && value !== null && "error" in value;

/** A value while a formula is being evaluated. Booleans exist here but are stored as 1/0 or TRUE/FALSE. */
type Scalar = number | string | boolean | null | ErrorValue;

const err = (code: ErrorCode): ErrorValue => ({ error: code });
const VALUE = err("#VALUE!");

type Node = {
  key: number;
  row: number;
  col: number;
  ast: Ast;
  /** Single cells it reads. */
  cells: number[];
  /** Larger ranges it reads, registered per column. */
  ranges: RangeRef[];
  entries: RangeEntry[];
};
type RangeEntry = { node: Node; col: number; top: number; bottom: number };

/**
 * The formula engine. It keeps its own copy of the sheet with every edit and
 * every formula result written into the typed columns, so a SUM over a million
 * cells is one tight loop over a Float64Array rather than a million lookups.
 *
 * Recalculation is incremental. A change marks the formulas that read the
 * changed cells (directly, or through a range, found by binary search over the
 * changed rows), then the formulas that read those, and so on. Only that set is
 * evaluated, in dependency order; a formula that ends up depending on itself
 * gets #CYCLE! instead of looping.
 *
 * Framework-free and synchronous: the app runs it in a Web Worker, the tests
 * run it directly.
 */
export class FormulaEngine {
  readonly rowCount: number;
  readonly #defs: readonly ColumnDef[];
  readonly #bounds: Bounds;
  readonly #numbers: (Float64Array | undefined)[] = [];
  readonly #codes: (Uint32Array | undefined)[] = [];
  readonly #labels: string[][] = [];
  readonly #codeOf: Map<string, number>[] = [];
  /** The generated value (number or text code) of every cell written over, to put back later. */
  #originals = new Map<number, number>();
  #errors = new Map<number, ErrorCode>();
  #nodes = new Map<number, Node>();
  #cellDeps = new Map<number, Set<Node>>();
  #rangeDeps = new Map<number, Set<RangeEntry>>();

  constructor(dataset: Dataset) {
    this.rowCount = dataset.rowCount;
    this.#defs = dataset.columns;
    this.#bounds = { rowCount: dataset.rowCount, colCount: dataset.columns.length };
    dataset.data.forEach((column, col) => {
      if (column.kind === "numeric") {
        this.#numbers[col] = column.values.slice();
        this.#labels[col] = [];
        this.#codeOf[col] = new Map();
      } else {
        // Wider codes than the dataset's: edits can add any number of new labels.
        this.#codes[col] = Uint32Array.from(column.codes);
        this.#labels[col] = [...column.labels];
        this.#codeOf[col] = new Map(column.labels.map((label, code) => [label, code]));
      }
    });
  }

  get formulaCount(): number {
    return this.#nodes.size;
  }

  /** What a cell holds right now, formula results included. */
  read(row: number, col: number): FormulaResult {
    const value = this.#value(row, col);
    return typeof value === "boolean" ? Number(value) : value;
  }

  /**
   * Applies edits (values and formulas, as the edit store records them) and
   * recalculates whatever they affect. Returns the new result of every formula
   * that was evaluated.
   */
  apply(changes: readonly CellChange[]): ResultUpdate[] {
    const changed: number[] = [];
    for (const { row, col, value } of changes) {
      const key = this.#key(row, col);
      const old = this.#nodes.get(key);
      if (old) this.#unregister(old);
      this.#errors.delete(key);
      if (value === undefined) this.#restore(key, row, col);
      else if (isFormula(value)) this.#register(row, col, value.formula);
      else this.#write(row, col, value);
      changed.push(key);
    }
    return this.#recalculate(changed);
  }

  /** Back to the generated data, with no formulas. */
  clear(): void {
    for (const [key, original] of this.#originals) {
      const col = key % this.#bounds.colCount;
      const row = (key - col) / this.#bounds.colCount;
      const numbers = this.#numbers[col];
      if (numbers) numbers[row] = original;
      else this.#codes[col]![row] = original;
    }
    this.#originals.clear();
    this.#errors.clear();
    this.#nodes.clear();
    this.#cellDeps.clear();
    this.#rangeDeps.clear();
  }

  // ── Storage ───────────────────────────────────────────────────────────────

  #key(row: number, col: number) {
    return row * this.#bounds.colCount + col;
  }

  #value(row: number, col: number): Scalar {
    const code = this.#errors.size ? this.#errors.get(this.#key(row, col)) : undefined;
    if (code) return err(code);
    const numbers = this.#numbers[col];
    if (numbers) {
      const n = numbers[row]!;
      return n === n ? n : null;
    }
    const label = this.#labels[col]![this.#codes[col]![row]!]!;
    return label === "" ? null : label;
  }

  #write(row: number, col: number, value: CellValue): void {
    const key = this.#key(row, col);
    const numbers = this.#numbers[col];
    if (numbers) {
      if (!this.#originals.has(key)) this.#originals.set(key, numbers[row]!);
      numbers[row] = typeof value === "number" ? value : NaN;
      return;
    }
    const codes = this.#codes[col]!;
    if (!this.#originals.has(key)) this.#originals.set(key, codes[row]!);
    const label = value === null ? "" : String(value);
    let code = this.#codeOf[col]!.get(label);
    if (code === undefined) {
      code = this.#labels[col]!.push(label) - 1;
      this.#codeOf[col]!.set(label, code);
    }
    codes[row] = code;
  }

  #restore(key: number, row: number, col: number): void {
    const original = this.#originals.get(key);
    if (original === undefined) return;
    const numbers = this.#numbers[col];
    if (numbers) numbers[row] = original;
    else this.#codes[col]![row] = original;
    this.#originals.delete(key);
  }

  // ── Dependencies ──────────────────────────────────────────────────────────

  #register(row: number, col: number, text: string): void {
    const parsed = parseFormula(text, this.#bounds);
    // The app only saves formulas that parse; anything else (say, from a collaborator) shows #ERROR!.
    const ast: Ast = parsed.ok ? parsed.ast : { kind: "error", code: "#ERROR!" };
    const node: Node = { key: this.#key(row, col), row, col, ast, cells: [], ranges: [], entries: [] };
    this.#collect(ast, node);
    for (const key of node.cells) {
      let set = this.#cellDeps.get(key);
      if (!set) this.#cellDeps.set(key, (set = new Set()));
      set.add(node);
    }
    for (const range of node.ranges) {
      for (let c = range.left; c <= range.right; c++) {
        const entry = { node, col: c, top: range.top, bottom: range.bottom };
        let set = this.#rangeDeps.get(c);
        if (!set) this.#rangeDeps.set(c, (set = new Set()));
        set.add(entry);
        node.entries.push(entry);
      }
    }
    this.#nodes.set(node.key, node);
  }

  #collect(ast: Ast, node: Node): void {
    switch (ast.kind) {
      case "ref":
        node.cells.push(this.#key(ast.row, ast.col));
        break;
      case "range": {
        const r = ast.range;
        if (r.top === r.bottom && r.left === r.right) node.cells.push(this.#key(r.top, r.left));
        else node.ranges.push(r);
        break;
      }
      case "unary":
        this.#collect(ast.arg, node);
        break;
      case "binary":
        this.#collect(ast.left, node);
        this.#collect(ast.right, node);
        break;
      case "call":
        for (const arg of ast.args) this.#collect(arg, node);
        break;
    }
  }

  #unregister(node: Node): void {
    for (const key of node.cells) this.#cellDeps.get(key)?.delete(node);
    for (const entry of node.entries) this.#rangeDeps.get(entry.col)?.delete(entry);
    this.#nodes.delete(node.key);
  }

  /** Formulas that read any of the given cells. */
  #dependents(keys: readonly number[]): Set<Node> {
    const out = new Set<Node>();
    const colCount = this.#bounds.colCount;
    const rowsByCol = new Map<number, number[]>();
    for (const key of keys) {
      const direct = this.#cellDeps.get(key);
      if (direct) for (const node of direct) out.add(node);
      const col = key % colCount;
      if (!this.#rangeDeps.get(col)?.size) continue;
      let rows = rowsByCol.get(col);
      if (!rows) rowsByCol.set(col, (rows = []));
      rows.push((key - col) / colCount);
    }
    for (const [col, rows] of rowsByCol) {
      rows.sort((a, b) => a - b);
      for (const entry of this.#rangeDeps.get(col)!) {
        // The first changed row at or after the range's top; a hit if it's within the range.
        let lo = 0;
        let hi = rows.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (rows[mid]! < entry.top) lo = mid + 1;
          else hi = mid;
        }
        if (lo < rows.length && rows[lo]! <= entry.bottom) out.add(entry.node);
      }
    }
    return out;
  }

  #recalculate(changed: readonly number[]): ResultUpdate[] {
    // 1. Everything downstream of the changed cells, the changed formulas included.
    const dirty = new Set<Node>();
    for (const key of changed) {
      const node = this.#nodes.get(key);
      if (node) dirty.add(node);
    }
    let frontier: readonly number[] = changed;
    while (frontier.length) {
      const next: number[] = [];
      for (const node of this.#dependents(frontier)) {
        if (dirty.has(node)) continue;
        dirty.add(node);
        next.push(node.key);
      }
      frontier = next;
    }
    if (dirty.size === 0) return [];

    // 2. Dependency order, by depth-first search over dirty precedents (iterative,
    //    so a chain of 100,000 formulas can't overflow the stack).
    const dirtyByCol = new Map<number, Node[]>();
    for (const node of dirty) {
      let list = dirtyByCol.get(node.col);
      if (!list) dirtyByCol.set(node.col, (list = []));
      list.push(node);
    }
    const precedents = (node: Node): Node[] => {
      const out: Node[] = [];
      for (const key of node.cells) {
        const other = this.#nodes.get(key);
        if (other && dirty.has(other)) out.push(other);
      }
      for (const r of node.ranges) {
        for (let c = r.left; c <= r.right; c++) {
          for (const other of dirtyByCol.get(c) ?? []) if (other.row >= r.top && other.row <= r.bottom) out.push(other);
        }
      }
      return out;
    };
    const state = new Map<Node, 1 | 2>(); // 1 = on the stack, 2 = done
    const order: Node[] = [];
    const cyclic = new Set<Node>();
    for (const start of dirty) {
      if (state.has(start)) continue;
      state.set(start, 1);
      const stack = [{ node: start, deps: precedents(start), i: 0 }];
      while (stack.length) {
        const frame = stack.at(-1)!;
        if (frame.i < frame.deps.length) {
          const dep = frame.deps[frame.i++]!;
          const s = state.get(dep);
          if (s === undefined) {
            state.set(dep, 1);
            stack.push({ node: dep, deps: precedents(dep), i: 0 });
          } else if (s === 1) {
            // Back to a formula still being visited: everything on the stack from there is a loop.
            for (let j = stack.length - 1; j >= 0; j--) {
              cyclic.add(stack[j]!.node);
              if (stack[j]!.node === dep) break;
            }
          }
        } else {
          state.set(frame.node, 2);
          order.push(frame.node);
          stack.pop();
        }
      }
    }

    // 3. Evaluate in that order, writing each result into the sheet for the next to read.
    const updates: ResultUpdate[] = [];
    for (const node of order) {
      const result = cyclic.has(node) ? err("#CYCLE!") : this.#toColumn(node.col, this.#eval(node.ast));
      if (isErrorValue(result)) {
        this.#write(node.row, node.col, null);
        this.#errors.set(node.key, result.error);
      } else {
        this.#errors.delete(node.key);
        this.#write(node.row, node.col, result);
      }
      updates.push({ row: node.row, col: node.col, result });
    }
    return updates;
  }

  /** Fits a result to its column: numbers in numeric columns, an allowed value in list columns. */
  #toColumn(col: number, value: Scalar): FormulaResult {
    if (isErrorValue(value) || value === null) return value;
    const def = this.#defs[col]!;
    if (def.format === "text") {
      const text = toText(value);
      if (!def.options) return text;
      return def.options.find((option) => option.toLowerCase() === text.toLowerCase()) ?? VALUE;
    }
    if (typeof value === "boolean") return Number(value);
    if (typeof value === "string") return VALUE;
    return Number.isFinite(value) ? value : err("#NUM!");
  }

  // ── Evaluation ────────────────────────────────────────────────────────────

  #eval(ast: Ast): Scalar {
    switch (ast.kind) {
      case "number":
      case "text":
      case "boolean":
        return ast.value;
      case "error":
        return err(ast.code);
      case "ref":
        return this.#value(ast.row, ast.col);
      case "range": {
        const r = ast.range;
        return r.top === r.bottom && r.left === r.right ? this.#value(r.top, r.left) : VALUE;
      }
      case "unary": {
        const x = toNumber(this.#eval(ast.arg));
        if (isErrorValue(x)) return x;
        return ast.op === "-" ? -x : ast.op === "%" ? x / 100 : x;
      }
      case "binary":
        return binary(ast.op, this.#eval(ast.left), this.#eval(ast.right));
      case "call":
        return this.#call(ast.name, ast.args);
    }
  }

  #call(name: string, args: Ast[]): Scalar {
    const arg = (i: number) => this.#eval(args[i]!);
    switch (name) {
      case "SUM":
      case "AVERAGE":
      case "MIN":
      case "MAX":
      case "COUNT": {
        const s = this.#stats(args, name !== "COUNT");
        if (isErrorValue(s)) return s;
        if (name === "SUM") return s.sum;
        if (name === "COUNT") return s.count;
        if (name === "AVERAGE") return s.count ? s.sum / s.count : err("#DIV/0!");
        if (s.count === 0) return 0;
        return name === "MIN" ? s.min : s.max;
      }
      case "COUNTA":
        return this.#countA(args);
      case "COUNTIF":
      case "SUMIF":
      case "AVERAGEIF":
        return this.#ifRange(name, args[0]!, args[1]!, args[2]);
      case "IF": {
        const test = toBoolean(arg(0));
        if (isErrorValue(test)) return test;
        return test ? arg(1) : args.length > 2 ? arg(2) : false;
      }
      case "IFERROR": {
        const value = arg(0);
        return isErrorValue(value) ? arg(1) : value;
      }
      case "AND":
      case "OR": {
        let result = name === "AND";
        for (let i = 0; i < args.length; i++) {
          const b = toBoolean(arg(i));
          if (isErrorValue(b)) return b;
          result = name === "AND" ? result && b : result || b;
        }
        return result;
      }
      case "NOT": {
        const b = toBoolean(arg(0));
        return isErrorValue(b) ? b : !b;
      }
      case "ROUND": {
        const x = toNumber(arg(0));
        const digits = args.length > 1 ? toNumber(arg(1)) : 0;
        if (isErrorValue(x)) return x;
        if (isErrorValue(digits)) return digits;
        // Half away from zero, as in Excel; toPrecision absorbs binary noise (1.005 → 1.01).
        const f = 10 ** Math.trunc(digits);
        return (Math.sign(x) * Math.round(Number((Math.abs(x) * f).toPrecision(15)))) / f;
      }
      case "ABS": {
        const x = toNumber(arg(0));
        return isErrorValue(x) ? x : Math.abs(x);
      }
      case "CONCAT": {
        let out = "";
        for (let i = 0; i < args.length; i++) {
          const v = arg(i);
          if (isErrorValue(v)) return v;
          out += toText(v);
        }
        return out;
      }
      case "LEN":
      case "UPPER":
      case "LOWER":
      case "TRIM": {
        const v = arg(0);
        if (isErrorValue(v)) return v;
        const s = toText(v);
        if (name === "LEN") return s.length;
        if (name === "UPPER") return s.toUpperCase();
        if (name === "LOWER") return s.toLowerCase();
        return s.trim().replace(/\s+/g, " ");
      }
      case "DATE": {
        const parts = [arg(0), arg(1), arg(2)].map(toNumber);
        const bad = parts.find(isErrorValue);
        if (bad) return bad;
        const [y, m, d] = parts as number[];
        return Date.UTC(Math.trunc(y!), Math.trunc(m!) - 1, Math.trunc(d!)) / DAY_MS;
      }
      case "YEAR":
      case "MONTH":
      case "DAY": {
        const x = toNumber(arg(0));
        if (isErrorValue(x)) return x;
        const date = new Date(Math.floor(x) * DAY_MS);
        return name === "YEAR" ? date.getUTCFullYear() : name === "MONTH" ? date.getUTCMonth() + 1 : date.getUTCDate();
      }
      default:
        return err("#NAME?");
    }
  }

  /** A reference or range argument as a range, or null for any other expression. */
  #rangeOf(ast: Ast): RangeRef | null {
    if (ast.kind === "range") return ast.range;
    if (ast.kind === "ref") return { top: ast.row, bottom: ast.row, left: ast.col, right: ast.col };
    return null;
  }

  #rangeError(r: RangeRef): ErrorValue | null {
    const colCount = this.#bounds.colCount;
    for (const [key, code] of this.#errors) {
      const col = key % colCount;
      const row = (key - col) / colCount;
      if (row >= r.top && row <= r.bottom && col >= r.left && col <= r.right) return err(code);
    }
    return null;
  }

  /**
   * Sum, count, min and max of the numbers in the arguments, in one pass. Text and
   * empty cells inside ranges are skipped, as in Excel; `strict` decides whether a
   * non-numeric value given directly (not through a range) is an error.
   */
  #stats(args: Ast[], strict: boolean): { sum: number; count: number; min: number; max: number } | ErrorValue {
    let sum = 0;
    let count = 0;
    let min = Infinity;
    let max = -Infinity;
    for (const ast of args) {
      const r = this.#rangeOf(ast);
      if (r) {
        const error = this.#rangeError(r);
        if (error) return error;
        for (let c = r.left; c <= r.right; c++) {
          const values = this.#numbers[c];
          if (!values) continue; // a text column has no numbers
          for (let row = r.top; row <= r.bottom; row++) {
            const v = values[row]!;
            if (v !== v) continue;
            sum += v;
            count++;
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }
        continue;
      }
      const value = this.#eval(ast);
      if (isErrorValue(value)) return value;
      const n = strict ? toNumber(value) : typeof value === "number" ? value : null;
      if (n === null) continue;
      if (isErrorValue(n)) return n;
      sum += n;
      count++;
      if (n < min) min = n;
      if (n > max) max = n;
    }
    return { sum, count, min, max };
  }

  #countA(args: Ast[]): Scalar {
    let count = 0;
    for (const ast of args) {
      const r = this.#rangeOf(ast);
      if (!r) {
        if (this.#eval(ast) !== null) count++;
        continue;
      }
      for (let c = r.left; c <= r.right; c++) {
        const numbers = this.#numbers[c];
        if (numbers) {
          for (let row = r.top; row <= r.bottom; row++) if (numbers[row] === numbers[row]) count++;
        } else {
          const codes = this.#codes[c]!;
          const labels = this.#labels[c]!;
          for (let row = r.top; row <= r.bottom; row++) if (labels[codes[row]!] !== "") count++;
        }
      }
      for (const [key] of this.#errors) {
        const col = key % this.#bounds.colCount;
        const row = (key - col) / this.#bounds.colCount;
        if (row >= r.top && row <= r.bottom && col >= r.left && col <= r.right) count++;
      }
    }
    return count;
  }

  /** COUNTIF, SUMIF and AVERAGEIF. Text columns are tested once per distinct label, then by code. */
  #ifRange(name: string, rangeAst: Ast, criterionAst: Ast, sumAst: Ast | undefined): Scalar {
    const r = this.#rangeOf(rangeAst);
    const sumRange = sumAst ? this.#rangeOf(sumAst) : r;
    if (!r || !sumRange) return VALUE;
    const criterion = this.#eval(criterionAst);
    if (isErrorValue(criterion)) return criterion;
    const test = makeCriterion(criterion);
    let count = 0;
    let sum = 0;
    for (let j = 0; j <= r.right - r.left; j++) {
      const col = r.left + j;
      const sumValues = this.#numbers[sumRange.left + j];
      const offset = sumRange.top - r.top;
      const numbers = this.#numbers[col];
      const codes = this.#codes[col];
      const labelMatches = codes ? this.#labels[col]!.map((label) => test(label === "" ? null : label)) : null;
      for (let row = r.top; row <= r.bottom; row++) {
        let hit: boolean;
        if (numbers) {
          const v = numbers[row]!;
          hit = test(v === v ? v : null);
        } else {
          hit = labelMatches![codes![row]!]!;
        }
        if (!hit) continue;
        count++;
        if (sumValues) {
          const v = sumValues[row + offset];
          if (v !== undefined && v === v) sum += v;
        }
      }
    }
    if (name === "COUNTIF") return count;
    if (name === "SUMIF") return sum;
    return count ? sum / count : err("#DIV/0!");
  }
}

// ── Coercion and operators ─────────────────────────────────────────────────

function toNumber(v: Scalar): number | ErrorValue {
  if (typeof v === "number") return v;
  if (v === null) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    const n = Number(v.trim());
    return v.trim() !== "" && Number.isFinite(n) ? n : VALUE;
  }
  return v;
}

/** Numbers as text without floating-point noise: 0.1 + 0.2 shows as 0.3. */
const numberText = (n: number) => String(Number(n.toPrecision(15)));

function toText(v: Exclude<Scalar, ErrorValue>): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return numberText(v);
  return v;
}

function toBoolean(v: Scalar): boolean | ErrorValue {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (v === null) return false;
  if (typeof v === "string") {
    const upper = v.toUpperCase();
    return upper === "TRUE" ? true : upper === "FALSE" ? false : VALUE;
  }
  return v;
}

/** Excel's ordering: numbers < text < booleans; text ignores case; an empty cell acts as 0, "" or FALSE. */
function compare(a: Exclude<Scalar, ErrorValue>, b: Exclude<Scalar, ErrorValue>): number {
  const blank = (other: typeof a) => (typeof other === "string" ? "" : typeof other === "boolean" ? false : 0);
  if (a === null) a = blank(b);
  if (b === null) b = blank(a);
  const rank = (v: typeof a) => (typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === "string" && typeof b === "string") {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return Number(a) - Number(b);
}

function binary(op: string, a: Scalar, b: Scalar): Scalar {
  if (isErrorValue(a)) return a;
  if (isErrorValue(b)) return b;
  switch (op) {
    case "&":
      return toText(a) + toText(b);
    case "=":
      return compare(a, b) === 0;
    case "<>":
      return compare(a, b) !== 0;
    case "<":
      return compare(a, b) < 0;
    case ">":
      return compare(a, b) > 0;
    case "<=":
      return compare(a, b) <= 0;
    case ">=":
      return compare(a, b) >= 0;
  }
  const x = toNumber(a);
  const y = toNumber(b);
  if (isErrorValue(x)) return x;
  if (isErrorValue(y)) return y;
  let result: number;
  switch (op) {
    case "+":
      result = x + y;
      break;
    case "-":
      result = x - y;
      break;
    case "*":
      result = x * y;
      break;
    case "/":
      if (y === 0) return err("#DIV/0!");
      result = x / y;
      break;
    default:
      result = x ** y;
  }
  return Number.isFinite(result) ? result : err("#NUM!");
}

/**
 * A COUNTIF-style test: 5 matches the number 5; ">100", "<=0", "<>5" compare
 * numbers; "Flagged" or "<>Settled" compare text, ignoring case; "" matches empty cells.
 */
function makeCriterion(c: Exclude<Scalar, ErrorValue>): (v: number | string | null) => boolean {
  if (typeof c === "number") return (v) => v === c;
  if (c === null) return (v) => v === null;
  if (typeof c === "boolean") return () => false;
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(c)!;
  const op = m[1] ?? "=";
  const operand = m[2]!;
  const n = Number(operand);
  if (operand.trim() !== "" && Number.isFinite(n)) {
    switch (op) {
      case "=":
        return (v) => v === n;
      case "<>":
        return (v) => v !== n;
      case "<":
        return (v) => typeof v === "number" && v < n;
      case ">":
        return (v) => typeof v === "number" && v > n;
      case "<=":
        return (v) => typeof v === "number" && v <= n;
      default:
        return (v) => typeof v === "number" && v >= n;
    }
  }
  const text = operand.toLowerCase();
  const same = (v: number | string | null) => (text === "" ? v === null : typeof v === "string" && v.toLowerCase() === text);
  switch (op) {
    case "=":
      return same;
    case "<>":
      return (v) => !same(v);
    case "<":
      return (v) => typeof v === "string" && v.toLowerCase() < text;
    case ">":
      return (v) => typeof v === "string" && v.toLowerCase() > text;
    case "<=":
      return (v) => typeof v === "string" && v.toLowerCase() <= text;
    default:
      return (v) => typeof v === "string" && v.toLowerCase() >= text;
  }
}
