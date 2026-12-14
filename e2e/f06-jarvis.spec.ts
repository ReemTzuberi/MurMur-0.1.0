import { test, expect, open, nav, openJarvis } from "./fixtures";

test.describe("F06 Jarvis view", () => {
  test("F06-H1 typed question shows in the conversation and the face talks", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    const ask = page.getByRole("textbox", { name: "Ask a question" });
    await ask.fill("how far is the beach");
    await ask.press("Enter");
    await expect(page.getByText("how far is the beach")).toBeVisible();
    await expect(page.getByText(/forty minutes on foot/)).toBeVisible();
    await expect(page.getByText("SPEAKING", { exact: true })).toBeVisible();
    await expect(page.getByText("STANDING BY", { exact: true })).toBeVisible({ timeout: 8000 });
  });

  test("F06-H2 wallpaper: set, another, put back", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    const box = page.getByRole("textbox", { name: "Describe a wallpaper" });
    await box.fill("snowy mountains");
    await box.press("Enter");
    await expect(page.getByRole("img", { name: /Sunset, Kuta/ })).toBeVisible();
    await expect(page.getByText("SNOWY MOUNTAINS")).toBeVisible();
    await page.getByRole("button", { name: "ANOTHER" }).click();
    await expect(page.getByRole("img", { name: /Sunset, Kuta/ })).toBeVisible();
    await page.getByRole("button", { name: "PUT BACK" }).click();
    await expect(page.getByRole("img", { name: /Sunset, Kuta/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "SURPRISE ME" })).toBeVisible();
  });

  test("F06-E1 double click on the wallpaper button sends one request", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    let calls = 0;
    page.on("console", (m) => { if (m.text().includes("wallpaper-call")) calls++; });
    await page.evaluate(() => {
      const w = window as unknown as { __wpCalls: number };
      w.__wpCalls = 0;
    });
    await page.getByRole("button", { name: "SURPRISE ME" }).dblclick();
    await expect(page.getByRole("img", { name: /Sunset, Kuta/ })).toBeVisible();
    expect(calls).toBeLessThanOrEqual(1);
  });

  test("F06-E2 tabs switch with keyboard and mouse", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    for (const tab of ["HOLO DESK", "FACE ID", "NETWORK RADAR", "JARVIS"]) {
      await page.getByRole("tab", { name: tab }).click();
      await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
    }
    await page.getByRole("tab", { name: "FACE ID" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("tab", { name: "FACE ID" })).toHaveAttribute("aria-selected", "true");
  });

  test("F06-E3 full screen hides the sidebar, Esc brings it back", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    await page.getByRole("button", { name: "Full screen" }).click();
    await expect(page.getByRole("navigation", { name: "Main" })).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  });

  test("F06-E4 leaving Jarvis turns the camera off", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    await page.getByRole("tab", { name: "HOLO DESK" }).click();
    await expect.poll(() => page.evaluate(() => !!(document.querySelector("#h-cam") as HTMLVideoElement)?.srcObject), { timeout: 15000 }).toBe(true);
    await nav(page, "Home");
    await expect.poll(() => page.evaluate(() => !!(document.querySelector("#h-cam") as HTMLVideoElement)?.srcObject)).toBe(false);
  });

  test("F06-E5 small window: nothing overlaps the face area", async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 640 });
    await open(page);
    await openJarvis(page);
    const right = await page.getByRole("textbox", { name: "Ask a question" }).boundingBox();
    expect(right).not.toBeNull();
    expect(right!.x + right!.width).toBeLessThanOrEqual(960);
  });

  test("F06-E6 Jarvis accessibility scan", async ({ page, axe }) => {
    await open(page);
    await openJarvis(page);
    await page.waitForTimeout(500);
    expect(await axe(".holo-host")).toEqual([]);
  });
});

test.describe("F07 Holo Desk and Face ID", () => {
  test.describe.configure({ mode: "serial" });
  test("F07-H1 hand tracking runs on WebAssembly without freezing the window", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    const logs: string[] = [];
    page.on("console", (m) => logs.push(m.text()));
    await page.getByRole("tab", { name: "HOLO DESK" }).click();
    await expect.poll(() => logs.some((l) => /hand models ready/.test(l)), { timeout: 30000 }).toBe(true);
    const r = await page.evaluate(() => new Promise<{ fps: number; worst: number }>((res) => {
      let n = 0, worst = 0, last = performance.now(); const t0 = last;
      const f = (t: number) => { n++; worst = Math.max(worst, t - last); last = t; if (t - t0 < 3000) requestAnimationFrame(f); else res({ fps: n / ((t - t0) / 1000), worst }); };
      requestAnimationFrame(f);
    }));
    // the bug was the window freezing for up to a second at a time while tracking ran
    expect(r.fps).toBeGreaterThan(20);
    expect(r.worst).toBeLessThan(250);
  });

  test("F07-H2 Face ID shows the vision engine and loads quickly", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    const t0 = Date.now();
    await page.getByRole("tab", { name: "FACE ID" }).click();
    await expect(page.getByText(/FPS · (WASM|WEBGL)/)).toBeVisible({ timeout: 15000 });
    expect(Date.now() - t0).toBeLessThan(15000);
  });

  test("F07-N1 enrolling with no face in view fails clearly", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    await page.getByRole("tab", { name: "FACE ID" }).click();
    await page.getByRole("button", { name: "ADD MY FACE" }).click();
    await expect(page.getByText("COULDN'T GET A CLEAR SCAN · TRY AGAIN")).toBeVisible({ timeout: 15000 });
  });

  test("F08-H1 network radar scans and lists devices", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    await page.getByRole("tab", { name: "NETWORK RADAR" }).click();
    await expect(page.getByText("9 DEVICES", { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("Alex-iPhone")).toBeVisible();
    await page.getByRole("button", { name: "SCAN AGAIN" }).click();
    await expect(page.getByRole("button", { name: "SCANNING…" })).toBeDisabled();
  });
});
