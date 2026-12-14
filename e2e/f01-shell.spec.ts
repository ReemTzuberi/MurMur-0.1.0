import { test, expect, open, nav } from "./fixtures";

test.describe("F01 app shell and navigation", () => {
  test("F01-H1 every page opens from the sidebar", async ({ page }) => {
    await open(page);
    for (const [name, heading] of [["History", "History"], ["Dictionary", "Dictionary"], ["Settings", "Settings"], ["Assistant", null], ["Home", null]] as const) {
      await nav(page, name);
      if (heading) await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    }
    await page.getByRole("button", { name: /Your profile/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your profile" })).toBeVisible();
  });

  test("F01-E1 keyboard only: Tab reaches the sidebar and Enter opens a page", async ({ page }) => {
    await open(page);
    const history = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /^History/ });
    for (let i = 0; i < 12 && !(await history.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(history).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "History" })).toBeVisible();
  });

  for (const name of ["Home", "Assistant", "History", "Dictionary", "Settings"]) {
    test(`F01-E2 accessibility scan: ${name}`, async ({ page, axe }) => {
      await open(page);
      await nav(page, name);
      await page.waitForTimeout(400);
      expect(await axe(".main")).toEqual([]);
    });
  }

  test("F01-E3 first run onboarding can be finished", async ({ page }) => {
    await page.goto("/index.html?onboarding");
    await expect(page.getByRole("heading", { name: "Meet Murmur" })).toBeVisible();
    await page.getByRole("button", { name: /get started|continue|next/i }).first().click();
    await page.getByRole("textbox", { name: "Your name" }).fill("Zoë 🚀");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { name: "Check your microphone" })).toBeVisible();
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByRole("heading", { name: "Get the speech model" })).toBeVisible();
    await page.getByRole("button", { name: "I'll do this later" }).click();
    await expect(page.getByRole("heading", { name: "Try it" })).toBeVisible();
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(page.getByRole("button", { name: /Zoë 🚀/ })).toBeVisible();
  });
});
