/**
 * Tab-separated text: what Excel, Google Sheets and Numbers put on the clipboard
 * for a block of cells, and what they accept back. A field that contains a tab,
 * a line break or a double quote is wrapped in quotes, with quotes doubled.
 */
export function toTsv(rows: readonly (readonly string[])[]): string {
  const field = (text: string) => (/[\t\r\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  return rows.map((row) => row.map(field).join("\t")).join("\r\n");
}

/** Parses tab-separated clipboard text into rows of fields. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  // Spreadsheets end a copied block with a line break; it isn't an extra empty row.
  const input = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  if (input === "") return [];

  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '"' && field === "") {
      // Quoted field: runs to the next lone quote; "" is a literal quote.
      i++;
      while (i < input.length) {
        if (input[i] === '"') {
          if (input[i + 1] === '"') {
            field += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          field += input[i];
          i++;
        }
      }
      continue;
    }
    if (ch === "\t") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
    i++;
  }
  row.push(field);
  rows.push(row);
  return rows;
}
