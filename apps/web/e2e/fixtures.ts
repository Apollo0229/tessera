import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

/** Where the app was built to live, as for GitHub Pages (BASE_PATH=/tessera/); "/" by default. */
export const BASE = process.env.BASE_PATH ?? "/";

/** Serves the built app at http://tessera.test without a web server. */
export async function serveDist(context: BrowserContext): Promise<void> {
  await context.route("http://tessera.test/**", async (route) => {
    let path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (!path.startsWith(BASE)) return route.fulfill({ status: 404 });
    path = `/${path.slice(BASE.length)}`;
    if (path === "/") path = "/index.html";
    const file = normalize(join(DIST, path));
    if (!file.startsWith(normalize(DIST))) return route.fulfill({ status: 403 });
    try {
      await route.fulfill({ body: await readFile(file), contentType: TYPES[extname(file)] ?? "application/octet-stream" });
    } catch {
      await route.fulfill({ status: 404 });
    }
  });
}

/** Column indexes, in display order. */
export const COL = { id: 0, customer: 2, amount: 5, fee: 6, status: 7, risk: 8 } as const;

/** One tab of the app, with helpers that read the way a person would. */
export class Sheet {
  readonly errors: string[] = [];
  readonly page: Page;

  constructor(page: Page, label = "page") {
    this.page = page;
    page.on("console", (m) => {
      if (m.type() === "error") this.errors.push(`${label}: ${m.text()}`);
    });
    page.on("pageerror", (e) => this.errors.push(`${label}: ${String(e)}`));
    page.on("dialog", (d) => void d.accept());
  }

  get grid() {
    return this.page.getByRole("grid");
  }

  async open(hash = ""): Promise<this> {
    await this.page.goto(`${BASE}${hash}`);
    await this.grid.waitFor();
    return this;
  }

  /** A cell by its on-screen row (0 = first data row) and column. */
  cell(view: number, col: number) {
    return this.page.locator(`[id$='-r${view}-c${col}']`);
  }

  async text(view: number, col: number): Promise<string> {
    return (await this.cell(view, col).innerText()).trim();
  }

  /** The polite live region under the grid. */
  get status() {
    return this.page.locator("main").getByRole("status");
  }

  get footer() {
    return this.page.locator("main p");
  }

  get editor() {
    return this.page.getByRole("textbox");
  }

  get editorError() {
    return this.page.locator("[id$='-error']");
  }

  /** The formula bar: [address, separator, contents]. */
  get address() {
    return this.page.locator("main div.mb-2 > span").nth(0);
  }

  get contents() {
    return this.page.locator("main div.mb-2 > span").nth(2);
  }

  stat(label: string) {
    return this.page.locator("span", { hasText: new RegExp(`^${label}`) });
  }

  key(k: string) {
    return this.page.keyboard.press(k);
  }

  async press(k: string, times: number) {
    for (let i = 0; i < times; i++) await this.key(k);
  }

  /** Moves the cursor to an on-screen cell with the keyboard. */
  async go(view: number, col: number) {
    await this.grid.focus();
    await this.key("Control+Home"); // the header row
    await this.press("ArrowDown", view + 1);
    await this.press("ArrowRight", col);
  }

  /** Types into the active cell and presses Enter. */
  async type(s: string) {
    await this.page.keyboard.type(s);
    await this.key("Enter");
  }

  /** Fires a clipboard event at the focused element; returns what ended up on the clipboard. */
  clip(type: "copy" | "cut" | "paste", data?: string): Promise<string> {
    return this.page.evaluate(
      ({ type, data }) => {
        const dt = new DataTransfer();
        if (data !== undefined) dt.setData("text/plain", data);
        document.activeElement?.dispatchEvent(new ClipboardEvent(type, { clipboardData: dt, bubbles: true, cancelable: true }));
        return dt.getData("text/plain");
      },
      { type, data },
    );
  }

  header(name: RegExp) {
    return this.page.getByRole("columnheader", { name });
  }

  async sortedBy(sorted: boolean) {
    if (sorted) await expect(this.page.locator("[role=columnheader][aria-sort]")).toHaveCount(1, { timeout: 20_000 });
    else await expect(this.page.locator("[role=columnheader][aria-sort]")).toHaveCount(0);
  }

  /** Waits for a formula cell's result to arrive from the worker. */
  async settled(view: number, col: number): Promise<string> {
    await expect(this.cell(view, col)).not.toHaveText("…");
    return this.text(view, col);
  }
}

/** Parses "$1,234.50" or "-$5.00" into a number. */
export const money = (s: string) => Number(s.replace(/[$,]/g, "").replace(/^\((.*)\)$/, "-$1"));
export const cents = (n: number) => Math.round(n * 100) / 100;

export const test = base.extend<{ sheet: Sheet }>({
  context: async ({ context }, use) => {
    await serveDist(context);
    await use(context);
  },
  sheet: async ({ page }, use) => {
    const sheet = new Sheet(page);
    await use(sheet);
    expect(sheet.errors, "console errors").toEqual([]);
  },
});

export { expect };
export type { Page };
