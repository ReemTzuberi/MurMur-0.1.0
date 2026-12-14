// Live object detection for the Vision tab (CenterNet, 80 everyday object types), off the
// main thread. Loaded only when you switch live detection on.
import { Human } from "@vladmandic/human";
import type { Config } from "@vladmandic/human";

export interface VObject { label: string; score: number; box: [number, number, number, number] }
type In = { type: "init"; soft: boolean } | { type: "detect"; bitmap: ImageBitmap; id: number };

let human: Human | null = null;
let ready: Promise<Human> | null = null;
const post = (m: unknown) => (self as unknown as Worker).postMessage(m);

function init(soft: boolean) {
  ready ??= (async () => {
    for (const backend of soft ? ["wasm", "cpu"] : ["webgl", "wasm", "cpu"]) {
      try {
        const hm = new Human({
          backend, modelBasePath: "/models/", wasmPath: "/wasm/", wasmPlatformFetch: false, debug: false, cacheSensitivity: 0,
          face: { enabled: false }, hand: { enabled: false }, body: { enabled: false }, gesture: { enabled: false }, segmentation: { enabled: false }, filter: { enabled: false },
          object: { enabled: true, modelPath: "centernet.json", minConfidence: 0.35, iouThreshold: 0.4, maxDetected: 12, skipFrames: 0 },
        } as unknown as Partial<Config>);
        await hm.load();
        await hm.tf.ready();
        human = hm;
        post({ type: "ready", backend: hm.tf.getBackend() });
        return hm;
      } catch (e) { post({ type: "log", message: `${backend}: ${String(e).slice(0, 80)}` }); }
    }
    throw new Error("no backend for object detection");
  })();
  return ready;
}

self.onmessage = async (e: MessageEvent<In>) => {
  const m = e.data;
  try {
    if (m.type === "init") await init(m.soft);
    else if (m.type === "detect") {
      const hm = human ?? (await ready!);
      const t = performance.now();
      const r = await hm.detect(m.bitmap);
      m.bitmap.close();
      const objects: VObject[] = (r.object ?? []).map((o) => ({ label: o.label, score: o.score, box: o.box as [number, number, number, number] }));
      post({ type: "result", id: m.id, ms: Math.round(performance.now() - t), objects });
    }
  } catch (err) {
    if (m.type === "detect") { try { m.bitmap.close(); } catch { /* closed */ } }
    post({ type: "error", message: String((err as Error)?.message ?? err) });
  }
};
