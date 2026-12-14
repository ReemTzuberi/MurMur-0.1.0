import { test, expect, open, openJarvis } from "./fixtures";

test.describe("F09 Holo Desk windows", () => {
  test.beforeEach(async ({ page }) => {
    // fixed stand-ins for the outside services, so the tests don't depend on the internet
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
    await page.route("https://i.ytimg.com/**", (r) => r.fulfill({ contentType: "image/png", body: png }));
    // a stand-in player that speaks the same messages as YouTube's embed
    await page.route("https://www.youtube-nocookie.com/**", (r) => r.fulfill({ contentType: "text/html", body: `<body style="background:#000"><script>
      let t = 30, dur = 200, state = 1, port = null;
      addEventListener("message", (e) => { const m = JSON.parse(e.data);
        if (m.event === "listening") { port = e.source; }
        if (m.func === "pauseVideo") state = 2; if (m.func === "playVideo") state = 1; if (m.func === "seekTo") t = m.args[0];
        document.title = state === 2 ? "paused" : "playing"; });
      setInterval(() => { if (state === 1) t += 0.25; port && port.postMessage(JSON.stringify({ event: "infoDelivery", info: { currentTime: t, duration: dur, playerState: state } }), "*"); }, 250);
    </script></body>` }));
    await page.route("https://api.open-meteo.com/**", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({
      current: { temperature_2m: 18.4, apparent_temperature: 17.9, weather_code: 2, wind_speed_10m: 12, relative_humidity_2m: 61 },
      hourly: { time: Array.from({ length: 12 }, (_, i) => `2026-12-12T${String(21 + i).padStart(2, "0")}:00`), temperature_2m: Array.from({ length: 12 }, (_, i) => 18 - i * 0.4), weather_code: Array(12).fill(1) },
    }) }));
    await open(page);
    await openJarvis(page);
    await page.getByRole("tab", { name: "HOLO DESK" }).click();
    await expect(page.getByRole("navigation", { name: "Holo Desk apps" })).toBeVisible();
  });

  test("F09-H1 the dock opens and closes every panel", async ({ page }) => {
    const dock = page.getByRole("navigation", { name: "Holo Desk apps" });
    for (const name of ["YouTube", "Music", "System", "Weather", "Notes", "Timer", "Gestures"]) {
      await dock.getByRole("button", { name, exact: true }).click();
      await expect(page.getByRole("region", { name })).toBeVisible();
    }
    await dock.getByRole("button", { name: "Close all panels" }).click();
    await expect(page.locator("section.hp")).toHaveCount(0);
  });

  test("F09-H2 YouTube: search, play inside the desk, back to results", async ({ page }) => {
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "YouTube", exact: true }).click();
    const panel = page.getByRole("region", { name: "YouTube" });
    await panel.getByRole("textbox", { name: "Search YouTube" }).fill("lofi");
    await panel.getByRole("textbox", { name: "Search YouTube" }).press("Enter");
    await expect(panel.getByText("3 videos for “lofi”")).toBeVisible();
    await panel.getByRole("button", { name: /Chill Lofi Mix/ }).click();
    await expect(panel.locator("iframe[src*='youtube-nocookie.com/embed/rUxyKA_-grg']")).toHaveCount(1);
    await panel.getByRole("button", { name: "◀ BACK" }).click();
    await expect(panel.getByRole("button", { name: /Chill Lofi Mix/ })).toBeVisible();
  });

  test("F09-H5 video controls: pause, skip, and drag the position bar", async ({ page }) => {
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "YouTube", exact: true }).click();
    const panel = page.getByRole("region", { name: "YouTube" });
    await panel.getByRole("button", { name: "lofi beats" }).click();
    await panel.getByRole("button", { name: /Chill Lofi Mix/ }).click();
    const bar = panel.getByRole("slider", { name: "Video position" });
    await expect(panel.getByText(/\/ 3:20$/)).toBeVisible();
    await panel.getByRole("button", { name: "Pause" }).click();
    await expect(panel.getByRole("button", { name: "Play" })).toBeVisible();
    const box = (await bar.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
    await expect(bar).toHaveAttribute("aria-valuenow", "50");
    await expect(panel.getByText("1:40 / 3:20")).toBeVisible();
    await panel.getByRole("button", { name: "Forward 10 seconds" }).click();
    await expect(panel.getByText("1:50 / 3:20")).toBeVisible();
  });

  test("F09-H6 watched videos show up in History", async ({ page }) => {
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "YouTube", exact: true }).click();
    const panel = page.getByRole("region", { name: "YouTube" });
    await panel.getByRole("button", { name: "music mix" }).click();
    await panel.getByRole("button", { name: /1 A.M Study Session/ }).click();
    await panel.getByRole("button", { name: "◀ BACK" }).click();
    await panel.getByRole("tab", { name: "HISTORY" }).click();
    await expect(panel.getByRole("button", { name: /1 A.M Study Session.*just now/ })).toBeVisible();
    await panel.getByRole("button", { name: "CLEAR HISTORY" }).click();
    await expect(panel.getByText("Nothing watched yet.")).toBeVisible();
  });

  test("F09-H3 Everything menu lists panels and apps, and launches an app", async ({ page }) => {
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "Everything" }).click();
    const panel = page.getByRole("region", { name: "Everything" });
    await expect(panel.getByRole("button", { name: /Spotify/ })).toBeVisible();
    await panel.getByRole("button", { name: /Calculator/ }).click();
    await expect(panel.getByText("Opened Calculator.")).toBeVisible();
    await panel.getByRole("button", { name: /Timer/ }).click();
    await expect(page.getByRole("region", { name: "Timer" })).toBeVisible();
  });

  test("F09-H4 weather shows now and the next hours", async ({ page }) => {
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "Weather", exact: true }).click();
    const panel = page.getByRole("region", { name: "Weather" });
    await expect(panel.getByText("18°").first()).toBeVisible();
    await expect(panel.getByText("Partly cloudy")).toBeVisible();
  });

  test("F09-E1 opening a panel twice keeps one copy", async ({ page }) => {
    const music = page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "Music", exact: true });
    await music.click();
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "Everything" }).click();
    await page.getByRole("region", { name: "Everything" }).getByRole("button", { name: /^Music$/ }).click();
    await expect(page.getByRole("region", { name: "Music" })).toHaveCount(1);
  });

  test("F09-E2 a panel can be dragged by its title bar and stays on screen", async ({ page }) => {
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "Notes", exact: true }).click();
    const panel = page.getByRole("region", { name: "Notes" });
    const bar = panel.locator(".hp-bar b");
    const before = (await panel.boundingBox())!;
    const b = (await bar.boundingBox())!;
    await page.mouse.move(b.x + 10, b.y + 5);
    await page.mouse.down();
    await page.mouse.move(b.x - 2000, b.y + 120, { steps: 5 });
    await page.mouse.up();
    const after = (await panel.boundingBox())!;
    expect(after.y).toBeGreaterThan(before.y + 50);
    const stage = (await page.locator("#h-stage").boundingBox())!;
    expect(after.x).toBeGreaterThanOrEqual(stage.x);
  });

  test("F09-E3 notes survive closing the panel", async ({ page }) => {
    const dock = page.getByRole("navigation", { name: "Holo Desk apps" });
    await dock.getByRole("button", { name: "Notes", exact: true }).click();
    await page.getByRole("textbox", { name: "Notes" }).fill("buy milk ☕");
    await dock.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(page.getByRole("region", { name: "Notes" })).toHaveCount(0);
    await dock.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue("buy milk ☕");
  });

  test("F09-E4 panels stay inside the desk on a small window", async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 640 });
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "Everything" }).click();
    const box = (await page.getByRole("region", { name: "Everything" }).boundingBox())!;
    const stage = (await page.locator("#h-stage").boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
  });

  test("F09-E5 accessibility scan of the dock and a panel", async ({ page, axe }) => {
    await page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "Music", exact: true }).click();
    expect(await axe(".dock")).toEqual([]);
    expect(await axe(".hp")).toEqual([]);
  });
});

