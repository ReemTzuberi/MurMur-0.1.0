import { test, expect, open, nav } from "./fixtures";

test.describe("F02 history", () => {
  test("F02-H1 search filters, and a miss shows the empty state", async ({ page }) => {
    await open(page);
    await nav(page, "History");
    const search = page.getByRole("textbox", { name: "Search history" });
    await search.fill("Safari");
    await expect(page.getByText(/reproducible on Safari/)).toBeVisible();
    await search.fill("zzz-no-such-thing");
    await expect(page.getByRole("heading", { name: "Nothing matches" })).toBeVisible();
  });

  test("F02-H2 delete one entry", async ({ page }) => {
    await open(page);
    await nav(page, "History");
    await expect(page.getByRole("heading", { level: 1, name: "History" })).toBeVisible();
    const rows = page.getByRole("button", { name: "Delete" });
    await expect(rows.first()).toBeVisible();
    const before = await rows.count();
    await rows.first().click();
    await expect(rows).toHaveCount(before - 1);
  });

  test("F02-N1 clear all needs a second click", async ({ page }) => {
    await open(page);
    await nav(page, "History");
    await page.getByRole("button", { name: "Clear all" }).click();
    await expect(page.getByRole("button", { name: "Click again to delete all" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete" }).first()).toBeVisible();
    await page.getByRole("button", { name: "Click again to delete all" }).click();
    await expect(page.getByRole("heading", { name: "No dictations yet" })).toBeVisible();
  });
});
