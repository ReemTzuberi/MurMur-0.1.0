import { defineConfig } from "@playwright/test";

// Runs against the browser build of Murmur (vite preview). Outside the Tauri shell every
// native call goes to the mocks in src/api.ts, so these tests cover the UI and its logic.
// Native parts (hotkeys, wake word, real wallpaper, the notch, the installer) are in the
// manual checklist in replica/test-plan.md.
export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts/,
  timeout: 60_000,
  workers: 1, // the frame-rate test needs the machine to itself
  reporter: [["list"], ["json", { outputFile: "results.json" }]],
  use: {
    baseURL: "http://localhost:4174",
    viewport: { width: 1320, height: 820 },
    permissions: ["camera"],
    launchOptions: {
      executablePath: process.env.CHROME_PATH || undefined,
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--use-gl=angle", "--use-angle=swiftshader"],
    },
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npx vite preview --port 4174 --strictPort",
    cwd: "..",
    url: "http://localhost:4174/index.html",
    reuseExistingServer: true,
  },
});
