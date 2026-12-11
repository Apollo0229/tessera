import { COL, expect, test } from "./fixtures";

const A = COL.amount;

test.beforeEach(async ({ sheet }) => {
  await sheet.open();
});

test("type, save, cancel and undo", async ({ sheet }) => {
  await sheet.grid.focus();
  await sheet.key("Enter");
  await expect(sheet.status).toContainText("Payment ID can't be edited");

  await sheet.press("ArrowRight", A);
  const original = await sheet.text(0, A);
  await sheet.page.keyboard.type("1234.5");
  await expect(sheet.editor).toHaveValue("1234.5");
  await sheet.key("Enter");
  await expect(sheet.cell(0, A)).toHaveText("$1,234.50");
  await expect(sheet.cell(0, A).locator("[title=Edited]")).toHaveCount(1);
  await expect(sheet.footer).toContainText("Row 2 of 1,000,000 · Amount");
  await expect(sheet.status).toContainText("Amount set to $1,234.50");
  await expect(sheet.stat("Edited cells")).toHaveText(/1$/);

  // Invalid input keeps the editor open with an explanation; Escape cancels.
  const row2 = await sheet.text(1, A);
  await sheet.type("abc");
  await expect(sheet.editorError).toContainText("Enter an amount");
  await expect(sheet.editor).toHaveAttribute("aria-invalid", "true");
  await sheet.key("Escape");
  await expect(sheet.cell(1, A)).toHaveText(row2);
  await expect(sheet.editor).toHaveCount(0);

  await sheet.key("ArrowUp");
  await sheet.key("F2");
  await expect(sheet.editor).toHaveValue("1234.50");
  await sheet.key("Escape");

  await sheet.key("Control+z");
  await expect(sheet.cell(0, A)).toHaveText(original);
  await expect(sheet.status).toContainText("Undid edit Amount in row 1");
  await sheet.key("Control+y");
  await expect(sheet.cell(0, A)).toHaveText("$1,234.50");
});

test("select, copy, paste, fill, clear and cut", async ({ sheet }) => {
  await sheet.go(0, A);
  await sheet.type("1234.5");
  await sheet.key("ArrowUp");
  await sheet.key("Shift+ArrowDown");
  await sheet.key("Shift+ArrowDown");
  await sheet.key("Shift+ArrowRight");
  await expect(sheet.footer).toContainText("3 × 2 selected");
  await expect(sheet.cell(1, A + 1)).toHaveAttribute("aria-selected", "true");
  const copied = await sheet.clip("copy");
  expect(copied.split("\r\n")).toHaveLength(3);
  expect(copied.split("\r\n")[0]!.split("\t")[0]).toBe("$1,234.50");
  await expect(sheet.status).toContainText("Copied 6 cells");

  // A block from a spreadsheet, with one invalid value.
  await sheet.key("Escape");
  await sheet.go(9, A);
  await sheet.clip("paste", "-5\t5\r\n200\t6\r\nabc\t7\r\n");
  await expect(sheet.cell(9, A)).toHaveText("-$5.00");
  await expect(sheet.cell(9, A + 1)).toHaveText("$5.00");
  await expect(sheet.cell(10, A)).toHaveText("$200.00");
  await expect(sheet.status).toContainText("Pasted 5 cells. Skipped 1 invalid (Amount: Enter an amount");
  await expect(sheet.footer).toContainText("3 × 2 selected");
  await sheet.key("Control+z");
  await expect(sheet.cell(9, A)).not.toHaveText("-$5.00");
  await expect(sheet.cell(10, A)).not.toHaveText("$200.00");
  await sheet.key("Control+y");

  // One value over a selection fills it.
  await sheet.key("Escape");
  await sheet.press("ArrowRight", 2);
  await sheet.key("Shift+ArrowDown");
  await sheet.key("Shift+ArrowDown");
  await sheet.clip("paste", "pending");
  for (const row of [9, 10, 11]) await expect(sheet.cell(row, COL.status)).toHaveText("Pending");

  await sheet.key("Delete");
  await expect(sheet.cell(9, COL.status)).toHaveText("");
  await expect(sheet.cell(11, COL.status)).toHaveText("");
  await expect(sheet.status).toContainText("Cleared 3 cells");

  await sheet.key("Escape");
  await sheet.press("ArrowLeft", 2);
  expect(await sheet.clip("cut")).toBe("-$5.00");
  await expect(sheet.cell(9, A)).toHaveText("");
});

test("sorting sees edits, and undo finds the sorted row", async ({ sheet }) => {
  await sheet.go(9, A);
  await sheet.type("-5");
  await sheet.header(/Amount/).click();
  await sheet.sortedBy(true);
  await expect(sheet.cell(0, A)).toHaveText("-$5.00");
  await sheet.grid.focus();
  await sheet.key("Control+z");
  await expect(sheet.footer).toContainText(/Row [\d,]+ of 1,000,000 · Amount/);
});

test("mouse: double-click to edit, click away saves, drag selects", async ({ sheet }) => {
  await sheet.cell(3, COL.customer).dblclick();
  await sheet.editor.fill("Tessera Test Co.");
  await sheet.cell(6, 4).click();
  await expect(sheet.cell(3, COL.customer)).toHaveText("Tessera Test Co.");

  const a = (await sheet.cell(4, 1).boundingBox())!;
  const b = (await sheet.cell(7, 3).boundingBox())!;
  await sheet.page.mouse.move(a.x + 10, a.y + 10);
  await sheet.page.mouse.down();
  await sheet.page.mouse.move(b.x + 10, b.y + 10, { steps: 5 });
  await sheet.page.mouse.up();
  await expect(sheet.footer).toContainText("4 × 3 selected");
});

test("select all, and a copy too large is refused politely", async ({ sheet }) => {
  await sheet.grid.focus();
  await sheet.key("Control+a");
  await expect(sheet.footer).toContainText("1,000,000 × 10 selected");
  await sheet.clip("copy");
  await expect(sheet.status).toContainText("Select at most 100,000 cells to copy");
});

test("the editor sits exactly over its cell, also when scrolled sideways", async ({ sheet, page }) => {
  await page.setViewportSize({ width: 700, height: 700 });
  await sheet.go(3, COL.risk);
  const cell = sheet.cell(3, COL.risk);
  await sheet.key("F2");
  const [c, e] = [(await cell.boundingBox())!, (await sheet.editor.boundingBox())!];
  expect(Math.abs(c.x - e.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(c.y - e.y)).toBeLessThanOrEqual(2);
  expect(await sheet.grid.evaluate((g) => g.scrollLeft)).toBeGreaterThan(0);
});
