/** Spreadsheet column letters: 0 → A, 25 → Z, 26 → AA. */
export function columnLetter(col: number): string {
  let out = "";
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

/** The column index for letters such as "F" or "aa"; the inverse of columnLetter. */
export function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** "F12" for stored row 11, column 5. Rows in addresses are stored rows + 1, never sorted positions. */
export const cellAddress = (row: number, col: number) => `${columnLetter(col)}${row + 1}`;
