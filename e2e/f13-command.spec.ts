import { test, expect, open, openJarvis } from "./fixtures";

async function tab(page: import("@playwright/test").Page, name: string) {
  await page.getByRole("tab", { name, exact: true }).click();
}

test.describe("F13 Command center", () => {
  test.beforeEach(async ({ page }) => {
    await open(page);
    await openJarvis(page);
    await tab(page, "COMMAND");
  });

  test("F13-H1 overview shows health, agents, suggestions and protocols", async ({ page }) => {
    await expect(page.getByText("SYSTEM HEALTH")).toBeVisible();
    await expect(page.getByText("Research: solid-state batteries")).toBeVisible();
    await expect(page.getByRole("button", { name: /Snap your editor and browser/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Stark Protocol/ })).toBeVisible();
    await expect(page.locator(".xctx").getByText("CODING")).toBeVisible();
  });

  test("F13-H2 a mission is planned into objectives and can be ticked off", async ({ page }) => {
    await tab(page, "MISSION CONTROL");
    await page.getByRole("textbox", { name: "New mission goal" }).fill("Build a self-watering plant pot");
    await page.getByRole("button", { name: "PLAN WITH AI" }).click();
    await expect(page.locator(".xmission").getByText("Plant pot prototype")).toBeVisible();
    const box = page.getByRole("checkbox", { name: "Wire the soil sensor" });
    await box.check();
    await expect(box).toBeChecked();
  });

  test("F13-H3 memory: save and search", async ({ page }) => {
    await tab(page, "MISSION CONTROL");
    await page.getByRole("textbox", { name: "New memory" }).fill("The drone frame is 250 mm wide");
    await page.getByRole("button", { name: "SAVE" }).click();
    await expect(page.getByText("The drone frame is 250 mm wide")).toBeVisible();
    await page.getByRole("textbox", { name: "Search memory" }).fill("petg");
    await expect(page.getByText("Decided to use PETG for the robot arm links")).toBeVisible();
    await expect(page.getByText("The drone frame is 250 mm wide")).toBeHidden();
  });

  test("F13-H4 digital twin, windows on the monitor map, and the health check with fixes", async ({ page }) => {
    await tab(page, "DIGITAL TWIN");
    await expect(page.getByText("DESKTOP-DEMO")).toBeVisible();
    await expect(page.getByText(/Basic Render Driver — no driver/)).toBeVisible();
    await page.locator(".xmonmap").getByRole("button", { name: "Spotify" }).click();
    await expect(page.getByRole("button", { name: "→ MONITOR 1" })).toBeVisible();
    await expect(page.getByText("No graphics driver installed")).toBeVisible();
    await page.getByRole("button", { name: "CLEAN TEMP FILES" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "DO IT" }).click();
    await expect(page.locator(".toast").getByText(/freed/)).toBeVisible();
  });

  test("F13-H7 developer: rebuild Murmur asks first", async ({ page }) => {
    await tab(page, "DIGITAL TWIN");
    await expect(page.getByText(/Finished 1 bundle/)).toBeVisible();
    const auto = page.getByRole("checkbox", { name: /Let Claude update Murmur/ });
    await expect(auto).not.toBeChecked();
    await page.getByText("Let Claude update Murmur").click();
    await expect(auto).toBeChecked();
    await page.getByRole("button", { name: "BUILD & INSTALL" }).click();
    await expect(page.getByRole("dialog")).toContainText("Build and install Murmur");
    await page.getByRole("button", { name: "BUILD", exact: true }).click();
    await expect(page.locator(".toast").getByText("Building Murmur")).toBeVisible();
  });

  test("F13-E1 terminal: risky commands need two confirmations, cancel runs nothing", async ({ page }) => {
    await tab(page, "DIGITAL TWIN");
    const input = page.getByRole("textbox", { name: "PowerShell command" });
    await input.fill("Remove-Item C:\\temp\\x");
    await expect(page.locator(".xbadge.risk-danger")).toHaveText("DANGER");
    await page.getByRole("button", { name: "RUN", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("This can delete files");
    await page.getByRole("button", { name: "CANCEL" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.locator(".xshell")).toHaveCount(0);
    await input.fill("Get-Process chrome");
    await page.getByRole("button", { name: "RUN", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "RUN" }).click();
    await expect(page.locator(".xshell")).toContainText("exit 0");
  });

  test("F13-H5 files and protocols", async ({ page }) => {
    await tab(page, "FILES");
    await page.getByRole("button", { name: /▣ dev/ }).click();
    await expect(page.getByRole("button", { name: /robot-arm\.stl/ })).toBeVisible();
    await tab(page, "PROTOCOLS");
    await page.getByRole("button", { name: "Run Stark Protocol" }).click();
    await expect(page.locator(".toast").getByText("Engaged")).toBeVisible();
    await page.getByRole("textbox", { name: "Scheduled command" }).fill("system status");
    await page.getByRole("button", { name: "ADD TO SCHEDULE" }).click();
    await expect(page.getByText(/08:00 · System status/)).toBeVisible();
  });

  test("F13-H6 privacy and voice identity", async ({ page }) => {
    await tab(page, "PRIVACY & VOICE");
    for (let i = 1; i <= 3; i++) await page.getByRole("button", { name: `RECORD CLIP ${i}/3` }).click();
    await expect(page.getByText("Voiceprint saved")).toBeVisible();
    await page.getByRole("button", { name: "TEST MY VOICE" }).click();
    await expect(page.getByText(/That's you/)).toBeVisible();
    await page.getByText("Voice lock").click();
  });

  test("F13-E2 accessibility of every section", async ({ page, axe }) => {
    for (const s of ["OVERVIEW", "MISSION CONTROL", "DIGITAL TWIN", "FILES", "PROTOCOLS", "SMART HOME", "PRIVACY & VOICE"]) {
      await tab(page, s);
      await page.waitForTimeout(400);
      expect(await axe(".xview[data-x=command]"), s).toEqual([]);
    }
  });
});

test.describe("F14 Minds, Workshop and Vision", () => {
  test.beforeEach(async ({ page }) => {
    await open(page);
    await openJarvis(page);
  });

  test("F14-H1 research streams a report with sources and can become a mission", async ({ page }) => {
    await tab(page, "MINDS");
    await page.getByRole("radio", { name: /^RESEARCH/ }).click();
    await page.getByRole("textbox", { name: "What should Jarvis think about?" }).fill("Solid-state batteries");
    await page.getByRole("button", { name: "THINK" }).click();
    await expect(page.locator(".xreport").getByRole("heading", { name: "Key findings" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Wikipedia: Solid-state battery" })).toBeVisible();
    await expect(page.locator(".xreport table")).toBeVisible();
    await page.getByRole("button", { name: "MAKE IT A MISSION" }).click();
    await expect(page.getByText("Mission created in Mission Control.")).toBeVisible();
  });

  test("F14-H2 workshop: build a model, edit a part, blueprints and materials", async ({ page }) => {
    await tab(page, "WORKSHOP");
    await page.getByRole("textbox", { name: "Describe the model" }).fill("a phone stand");
    await page.getByRole("button", { name: "BUILD" }).click();
    await expect(page.getByRole("button", { name: "cable hole · cylinder" })).toBeVisible();
    await expect(page.getByText(/g in PLA/)).toBeVisible();
    await page.getByRole("button", { name: "base · box" }).click();
    await page.getByRole("spinbutton", { name: "base size y" }).fill("20");
    await page.getByRole("spinbutton", { name: "base size y" }).press("Enter");
    await page.getByRole("tab", { name: "BLUEPRINTS" }).click();
    await expect(page.locator(".xsvg svg").first()).toBeVisible();
    await page.getByRole("textbox", { name: "Describe the diagram" }).fill("plant waterer");
    await page.getByRole("button", { name: "GENERATE" }).click();
    await expect(page.locator(".xsvg svg text", { hasText: "ESP32" })).toBeVisible();
    await page.getByRole("tab", { name: "MATERIALS" }).click();
    await page.getByRole("checkbox", { name: "Compare Titanium Ti-6Al-4V" }).check();
    await expect(page.locator(".xcmp").first()).toContainText("Titanium");
  });

  test("F14-E1 beam simulation flags an unsafe design", async ({ page }) => {
    await tab(page, "WORKSHOP");
    await page.getByRole("tab", { name: "SIMULATE" }).click();
    await page.getByRole("spinbutton", { name: "Load (N)" }).fill("5000");
    await page.getByRole("spinbutton", { name: "Load (N)" }).press("Tab");
    await expect(page.getByText(/WILL FAIL/)).toBeVisible();
  });

  test("F14-H3 vision answers about the camera", async ({ page }) => {
    await page.context().grantPermissions(["camera"]);
    await tab(page, "VISION");
    await page.getByRole("radio", { name: /^DESCRIBE/ }).click();
    await page.getByRole("radio", { name: "▭ SCREEN" }).click();
    await page.getByRole("button", { name: "LOOK" }).click();
    await expect(page.locator(".xanswer")).toContainText("ESP32 board");
  });

  test("F14-H4 hardware scan: crop, angles, structured parts list, add to inventory", async ({ page }) => {
    await page.context().grantPermissions(["camera"]);
    await tab(page, "VISION");
    await expect(page.getByRole("radio", { name: /^HARDWARE SCAN/ })).toHaveAttribute("aria-checked", "true");
    await page.getByRole("radio", { name: "◉ CAMERA" }).click();
    const crop = page.getByRole("application", { name: "Drag to crop" });
    await expect(crop).toBeVisible();
    await page.waitForTimeout(800);
    const b = (await crop.boundingBox())!;
    await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.7, b.y + b.height * 0.75, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByText(/Cropped: only the box is sent/)).toBeVisible();
    await page.getByRole("button", { name: /ADD ANGLE/ }).click();
    await expect(page.getByRole("img", { name: "Angle 1" })).toBeVisible();
    await page.getByRole("textbox", { name: "What the device is, if you know" }).fill("Quest 2 controller");
    await page.getByRole("button", { name: "SCAN", exact: true }).click();
    const result = page.locator(".xhw");
    await expect(result.getByRole("heading", { name: "Meta Quest 2 Touch controller (right)" })).toBeVisible();
    await expect(result.getByText("FCC ID 2AGOZ-KW49CM")).toBeVisible();
    await expect(result.getByRole("region", { name: "INPUT" }).getByText("2-axis analog thumbstick")).toBeVisible();
    await expect(result.getByText("CONFIRMED").first()).toBeVisible();
    await expect(result.getByText("LIKELY").first()).toBeVisible();
    await expect(result.getByText("T5 Torx Screwdriver")).toBeVisible();
    await result.getByRole("button", { name: "ADD REUSABLE PARTS TO INVENTORY" }).click();
    await expect(result.getByText("4 parts added to the Workshop inventory.")).toBeVisible();
    await expect(page.getByRole("button", { name: /Meta Quest 2 Touch controller \(right\) 6 parts/ })).toBeVisible();
  });

  test("F14-E2 accessibility of Minds, Workshop and Vision", async ({ page, axe }) => {
    for (const t of ["MINDS", "WORKSHOP", "VISION"]) {
      await tab(page, t);
      await page.waitForTimeout(500);
      expect(await axe(`.xview[data-x=${t === "VISION" ? "vision" : t.toLowerCase()}]`), t).toEqual([]);
    }
  });
});
