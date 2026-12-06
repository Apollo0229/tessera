import { columnIndex, columnLetter } from "./address.ts";

export type ErrorCode = "#DIV/0!" | "#VALUE!" | "#REF!" | "#NAME?" | "#NUM!" | "#N/A" | "#CYCLE!" | "#ERROR!";

/** The size of the sheet a formula is checked against. */
export type Bounds = { rowCount: number; colCount: number };

/** Inclusive, zero-based. Rows are stored rows. */
export type RangeRef = { top: number; left: number; bottom: number; right: number };

export type BinaryOp = "+" | "-" | "*" | "/" | "^" | "&" | "=" | "<>" | "<" | ">" | "<=" | ">=";

export type Ast =
  | { kind: "number"; value: number }
  | { kind: "text"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "error"; code: ErrorCode }
  | { kind: "ref"; row: number; col: number }
  | { kind: "range"; range: RangeRef }
  | { kind: "unary"; op: "-" | "+" | "%"; arg: Ast }
  | { kind: "binary"; op: BinaryOp; left: Ast; right: Ast }
  | { kind: "call"; name: string; args: Ast[] };

/** Every function the engine knows, with its smallest and largest argument count. */
export const FUNCTIONS: Readonly<Record<string, readonly [min: number, max: number]>> = {
  SUM: [1, 255],
  AVERAGE: [1, 255],
  MIN: [1, 255],
  MAX: [1, 255],
  COUNT: [1, 255],
  COUNTA: [1, 255],
  COUNTIF: [2, 2],
  SUMIF: [2, 3],
  AVERAGEIF: [2, 3],
  IF: [2, 3],
  IFERROR: [2, 2],
  AND: [1, 255],
  OR: [1, 255],
  NOT: [1, 1],
  ROUND: [1, 2],
  ABS: [1, 1],
  CONCAT: [1, 255],
  LEN: [1, 1],
  UPPER: [1, 1],
  LOWER: [1, 1],
  TRIM: [1, 1],
  DATE: [3, 3],
  YEAR: [1, 1],
  MONTH: [1, 1],
  DAY: [1, 1],
};

const ERROR_CODES: readonly ErrorCode[] = ["#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#CYCLE!", "#ERROR!"];

export const MAX_FORMULA_LENGTH = 1000;

// ── Tokens ────────────────────────────────────────────────────────────────

type Span = { start: number; end: number };
type Token =
  | ({ type: "number"; value: number } & Span)
  | ({ type: "text"; value: string } & Span)
  | ({ type: "ref"; col: number; row: number; colAbs: boolean; rowAbs: boolean; letters: string } & Span)
  | ({ type: "word"; value: string; abs: boolean } & Span)
  | ({ type: "error"; code: ErrorCode } & Span)
  | ({ type: "op"; value: string } & Span);

class FormulaSyntaxError extends Error {}

const REF = /(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_.(])/y;
const WORD = /(\$?)([A-Za-z_][A-Za-z0-9_.]*)/y;
const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const TEXT = /"((?:[^"]|"")*)"/y;
const ERROR = /#(?:DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|CYCLE!|ERROR!)/iy;
const OP = /<=|>=|<>|[-+*/^&=<>(),:%]/y;

function match(re: RegExp, text: string, at: number): RegExpExecArray | null {
  re.lastIndex = at;
  return re.exec(text);
}

