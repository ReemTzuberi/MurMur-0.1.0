import { test, expect, open, openJarvis } from "./fixtures";

const SCAN = { t: 0, thumb: "", scan: { identity: { name: "Meta Quest 2 Touch controller", category: "controller" }, guides: [], grounded: true, ideas: [], teardown: { difficulty: "", tools: [], warnings: [], steps: [] },
  components: [
    { name: "2-axis analog thumbstick", part_number: "", group: "input", function: "Reads stick position.", confirmed: true, reuse: "easy", how_to_reuse: "Wire X/Y to ESP32 ADC pins.", hazard: "" },
    { name: "Haptic motor", part_number: "", group: "output", function: "Vibrates.", confirmed: true, reuse: "easy", how_to_reuse: "DRV2605 board.", hazard: "" },
    { name: "Bluetooth microcontroller", part_number: "nRF52832", group: "connectivity", function: "Radio link.", confirmed: true, reuse: "no", how_to_reuse: "", hazard: "" },
  ] } };
const MODEL = { name: "Phone stand", parts: [{ name: "base", shape: "box", size: [90, 8, 70], pos: [0, 4, 0], rot: [0, 0, 0], color: "#4fc3f7" }] };

type Hook = { __holoHands: { handStep: (h: unknown[], t: number) => void; stage: HTMLElement } };

test.describe("F15 Holo Desk: hardware bench, view and new windows", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(([scan, model]) => {
      localStorage.setItem("murmur-hwscans", JSON.stringify([scan]));
      localStorage.setItem("murmur-workshop-model", JSON.stringify(model));
    }, [SCAN, MODEL] as const);
    await open(page);
    await openJarvis(page);
    await page.getByRole("tab", { name: "HOLO DESK" }).click();
    await expect(page.getByRole("navigation", { name: "Holo Desk apps" })).toBeVisible();
  });

  test("F15-H1 lay a scan's parts out, flip one and drag one into salvage with a pinch", async ({ page }) => {
    const dock = page.getByRole("navigation", { name: "Holo Desk apps" });
    await dock.getByRole("button", { name: "Hardware bench", exact: true }).click();
    await page.getByRole("region", { name: "Hardware bench" }).getByRole("button", { name: /Meta Quest 2 Touch controller/ }).click();
    await expect(page.locator(".hpart")).toHaveCount(3);
    await page.getByRole("button", { name: "Close Hardware bench" }).click();
    await page.waitForTimeout(900); // parts fly out
    // mouse click flips a part to its details
    await page.locator(".hpart", { hasText: "Haptic motor" }).click();
    await expect(page.getByText("DRV2605 board.")).toBeVisible();
    // a hand pinches the thumbstick part and drops it on the bin
    const moved = await page.evaluate(async () => {
      const w = window as unknown as Hook;
      const s = w.__holoHands.stage.getBoundingClientRect();
      const chip = [...document.querySelectorAll<HTMLElement>(".hpart")].find((c) => c.textContent?.includes("thumbstick"))!.getBoundingClientRect();
      const bin = document.querySelector(".hbin")!.getBoundingClientRect();
      const from: [number, number] = [chip.left - s.left + chip.width / 2, chip.top - s.top + chip.height / 2];
      const to: [number, number] = [bin.left - s.left + bin.width / 2, bin.top - s.top + bin.height / 2];
      const key = {};
      const step = (p: [number, number], pinch: boolean, t: number) => w.__holoHands.handStep([{ key, tip: p, pinch, pinchAt: p, open: false, palm: [p[0], p[1] + 80] }], t);
      let t = performance.now();
      step(from, false, t);
      for (let i = 0; i <= 12; i++) { const k = i / 12; step([from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k], true, (t += 40)); }
      step(to, false, (t += 40));
      return true;
    });
    expect(moved).toBe(true);
    await expect(page.locator(".hpart", { hasText: "thumbstick" })).toHaveCount(0);
    await expect(page.locator(".hpart")).toHaveCount(2);
  });

  test("F15-H2 clarity slider and trails switch", async ({ page }) => {
    const clarity = page.getByRole("slider", { name: "Camera clarity" });
    await expect(clarity).toHaveAttribute("aria-valuenow", "85");
    await clarity.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(clarity).toHaveAttribute("aria-valuenow", "80");
    const trails = page.getByRole("button", { name: "TRAILS ON" });
    await trails.click();
    await expect(page.getByRole("button", { name: "TRAILS OFF" })).toHaveAttribute("aria-pressed", "false");
  });

  test("F15-H3 new windows: missions, protocols, running now, 3D model", async ({ page }) => {
    const dock = page.getByRole("navigation", { name: "Holo Desk apps" });
    await dock.getByRole("button", { name: "Missions", exact: true }).click();
    await page.getByRole("region", { name: "Missions" }).getByRole("button", { name: /Record a demo video/ }).click();
    await expect(page.getByRole("region", { name: "Missions" }).getByRole("button", { name: /☑ Record a demo video/ })).toBeVisible();
    await dock.getByRole("button", { name: "Protocols", exact: true }).click();
    await expect(page.getByRole("region", { name: "Protocols" }).getByRole("button", { name: /Stark Protocol/ })).toBeVisible();
    await dock.getByRole("button", { name: "Running now", exact: true }).click();
    await expect(page.getByRole("region", { name: "Running now" }).getByText("Health check")).toBeVisible();
    await dock.getByRole("button", { name: "3D model", exact: true }).click();
    await page.getByRole("region", { name: "3D model" }).getByRole("button", { name: "SHOW MY MODEL" }).click();
    await expect(page.locator(".banner")).toHaveText(/MODEL · PHONE STAND/);
  });

  test("F15-H4 engineering signs: ✌ lays the parts out; the gesture list shows only engineering moves", async ({ page }) => {
    // a synthetic hand in a 384×216 camera frame: index and middle up, ring and pinky curled, thumb tucked
    const peace = () => {
      const cx = 190, cy = 150, s = 30;
      const k: [number, number, number][] = [[cx, cy, 0]];
      // thumb: folded across the palm
      k.push([cx - 0.45 * s, cy - 0.25 * s, 0], [cx - 0.5 * s, cy - 0.55 * s, 0], [cx - 0.25 * s, cy - 0.7 * s, 0], [cx - 0.05 * s, cy - 0.72 * s, 0]);
      const xs = [-0.3, 0, 0.25, 0.48];
      xs.forEach((x, f) => {
        const up = f < 2;
        const mx = cx + x * s, my = cy - 0.95 * s;
        if (up) k.push([mx, my, 0], [mx, my - 0.45 * s, 0], [mx, my - 0.8 * s, 0], [mx, my - 1.1 * s, 0]);
        else k.push([mx, my, 0], [mx, my - 0.35 * s, -8], [mx, my - 0.1 * s, -14], [mx, my + 0.2 * s, -10]);
      });
      return [{ score: 0.95, keypoints: k }];
    };
    await expect(page.locator(".hpart")).toHaveCount(0);
    await page.evaluate(async (hands) => {
      const w = window as unknown as { __holoHands: { inject: (h: unknown) => void } };
      for (let i = 0; i < 40; i++) { w.__holoHands.inject(hands); await new Promise((r) => setTimeout(r, 40)); }
    }, peace());
    await expect(page.locator(".hpart")).toHaveCount(3);
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "Gestures", exact: true }).click();
    const help = page.getByRole("region", { name: "Gestures" });
    await expect(help.getByText("Tick off the next objective of your active mission")).toBeVisible();
    await expect(help.getByText(/volume|track|YouTube/i)).toHaveCount(0);
  });
});
