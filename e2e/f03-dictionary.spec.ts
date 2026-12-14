import { test, expect, open, nav } from "./fixtures";

test.describe("F03 dictionary", () => {
  test("F03-H1 add and remove a replacement", async ({ page }) => {
    await open(page);
    await nav(page, "Dictionary");
    await page.getByRole("textbox", { name: "When I say" }).fill("open ai");
    await page.getByRole("textbox", { name: "Write" }).fill("OpenAI");
    await page.getByRole("button", { name: "Add" }).click();
    await expect(page.getByRole("button", { name: "Remove open ai" })).toBeVisible();
    await page.getByRole("button", { name: "Remove open ai" }).click();
    await expect(page.getByRole("button", { name: "Remove open ai" })).toHaveCount(0);
  });

  test("F03-N1 empty fields are refused", async ({ page }) => {
    await open(page);
    await nav(page, "Dictionary");
    await expect(page.getByRole("heading", { level: 1, name: "Dictionary" })).toBeVisible();
    const rules = page.getByRole("button", { name: /^Remove/ });
    const before = await rules.count();
    await page.getByRole("textbox", { name: "When I say" }).fill("only one side");
    await page.getByRole("button", { name: "Add" }).click();
    await expect(page.getByText("Fill in both fields")).toBeVisible();
    await expect(rules).toHaveCount(before);
  });

  test("F03-E1 accents, emoji and very long text", async ({ page }) => {
    await open(page);
    await nav(page, "Dictionary");
    const long = "x".repeat(300);
    await page.getByRole("textbox", { name: "When I say" }).fill("café ☕");
    await page.getByRole("textbox", { name: "Write" }).fill(long);
    await page.getByRole("textbox", { name: "Write" }).press("Enter");
    await expect(page.getByRole("button", { name: "Remove café ☕" })).toBeVisible();
    const overflow = await page.locator(".main").evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(overflow, "long text must not push the page sideways").toBe(false);
  });

  test("F03-E2 double click on Add adds once", async ({ page }) => {
    await open(page);
    await nav(page, "Dictionary");
    await page.getByRole("textbox", { name: "When I say" }).fill("g p t");
    await page.getByRole("textbox", { name: "Write" }).fill("GPT");
    await page.getByRole("button", { name: "Add" }).dblclick();
    await expect(page.getByRole("button", { name: "Remove g p t" })).toHaveCount(1);
  });
});