test.describe("F10 hand control of windows", () => {
  test("F10-H1 pointing alone never presses; a pinch does", async ({ page }) => {
    await open(page);
    await openJarvis(page);
    await page.getByRole("tab", { name: "HOLO DESK" }).click();
    const btn = page.getByRole("navigation", { name: "Holo Desk apps" }).getByRole("button", { name: "Timer", exact: true });
    await expect(btn).toBeVisible();
    // aim a little off the button: the cursor should snap to it
    const run = (pinch: boolean, frames: number) => page.evaluate(([pinch, frames]) => {
      const w = window as unknown as { __holoHands: { handStep: (h: unknown[], t: number) => void; stage: HTMLElement } };
      const b = [...document.querySelectorAll<HTMLElement>(".dock .dk")].find((x) => x.getAttribute("aria-label") === "Timer")!;
      const s = w.__holoHands.stage.getBoundingClientRect(), q = b.getBoundingClientRect();
      const tip: [number, number] = [q.left - s.left + q.width / 2 + 14, q.top - s.top - 10];
      for (let i = 0; i < (frames as number); i++) w.__holoHands.handStep([{ key: window, tip, pinch, pinchAt: tip, open: false, palm: [tip[0], tip[1] + 80] }], performance.now() + i * 50);
    }, [pinch, frames] as const);
    await run(false, 60); // three seconds of pointing
    await expect(page.getByRole("region", { name: "Timer" })).toHaveCount(0);
    await expect(btn).toHaveClass(/hand-hover/);
    await run(true, 1);
    await expect(page.getByRole("region", { name: "Timer" })).toBeVisible();
  });
});