function tokenize(body: string, offset: number): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < body.length) {
    const ch = body[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    const start = i + offset;
    let m: RegExpExecArray | null;
    if ((m = match(TEXT, body, i))) {
      tokens.push({ type: "text", value: m[1]!.replace(/""/g, '"'), start, end: start + m[0].length });
    } else if (ch === '"') {
      throw new FormulaSyntaxError("A text value is missing its closing quote.");
    } else if ((m = match(ERROR, body, i))) {
      tokens.push({ type: "error", code: m[0].toUpperCase() as ErrorCode, start, end: start + m[0].length });
    } else if ((m = match(REF, body, i))) {
      const row = Number(m[4]) - 1;
      if (row < 0) throw new FormulaSyntaxError("Row numbers start at 1.");
      tokens.push({
        type: "ref",
        col: columnIndex(m[2]!),
        row,
        colAbs: m[1] === "$",
        rowAbs: m[3] === "$",
        letters: m[2]!.toUpperCase(),
        start,
        end: start + m[0].length,
      });
    } else if ((m = match(WORD, body, i))) {
      tokens.push({ type: "word", value: m[2]!.toUpperCase(), abs: m[1] === "$", start, end: start + m[0].length });
    } else if ((m = match(NUMBER, body, i))) {
      tokens.push({ type: "number", value: Number(m[0]), start, end: start + m[0].length });
    } else if ((m = match(OP, body, i))) {
      tokens.push({ type: "op", value: m[0], start, end: start + m[0].length });
    } else {
      throw new FormulaSyntaxError(`Unexpected “${ch}”.`);
    }
    i = tokens.at(-1)!.end - offset;
  }
  return tokens;
}

const COLUMN_WORD = /^[A-Z]{1,3}$/;

// ── Parser ────────────────────────────────────────────────────────────────

class Parser {
  #tokens: Token[];
  #i = 0;
  #bounds: Bounds;

  constructor(tokens: Token[], bounds: Bounds) {
    this.#tokens = tokens;
    this.#bounds = bounds;
  }

  parse(): Ast {
    if (this.#tokens.length === 0) throw new FormulaSyntaxError("Type something after the =.");
    const ast = this.#comparison();
    const extra = this.#peek();
    if (extra) throw new FormulaSyntaxError(extra.type === "op" && extra.value === ")" ? "There's an extra )." : "Something is missing between two values.");
    return ast;
  }

  #peek(): Token | undefined {
    return this.#tokens[this.#i];
  }

