import { test, expect, open, openJarvis } from "./fixtures";

test.describe("F11 World view", () => {
  test.beforeEach(async ({ page }) => {
    // a plain stand-in Earth picture instead of NASA's (the tests run offline)
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
    await page.route("https://gibs.earthdata.nasa.gov/**", (r) => r.fulfill({ contentType: "image/png", body: png }));
    await open(page);
    await openJarvis(page);
    await page.getByRole("tab", { name: "WORLD" }).click();
    await expect(page.getByRole("textbox", { name: "Search a country" })).toBeVisible();
  });

  test("F11-H1 live layers load with counts", async ({ page }) => {
    await expect(page.getByText("ACCIDENTS & INCIDENTS", { exact: true })).toBeVisible();
    const row = (name: string) => page.locator("label.wlayer", { hasText: name });
    await expect(row("Earthquakes").locator("em")).toHaveText("4");
    await expect(row("Volcanoes").locator("em")).toHaveText("2");
    await expect(row("Planes").locator("em")).toHaveText("900");
    // headlines are placed on the country they mention
    await expect(page.getByRole("button", { name: /Train derails in central Japan.*Japan/ })).toBeVisible();
  });

  test("F11-H2 search a country: suggestions, then its card and news", async ({ page }) => {
    const box = page.getByRole("textbox", { name: "Search a country" });
    await box.fill("jap");
    await page.getByRole("option", { name: /Japan/ }).click();
    await expect(page.getByText("JAPAN", { exact: true })).toBeVisible();
    await expect(page.getByText("126.3 million")).toBeVisible();
    await expect(page.getByRole("button", { name: /Japan: parliament passes new budget/ })).toBeVisible();
  });

  test("F11-E1 aliases and Enter work; unknown names say so", async ({ page }) => {
    const box = page.getByRole("textbox", { name: "Search a country" });
    await box.fill("usa");
    await box.press("Enter");
    await expect(page.getByText("UNITED STATES", { exact: true })).toBeVisible();
    await box.fill("Narnia");
    await box.press("Enter");
    await expect(page.getByText("NO COUNTRY BY THAT NAME")).toBeVisible();
  });

  test("F11-E2 switching a layer off and on", async ({ page }) => {
    const cb = page.getByRole("checkbox", { name: "Earthquakes" });
    await cb.uncheck();
    await expect(cb).not.toBeChecked();
    await cb.check();
    await expect(cb).toBeChecked();
  });

  test("F11-H3 map styles switch", async ({ page }) => {
    const styles = page.getByRole("radiogroup", { name: "Map style" });
    await styles.getByRole("radio", { name: /Night lights/ }).click();
    await expect(styles.getByRole("radio", { name: /Night lights/ })).toHaveAttribute("aria-checked", "true");
    await styles.getByRole("radio", { name: /Hologram/ }).click();
    await expect(styles.getByRole("radio", { name: /Hologram/ })).toHaveAttribute("aria-checked", "true");
  });

  test("F11-H4 an incident opens its details and flies there", async ({ page }) => {
    await page.getByRole("button", { name: /Train derails in central Japan/ }).click();
    await expect(page.getByRole("button", { name: "FLY HERE" })).toBeVisible();
    await expect(page.getByText("Japan · NHK")).toBeVisible();
  });

  test("F11-H5 VR link shows the address and code", async ({ page }) => {
    await page.getByRole("button", { name: "OPEN IN VR" }).click();
    await expect(page.getByText("https://192.168.1.23:7443/vr.html")).toBeVisible();
    await expect(page.getByText("CODE K7P2QX", { exact: true })).toBeVisible();
  });

  test("F11-E3 accessibility scan of the World panels", async ({ page, axe }) => {
    await page.waitForTimeout(500);
    expect(await axe(".panel.left")).toEqual([]);
    expect(await axe(".panel.right")).toEqual([]);
  });
});

test("F12-H1 VR page connects with the code and explains when VR isn't available", async ({ page }) => {
  await page.route("**/api/world**", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ quakes: [{ lat: 1, lon: 2, mag: 5.2, depth_km: 10, place: "x", time: 0, url: "" }], events: [], incidents: [], errors: [] }) }));
  await page.route("**/api/planes**", (r) => r.fulfill({ contentType: "application/json", body: "[]" }));
  await page.route("https://gibs.earthdata.nasa.gov/**", (r) => r.fulfill({ status: 204, body: "" }));
  await page.goto("/vr.html");
  await page.getByRole("textbox", { name: "Code shown in Murmur on your PC" }).fill("k7p2qx");
  await page.getByRole("button", { name: "CONNECT" }).click();
  await expect(page.getByText(/Connected · 1 earthquakes/)).toBeVisible();
  await expect(page.getByRole("button", { name: "ENTER VR" })).toBeDisabled();
});
