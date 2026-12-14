// Every spec uses this `test`: it fails on console errors, page errors and 5xx responses,
// and gives an `axe` helper that returns serious and critical accessibility problems.
import { test as base, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";

export const test = base.extend<{ guard: string[]; axe: (include?: string) => Promise<string[]> }>({
  guard: [async ({ page }, use) => {
    const problems: string[] = [];
    const notFound: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text()}${m.text().includes("404") ? ` [${notFound.join(", ")}]` : ""}`); });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    // NASA's satellite map is fetched by the Holo Desk Earth; tests get a stand-in picture
    // (a spec can still route the host itself, and its route wins)
    const earth = readFileSync(new URL("./assets/earth-test.jpg", import.meta.url));
    await page.route("https://gibs.earthdata.nasa.gov/**", (r) => r.fulfill({ contentType: "image/jpeg", body: earth }));
    page.on("response", (r) => {
      if (r.status() >= 500) problems.push(`${r.status()} ${r.url()}`);
      if (r.status() === 404) notFound.push(r.url());
    });
    await use(problems);
    expect(problems, "console errors, page errors or 5xx").toEqual([]);
  }, { auto: true }],
  axe: async ({ page }, use) => {
    await use(async (include?: string) => {
      let b = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]);
      if (include) b = b.include(include);
      const r = await b.analyze();
      return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.length}× ${v.nodes[0]?.target.join(" ")}`);
    });
  },
});
export { expect };

export async function open(page: Page, query = "") {
  await page.goto(`/index.html${query}`);
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
}
export async function nav(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: new RegExp(`^${name}`) }).click();
}
export async function openJarvis(page: Page) {
  await nav(page, "Jarvis");
  await expect(page.getByRole("tab", { name: "JARVIS" })).toBeVisible();
}
