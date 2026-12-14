// Copies the face and hand models Murmur's Holo window uses into public/models,
// so they ship inside the app and work offline.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const src = join("node_modules", "@vladmandic", "human", "models");
const dst = join("public", "models");
const names = ["blazeface", "facemesh", "faceres", "emotion", "antispoof", "liveness", "handtrack", "handlandmark-lite"];
mkdirSync(dst, { recursive: true });
let n = 0;
for (const m of names) for (const ext of [".json", ".bin"]) {
  const f = join(src, m + ext);
  if (existsSync(f)) { copyFileSync(f, join(dst, m + ext)); n++; }
}
console.log(`copied ${n} model files to ${dst}`);
