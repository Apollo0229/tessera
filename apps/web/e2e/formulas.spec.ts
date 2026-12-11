import { COL, cents, expect, money, test } from "./fixtures";

const { amount: F, fee: G, status: H, risk: I } = COL;

test.beforeEach(async ({ sheet }) => {
  await sheet.open();
});

test("a range formula, its formula bar, and recalculation", async ({ sheet, page }) => {
  await expect(page.getByRole("columnheader").nth(F)).toHaveText(/^F\s*Amount/i);
  const [f2, f3, f4] = [money(await sheet.text(1, F)), money(await sheet.text(2, F)), money(await sheet.text(3, F))];

  await sheet.go(0, F);
  await sheet.type("=sum(f2:f4)");
  expect(money(await sheet.settled(0, F))).toBe(cents(f2 + f3 + f4));
  await expect(sheet.status).toContainText("Amount set to formula =SUM(F2:F4)");

  await sheet.key("ArrowUp");
  await expect(sheet.address).toHaveText("F1");
  await expect(sheet.contents).toHaveText("=SUM(F2:F4)");
  await expect(sheet.cell(0, F).locator("[title=Formula]")).toHaveCount(1);
  await expect(sheet.cell(0, F)).toHaveAttribute("aria-description", "Formula =SUM(F2:F4)");
  await sheet.key("F2");
  await expect(sheet.editor).toHaveValue("=SUM(F2:F4)");
  await sheet.key("Escape");

  await sheet.key("ArrowDown");
  await sheet.type("1000");
  await expect(sheet.cell(0, F)).toHaveText(`$${(1000 + f3 + f4).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
});

test("fill down moves relative references", async ({ sheet }) => {
  await sheet.go(0, G);
  await sheet.type("=ROUND(F1*0.029, 2)");
  await sheet.key("ArrowUp");
  await sheet.press("Shift+ArrowDown", 4);
  await sheet.key("Control+d");
  await expect(sheet.status).toContainText("Filled down 4 cells");
  const f5 = money(await sheet.text(4, F));
  expect(money(await sheet.settled(4, G))).toBe(cents(f5 * 0.029));
  await sheet.key("Escape");
  await sheet.go(2, G);
  await expect(sheet.contents).toHaveText("=ROUND(F3*0.029, 2)");
});

test("errors, loops and mistakes are explained", async ({ sheet }) => {
  await sheet.go(5, F);
  await sheet.type("=1/0");
  expect(await sheet.settled(5, F)).toBe("#DIV/0!");
  await expect(sheet.cell(5, F)).toHaveClass(/text-rose-700/);

  await sheet.go(6, F);
  await sheet.type("=F7+1");
  expect(await sheet.settled(6, F)).toBe("#CYCLE!");

  await sheet.go(7, F);
  await sheet.type("=SUMM(F1)");
  await expect(sheet.editorError).toHaveText("There's no function called SUMM.");
  await sheet.key("Escape");

  await sheet.go(7, F);
  await sheet.type("=F2000000");
  await expect(sheet.editorError).toContainText("Row 2000000 is past the last row (1,000,000)");
  await sheet.key("Escape");
});

test("criteria over a million rows, and list columns", async ({ sheet }) => {
  await sheet.go(8, I);
  await sheet.type('=COUNTIF(H:H, "Flagged")');
  const flagged = Number((await sheet.settled(8, I)).replace(/,/g, ""));
  expect(flagged).toBeGreaterThan(10_000);
  expect(flagged).toBeLessThan(40_000);
  await expect(sheet.page.locator("text=Last recalc")).toHaveText(/Last recalc \(Web Worker\) (<1|\d+) ms, [\d,]+ cells?/);

  await sheet.go(9, H);
  await sheet.type('=IF(I10>80, "flagged", "settled")');
  expect(await sheet.settled(9, H)).toMatch(/^(Flagged|Settled)$/);
  await sheet.go(10, H);
  await sheet.type('="Lost"');
  expect(await sheet.settled(10, H)).toBe("#VALUE!");
});

test("copy and paste keep formulas and move references", async ({ sheet }) => {
  await sheet.go(1, G);
  await sheet.type("=ROUND(F2*0.029, 2)");
  await sheet.go(1, G);
  const copied = await sheet.clip("copy");
  await sheet.go(11, G);
  await sheet.clip("paste", copied);
  await expect(sheet.contents).toHaveText("=ROUND(F12*0.029, 2)");
  const f12 = money(await sheet.text(11, F));
  expect(money(await sheet.settled(11, G))).toBe(cents(f12 * 0.029));

  await sheet.clip("paste", "=F13*2");
  await expect(sheet.contents).toHaveText("=F13*2");
  await sheet.key("Control+z");
  await expect(sheet.contents).toHaveText("=ROUND(F12*0.029, 2)");
});

test("references follow payments through a sort; discard clears formulas", async ({ sheet, page }) => {
  await sheet.go(0, G);
  await sheet.type("=F1*2");
  await sheet.header(/Amount/).click();
  await sheet.sortedBy(true);
  await sheet.go(0, COL.id);
  await expect(sheet.address).toHaveText(/^A\d+$/);
  const pay = await sheet.text(0, COL.id);
  await expect(sheet.address).toHaveText(`A${Number(pay.replace("PAY-", ""))}`);
  await sheet.header(/Amount/).click();
  await sheet.header(/Amount/).click();
  await sheet.sortedBy(false);

  await expect(sheet.stat("Formulas")).toHaveText(/Formulas 1$/);
  await page.getByRole("button", { name: "Discard edits" }).click();
  await expect(sheet.stat("Formulas")).toHaveText(/Formulas 0$/);
  await expect(sheet.cell(0, G)).not.toHaveText("…");
});
