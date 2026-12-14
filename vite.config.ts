import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // the Rust build writes (and Windows locks) thousands of files here
    watch: { ignored: ["**/src-tauri/**"] },
  },
  worker: { format: "es" },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input: { main: resolve(__dirname, "index.html"), pill: resolve(__dirname, "pill.html"), hud: resolve(__dirname, "hud.html"), vr: resolve(__dirname, "vr.html") },
    },
  },
});
