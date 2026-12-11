import AxeBuilder from "@axe-core/playwright";
import { COL, Sheet, expect, test, type Page } from "./fixtures";

/** Scans the page for WCAG 2.2 A/AA problems and lists any it finds. */
async function scan(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.map((v) => {
    const nodes = v.nodes.slice(0, 8).map((n) => `${n.html.slice(0, 120)}\n    ${(n.failureSummary ?? "").split("\n").slice(1).join(" ")}`);
    return `${v.id} (${v.impact}): ${v.help}\n  ${nodes.join("\n  ")}`;
  });
}

test("the page on load", async ({ sheet, page }) => {
  await sheet.open();
  expect(await scan(page)).toEqual([]);
});

test("a selection, the cell editor and an error message", async ({ sheet, page }) => {
  await sheet.open();
  await sheet.go(0, COL.amount);
  await sheet.key("Shift+ArrowDown");
  await sheet.key("Shift+ArrowRight");
  expect(await scan(page)).toEqual([]);

  await sheet.key("Escape");
  await sheet.type("abc");
  await expect(sheet.editorError).toBeVisible();
  expect(await scan(page)).toEqual([]);
  await sheet.key("Escape");
});

test("formula results, errors and a sorted column", async ({ sheet, page }) => {
  await sheet.open();
  await sheet.go(0, COL.fee);
  await sheet.type("=F1*2");
  await sheet.type("=1/0");
  await sheet.settled(1, COL.fee);
  await sheet.header(/Amount/).click();
  await sheet.sortedBy(true);
  expect(await scan(page)).toEqual([]);
});

test("another person's cursor and name tag", async ({ context, sheet, page }) => {
  await sheet.open("#room=a11y");
  const other = await new Sheet(await context.newPage(), "other").open("#room=a11y");
  await other.go(2, COL.amount);
  await expect(page.getByRole("list", { name: "People here" }).getByRole("button")).toHaveCount(1);
  await expect(sheet.cell(2, COL.amount)).toHaveCSS("box-shadow", /inset/);
  expect(await scan(page)).toEqual([]);
});

test("keyboard only: every control is reachable and the grid is one tab stop", async ({ sheet, page }) => {
  await sheet.open();
  const stops: string[] = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    const label = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return "";
      return `${el.getAttribute("role") ?? el.tagName.toLowerCase()}:${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}`;
    });
    if (stops.includes(label)) break;
    stops.push(label);
  }
  expect(stops.filter((s) => s.startsWith("grid:"))).toHaveLength(1);
  expect(stops.some((s) => s.includes("10K rows"))).toBe(true);
});

test("the note shown when someone else is editing the same cell", async ({ context, sheet, page }) => {
  await sheet.open("#room=a11y-clash");
  const other = await new Sheet(await context.newPage(), "other").open("#room=a11y-clash");
  await sheet.go(1, COL.amount);
  await sheet.key("F2");
  await other.go(1, COL.amount);
  await other.key("F2");
  await expect(page.locator("[id$='-notice']")).toBeVisible();
  expect(await scan(page)).toEqual([]);
});
