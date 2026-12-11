import { COL, Sheet, expect, test } from "./fixtures";

const { amount: F, fee: G } = COL;

// One context is one browser profile: its tabs share BroadcastChannel and
// IndexedDB the way real tabs do.
async function openTab(context: import("@playwright/test").BrowserContext, label: string, errors: string[][]) {
  const tab = new Sheet(await context.newPage(), label);
  errors.push(tab.errors);
  await tab.open("#room=e2e");
  return tab;
}
const peers = (t: Sheet) => t.page.getByRole("list", { name: "People here" }).getByRole("button");
const bar = (t: Sheet) => t.page.locator("section[aria-label=Collaboration]");
const name = async (t: Sheet) => (await bar(t).locator("strong").innerText()).trim();

test.describe.configure({ timeout: 90_000 });

test("two tabs edit together, go offline, merge, and undo their own work", async ({ context }) => {
  const errors: string[][] = [];
  const a = await openTab(context, "A", errors);
  const b = await openTab(context, "B", errors);
  const [nameA, nameB] = [await name(a), await name(b)];
  expect(nameA).not.toBe(nameB);
  await expect(peers(a)).toHaveCount(1);
  await expect(peers(b)).toHaveCount(1);
  await expect(bar(a).getByRole("status")).toHaveText(`${nameB} joined.`);

  // Live edits stay out of the other person's undo history.
  await a.go(0, F);
  await a.type("777");
  await expect(b.cell(0, F)).toHaveText("$777.00");
  await expect(b.page.getByRole("button", { name: /Undo/ })).toBeDisabled();

  // Live cursor, name tag and selection, in A's color.
  await expect(b.cell(1, F)).toHaveCSS("box-shadow", /inset/);
  await expect(b.page.locator("span", { hasText: new RegExp(`^${nameA}$`) })).toHaveCount(1);
  await a.key("Shift+ArrowDown");
  await a.key("Shift+ArrowDown");
  await expect(b.cell(2, F)).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await peers(b).click();
  await expect(b.address).toHaveText("F4");
  await a.key("Escape");

  // Formulas travel as formulas; each tab computes them.
  await b.go(0, G);
  await b.type("=F1*2");
  await expect(a.cell(0, G)).toHaveText("$1,554.00");

  // Offline, then merge.
  await b.page.getByRole("button", { name: "Online" }).click();
  await expect(peers(a)).toHaveCount(0);
  await expect(bar(b)).toContainText("Offline. Your edits are saved in this browser");
  await a.go(4, F);
  await a.type("5");
  await b.go(5, F);
  await b.type("6");
  await b.page.waitForTimeout(300);
  await expect(b.cell(4, F)).not.toHaveText("$5.00");
  await b.page.getByRole("button", { name: "Offline" }).click();
  await expect(b.cell(4, F)).toHaveText("$5.00");
  await expect(a.cell(5, F)).toHaveText("$6.00");
  await expect(peers(a)).toHaveCount(1);

  // Undo only takes back your own changes.
  await a.go(7, F);
  await a.type("1");
  await expect(b.cell(7, F)).toHaveText("$1.00");
  await b.go(7, F);
  await b.type("2");
  await expect(a.cell(7, F)).toHaveText("$2.00");
  await a.grid.focus();
  await a.key("Control+z");
  await expect(a.status).toContainText("Kept 1 cell someone else changed since");
  await expect(a.cell(7, F)).toHaveText("$2.00");
  await expect(b.cell(7, F)).toHaveText("$2.00");
  await b.grid.focus();
  await b.key("Control+z");
  await expect(a.cell(7, F)).toHaveText("$1.00");

  // Saved in the browser: edits come back after a reload.
  await a.page.close();
  await expect(peers(b)).toHaveCount(0);
  await b.page.reload();
  await b.grid.waitFor();
  await expect(b.cell(0, F)).toHaveText("$777.00");
  await expect(b.cell(0, G)).toHaveText("$1,554.00");

  // A late joiner catches up; discard clears for everyone.
  const c = await openTab(context, "C", errors);
  await expect(c.cell(5, F)).toHaveText("$6.00");
  await b.page.getByRole("button", { name: "Discard edits" }).click();
  await expect(c.stat("Edited cells")).toHaveText(/Edited cells 0$/);
  await expect(c.cell(0, F)).not.toHaveText("$777.00");

  expect(errors.flat(), "console errors").toEqual([]);
});

test("editing the same cell at once: warned before, told after, and you choose", async ({ context }) => {
  const errors: string[][] = [];
  const a = await openTab(context, "A", errors);
  const b = await openTab(context, "B", errors);
  await expect(peers(a)).toHaveCount(1);
  const nameB = await name(b);
  const notice = a.page.locator("[id$='-notice']");

  // Both open an editor on F3.
  await a.go(2, F);
  await a.key("F2");
  await b.go(2, F);
  await b.key("F2");
  await expect(notice).toHaveText(`${nameB} is editing this cell too.`);
  await expect(a.editor).toHaveAttribute("aria-describedby", /-notice/);

  // B saves first: A is told, and Escape keeps B's value.
  await b.editor.fill("50");
  await b.key("Enter");
  await expect(notice).toHaveText("Someone else changed this cell to $50.00. Enter replaces it with yours; Escape keeps theirs.");
  await expect(a.status).toContainText("Someone else changed this cell to $50.00");
  await a.key("Escape");
  await expect(a.cell(2, F)).toHaveText("$50.00");
  await expect(b.cell(2, F)).toHaveText("$50.00");

  // Again, but A keeps typing and Enter saves A's value for both.
  await a.key("F2");
  await b.go(2, F);
  await b.type("60");
  await expect(notice).toContainText("$60.00");
  await a.editor.fill("70");
  await a.key("Enter");
  await expect(a.cell(2, F)).toHaveText("$70.00");
  await expect(b.cell(2, F)).toHaveText("$70.00");

  expect(errors.flat(), "console errors").toEqual([]);
});
