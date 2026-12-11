import { COL, expect, money, test } from "./fixtures";

test.beforeEach(async ({ sheet }) => {
  await sheet.open();
});

test("a million rows with only a screenful in the DOM", async ({ sheet, page }) => {
  await expect(sheet.grid).toHaveAttribute("aria-rowcount", "1000001");
  expect(await page.getByRole("row").count()).toBeLessThan(60);
  await expect(sheet.footer).toContainText("Row 1 of 1,000,000");
});

test("keyboard moves around and reaches the last row", async ({ sheet }) => {
  await sheet.grid.focus();
  await sheet.press("ArrowDown", 2);
  await sheet.press("ArrowRight", 2);
  await expect(sheet.footer).toContainText("Row 3 of 1,000,000 · Customer");

  await sheet.key("Control+End");
  await expect(sheet.cell(999_999, COL.id)).toHaveText("PAY-1000000");
  const cell = await sheet.cell(999_999, 9).boundingBox();
  const grid = await sheet.grid.boundingBox();
  expect(cell!.y + cell!.height).toBeLessThanOrEqual(grid!.y + grid!.height + 1);

  await sheet.key("Control+Home");
  await expect(sheet.footer).toContainText("Header · Payment ID");
});

test("sorting a million rows keeps the page responsive", async ({ sheet, page }) => {
  await page.evaluate(() => {
    const w = window as unknown as { gaps: number[] };
    w.gaps = [];
    let last = performance.now();
    const tick = (t: number) => {
      w.gaps.push(t - last);
      last = t;
      if (w.gaps.length < 600) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await sheet.header(/Amount/).click();
  await sheet.sortedBy(true);
  await expect(sheet.header(/Amount/)).toHaveAttribute("aria-sort", "ascending");
  const amounts = await page.locator("[id*='-r'][id$='-c5']").allInnerTexts();
  const values = amounts.slice(0, 10).map(money);
  expect(values).toEqual([...values].sort((a, b) => a - b));

  // The sort runs in a worker: the main thread never stalls for long.
  const worst = await page.evaluate(() => Math.max(...(window as unknown as { gaps: number[] }).gaps));
  expect(worst).toBeLessThan(250);

  await sheet.header(/Amount/).click();
  await expect(sheet.header(/Amount/)).toHaveAttribute("aria-sort", "descending");
  await sheet.header(/Amount/).click();
  await sheet.sortedBy(false);
});

test("switching the dataset size", async ({ sheet, page }) => {
  await page.getByRole("button", { name: "10K rows" }).click();
  await expect(sheet.footer).toContainText("of 10,000");
  await expect(sheet.grid).toHaveAttribute("aria-rowcount", "10001");
});
