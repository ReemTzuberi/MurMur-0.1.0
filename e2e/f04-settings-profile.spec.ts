import { test, expect, open, nav } from "./fixtures";

test.describe("F04 settings and profile", () => {
  test("F04-H1 picking a theme applies it", async ({ page }) => {
    await open(page);
    await nav(page, "Settings");
    const themes = page.getByRole("radiogroup", { name: "Theme" });
    await themes.getByRole("radio", { name: /Midnight/i }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "midnight");
  });

  test("F04-H2 profile name with emoji updates the sidebar", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: /Your profile/ }).click();
    const name = page.getByRole("textbox", { name: "Your name" });
    await name.fill("Sam 👋");
    await name.press("Tab");
    await expect(page.getByRole("button", { name: /Sam 👋/ })).toBeVisible();
  });

  test("F04-E1 profile accessibility scan", async ({ page, axe }) => {
    await open(page);
    await page.getByRole("button", { name: /Your profile/ }).click();
    await page.waitForTimeout(300);
    expect(await axe(".main")).toEqual([]);
  });
});
