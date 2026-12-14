import { test, expect, open, nav } from "./fixtures";

test.describe("F05 assistant page", () => {
  test("F05-H1 typed question gets an answer in the history", async ({ page }) => {
    await open(page);
    await nav(page, "Assistant");
    const ask = page.getByRole("textbox", { name: /^Ask / });
    await ask.fill("How long to walk to the beach?");
    await ask.press("Enter");
    await expect(ask).toHaveValue("");
    await expect(page.getByText(/forty minutes on foot/).first()).toBeVisible();
  });

  test("F05-N1 empty question sends nothing", async ({ page }) => {
    await open(page);
    await nav(page, "Assistant");
    const before = await page.getByText(/forty minutes on foot/).count();
    await page.getByRole("button", { name: "Send" }).click();
    await page.waitForTimeout(1200);
    await expect(page.getByText(/forty minutes on foot/)).toHaveCount(before);
  });
});
