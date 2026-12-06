import { describe, expect, it } from "vitest";
import { cellAddress, columnIndex, columnLetter } from "../src/formula/address.ts";
import { parseFormula, shiftFormula } from "../src/formula/parse.ts";

const bounds = { rowCount: 1_000, colCount: 10 };
const error = (text: string) => {
  const parsed = parseFormula(text, bounds);
  return parsed.ok ? null : parsed.error;
};

describe("addresses", () => {
  it("converts between column numbers and letters", () => {
    expect([0, 9, 25, 26, 27, 701, 702].map(columnLetter)).toEqual(["A", "J", "Z", "AA", "AB", "ZZ", "AAA"]);
    for (const col of [0, 9, 25, 26, 701, 702]) expect(columnIndex(columnLetter(col))).toBe(col);
    expect(cellAddress(11, 5)).toBe("F12");
  });
});

describe("parseFormula", () => {
  it("builds a tree with Excel's precedence", () => {
    const parsed = parseFormula("=1+2*3^2", bounds);
    expect(parsed.ok && parsed.ast).toEqual({
      kind: "binary",
      op: "+",
      left: { kind: "number", value: 1 },
      right: {
        kind: "binary",
        op: "*",
        left: { kind: "number", value: 2 },
        right: { kind: "binary", op: "^", left: { kind: "number", value: 3 }, right: { kind: "number", value: 2 } },
      },
    });
  });

  it("reads references, ranges and whole columns", () => {
    const parsed = parseFormula("=SUM(f2:F11, $G$1, H:I)", bounds);
    expect(parsed.ok && parsed.ast).toEqual({
      kind: "call",
      name: "SUM",
      args: [
        { kind: "range", range: { top: 1, left: 5, bottom: 10, right: 5 } },
        { kind: "ref", row: 0, col: 6 },
        { kind: "range", range: { top: 0, left: 7, bottom: 999, right: 8 } },
      ],
    });
  });

  it("tidies the text: capitals for functions and references, spacing and strings kept", () => {
    const parsed = parseFormula(' =sum(f1:f3) & " total"', bounds);
    expect(parsed.ok && parsed.text).toBe('=SUM(F1:F3) & " total"');
  });

  it("explains mistakes in words", () => {
    expect(error("=SUMM(F1:F3)")).toBe("There's no function called SUMM.");
    expect(error("=SUM(F1:F3")).toBe("SUM( is missing its closing ).");
    expect(error("=ROUND()")).toBe("ROUND takes 1 or 2 arguments, not 0.");
    expect(error("=K1")).toBe("There's no column K; columns go from A to J.");
    expect(error("=F1001")).toBe("Row 1001 is past the last row (1,000).");
    expect(error("=F0")).toBe("Row numbers start at 1.");
    expect(error('="open')).toBe("A text value is missing its closing quote.");
    expect(error("=1+")).toBe("The formula ends too early.");
    expect(error("=(1+2")).toBe("A ( is missing its closing ).");
    expect(error("=1 2")).toBe("Something is missing between two values.");
    expect(error("=Flagged")).toMatch(/Text goes in quotes/);
    expect(error("=")).toBe("Type something after the =.");
    expect(error("SUM(F1)")).toBe("A formula starts with =.");
    expect(error(`=${"1+".repeat(600)}1`)).toBe("Keep formulas under 1,000 characters.");
  });

  it("accepts strings with quotes, booleans, percentages and error literals", () => {
    for (const text of ['="say ""hi"""', "=TRUE", "=50%", "=#REF!", "=-F1", "=IF(F1>=100,\"big\",\"small\")"]) {
      expect(error(text), text).toBeNull();
    }
  });
});

describe("shiftFormula", () => {
  it("moves relative references and keeps absolute ones", () => {
    expect(shiftFormula("=F1*0.029", 1, 0, bounds)).toBe("=F2*0.029");
    expect(shiftFormula("=F1+$F$1+$F1+F$1", 2, 1, bounds)).toBe("=G3+$F$1+$F3+G$1");
    expect(shiftFormula("=SUM(F1:F10)", 5, 0, bounds)).toBe("=SUM(F6:F15)");
    expect(shiftFormula("=SUM(F:F)", 0, 1, bounds)).toBe("=SUM(G:G)");
    expect(shiftFormula("=SUM($F:$F)", 0, 1, bounds)).toBe("=SUM($F:$F)");
  });

  it("turns references pushed off the sheet into #REF!, whole ranges at once", () => {
    expect(shiftFormula("=F1+1", -1, 0, bounds)).toBe("=#REF!+1");
    expect(shiftFormula("=SUM(F1:F10)", -1, 0, bounds)).toBe("=SUM(#REF!)");
    expect(shiftFormula("=J1", 0, 1, bounds)).toBe("=#REF!");
    expect(parseFormula(shiftFormula("=SUM(F1:F10)", -1, 0, bounds), bounds).ok).toBe(true);
  });

  it("leaves text inside quotes alone", () => {
    expect(shiftFormula('="F1"&F1', 1, 0, bounds)).toBe('="F1"&F2');
  });
});