  #isOp(...values: string[]): string | null {
    const token = this.#peek();
    return token?.type === "op" && values.includes(token.value) ? token.value : null;
  }

  #binary(next: () => Ast, ops: BinaryOp[]): Ast {
    let left = next();
    let op: string | null;
    while ((op = this.#isOp(...ops))) {
      this.#i++;
      left = { kind: "binary", op: op as BinaryOp, left, right: next() };
    }
    return left;
  }

  // Lowest to highest precedence, as in Excel.
  #comparison = (): Ast => this.#binary(this.#concat, ["=", "<>", "<", ">", "<=", ">="]);
  #concat = (): Ast => this.#binary(this.#additive, ["&"]);
  #additive = (): Ast => this.#binary(this.#term, ["+", "-"]);
  #term = (): Ast => this.#binary(this.#power, ["*", "/"]);
  #power = (): Ast => this.#binary(this.#unary, ["^"]);

  #unary = (): Ast => {
    const op = this.#isOp("-", "+");
    if (op) {
      this.#i++;
      return { kind: "unary", op: op as "-" | "+", arg: this.#unary() };
    }
    let ast = this.#primary();
    while (this.#isOp("%")) {
      this.#i++;
      ast = { kind: "unary", op: "%", arg: ast };
    }
    return ast;
  };

  #primary(): Ast {
    const token = this.#tokens[this.#i++];
    if (!token) throw new FormulaSyntaxError("The formula ends too early.");
    switch (token.type) {
      case "number":
        return { kind: "number", value: token.value };
      case "text":
        return { kind: "text", value: token.value };
      case "error":
        return { kind: "error", code: token.code };
      case "ref": {
        const start = this.#cell(token);
        if (!this.#isOp(":")) return { kind: "ref", ...start };
        this.#i++;
        const endToken = this.#tokens[this.#i++];
        if (endToken?.type !== "ref") throw new FormulaSyntaxError("A range needs a cell on both sides of the colon, like F1:F10.");
        const end = this.#cell(endToken);
        return range(start.row, start.col, end.row, end.col);
      }
      case "word": {
        if (this.#isOp("(")) return this.#call(token.value);
        if (this.#isOp(":") && COLUMN_WORD.test(token.value)) {
          this.#i++;
          const endToken = this.#tokens[this.#i++];
          if (endToken?.type !== "word" || !COLUMN_WORD.test(endToken.value)) {
            throw new FormulaSyntaxError("A column range looks like F:F or F:H.");
          }
          const left = this.#column(token.value);
          const right = this.#column(endToken.value);
          return range(0, left, this.#bounds.rowCount - 1, right);
        }
        if (token.value === "TRUE" || token.value === "FALSE") return { kind: "boolean", value: token.value === "TRUE" };
        throw new FormulaSyntaxError(`“${token.value}” isn't a cell, function or value. Text goes in quotes: "${token.value.toLowerCase()}".`);
      }
      case "op":
        if (token.value === "(") {
          const inner = this.#comparison();
          if (!this.#isOp(")")) throw new FormulaSyntaxError("A ( is missing its closing ).");
          this.#i++;
          return inner;
        }
        throw new FormulaSyntaxError(token.value === ")" ? "There's an extra )." : `Something is missing before “${token.value}”.`);
    }
  }

  #call(name: string): Ast {
    const arity = FUNCTIONS[name];
    if (!arity) throw new FormulaSyntaxError(`There's no function called ${name}.`);
    this.#i++; // (
    const args: Ast[] = [];
    if (!this.#isOp(")")) {
      for (;;) {
        args.push(this.#comparison());
        if (this.#isOp(",")) {
          this.#i++;
          continue;
        }
        break;
      }
    }
    if (!this.#isOp(")")) throw new FormulaSyntaxError(`${name}( is missing its closing ).`);
    this.#i++;
    const [min, max] = arity;
    if (args.length < min || args.length > max) {
      const expected = min === max ? `${min}` : max >= 255 ? `at least ${min}` : `${min} or ${max}`;
      throw new FormulaSyntaxError(`${name} takes ${expected} argument${min === 1 && max === 1 ? "" : "s"}, not ${args.length}.`);
    }
    return { kind: "call", name, args };
  }

  #column(letters: string): number {
    const col = columnIndex(letters);
    if (col >= this.#bounds.colCount) {
      throw new FormulaSyntaxError(`There's no column ${letters}; columns go from A to ${columnLetter(this.#bounds.colCount - 1)}.`);
    }
    return col;
  }

  #cell(token: Extract<Token, { type: "ref" }>): { row: number; col: number } {
    const col = this.#column(token.letters);
    if (token.row >= this.#bounds.rowCount) {
      throw new FormulaSyntaxError(`Row ${token.row + 1} is past the last row (${this.#bounds.rowCount.toLocaleString("en-US")}).`);
    }
    return { row: token.row, col };
  }
}

const range = (r1: number, c1: number, r2: number, c2: number): Ast => ({
  kind: "range",
  range: { top: Math.min(r1, r2), left: Math.min(c1, c2), bottom: Math.max(r1, r2), right: Math.max(c1, c2) },
});

export type FormulaParse = { ok: true; ast: Ast; text: string } | { ok: false; error: string };

export const isFormulaText = (text: string) => text.trimStart().startsWith("=") && text.trim().length > 1;

/**
 * Parses "=…" into a syntax tree, checking every reference against the sheet.
 * Errors are written for people ("There's no function called SUMM"), because
 * they are shown in the cell editor. The returned text is the formula tidied up:
 * function names and references in capitals, as spreadsheets do.
 */
export function parseFormula(text: string, bounds: Bounds): FormulaParse {
  const trimmed = text.trim();
  if (!trimmed.startsWith("=")) return { ok: false, error: "A formula starts with =." };
  if (trimmed.length > MAX_FORMULA_LENGTH) return { ok: false, error: "Keep formulas under 1,000 characters." };
  try {
    const tokens = tokenize(trimmed.slice(1), 1);
    const ast = new Parser(tokens, bounds).parse();
    return { ok: true, ast, text: rewrite(trimmed, tokens, (t) => tidy(t)) };
  } catch (error) {
    if (error instanceof FormulaSyntaxError) return { ok: false, error: error.message };
    throw error;
  }
}

// ── Rewriting: tidying and shifting references ───────────────────────────

const refText = (t: { colAbs: boolean; rowAbs: boolean }, col: number, row: number) =>
  `${t.colAbs ? "$" : ""}${columnLetter(col)}${t.rowAbs ? "$" : ""}${row + 1}`;

function tidy(token: Token): string | null {
  if (token.type === "ref") return refText(token, token.col, token.row);
  if (token.type === "word") return `${token.abs ? "$" : ""}${token.value}`;
  if (token.type === "error") return token.code;
  return null;
}

/** Rebuilds the text with some tokens replaced; spacing and everything else is kept. */
function rewrite(text: string, tokens: Token[], replace: (token: Token, index: number) => string | null): string {
  let out = "";
  let at = 0;
  tokens.forEach((token, index) => {
    const next = replace(token, index);
    if (next === null) return;
    out += text.slice(at, token.start) + next;
    at = token.end;
  });
  return out + text.slice(at);
}

/**
 * Moves the relative references in a formula by a number of rows and columns,
 * as when a formula is filled down or pasted somewhere else: "=F1*0.029" filled
 * one row down becomes "=F2*0.029", while "$F$1" stays put. A reference pushed
 * off the sheet becomes #REF!, and so does a range with either end pushed off.
 */
export function shiftFormula(text: string, rows: number, cols: number, bounds: Bounds): string {
  const trimmed = text.trim();
  let tokens: Token[];
  try {
    tokens = tokenize(trimmed.slice(1), 1);
  } catch {
    return trimmed;
  }
  const shiftCol = (col: number, abs: boolean) => (abs ? col : col + cols);
  const valid = (row: number, col: number) => row >= 0 && row < bounds.rowCount && col >= 0 && col < bounds.colCount;

  // Ranges move as a unit: if either end falls off, the whole range is #REF!.
  const replaced = new Map<number, string>();
  const skip = new Set<number>();
  tokens.forEach((token, i) => {
    if (skip.has(i)) return;
    const colon = tokens[i + 1];
    const end = tokens[i + 2];
    const pair = colon?.type === "op" && colon.value === ":" && end !== undefined;
    if (token.type === "ref") {
      const row = token.rowAbs ? token.row : token.row + rows;
      const col = shiftCol(token.col, token.colAbs);
      if (pair && end.type === "ref") {
        const row2 = end.rowAbs ? end.row : end.row + rows;
        const col2 = shiftCol(end.col, end.colAbs);
        skip.add(i + 2);
        if (valid(row, col) && valid(row2, col2)) {
          replaced.set(i, refText(token, col, row));
          replaced.set(i + 2, refText(end, col2, row2));
        } else {
          replaced.set(i, "#REF!");
          replaced.set(i + 1, "");
          replaced.set(i + 2, "");
        }
        return;
      }
      replaced.set(i, valid(row, col) ? refText(token, col, row) : "#REF!");
    } else if (token.type === "word" && pair && end.type === "word" && COLUMN_WORD.test(token.value) && COLUMN_WORD.test(end.value)) {
      skip.add(i + 2);
      const left = shiftCol(columnIndex(token.value), token.abs);
      const right = shiftCol(columnIndex(end.value), end.abs);
      if (valid(0, left) && valid(0, right)) {
        replaced.set(i, `${token.abs ? "$" : ""}${columnLetter(left)}`);
        replaced.set(i + 2, `${end.abs ? "$" : ""}${columnLetter(right)}`);
      } else {
        replaced.set(i, "#REF!");
        replaced.set(i + 1, "");
        replaced.set(i + 2, "");
      }
    }
  });
  return rewrite(trimmed, tokens, (token, i) => replaced.get(i) ?? tidy(token));
}

export { ERROR_CODES };
