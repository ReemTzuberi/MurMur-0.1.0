// Hand and face tracking runs here, off the main thread, so the window keeps drawing smoothly
// even when the models are slow (for example when Windows has no GPU driver and everything
// runs on the processor).
import { Human } from "@vladmandic/human";
import type { Config } from "@vladmandic/human";

type Kind = "hand" | "face";
export type ToWorker =
  | { type: "init"; soft: boolean }
  | { type: "load"; kind: Kind }
  | { type: "faces"; list: number[][] }
  | { type: "detect"; kind: Kind; bitmap: ImageBitmap; id: number };
export interface VHand { score: number; keypoints: [number, number, number][] }
export interface VFace {
  score: number; box: [number, number, number, number]; mesh: [number, number][]; real: number; live: number;
  emotion: string; embedding: number[] | null; match: { index: number; similarity: number };
}
export type FromWorker =
  | { type: "ready"; backend: string; tried: string[] }
  | { type: "loaded"; kind: Kind; ms: number }
  | { type: "result"; id: number; kind: Kind; ms: number; hands: VHand[]; faces: VFace[] }
  | { type: "error"; message: string; id?: number };

const BASE = {
  modelBasePath: "/models/",
  wasmPath: "/wasm/",
  wasmPlatformFetch: false,
  debug: false,
  cacheSensitivity: 0.7,
  filter: { enabled: false },
  gesture: { enabled: false },
  body: { enabled: false },
  object: { enabled: false },
  segmentation: { enabled: false },
  face: {
    enabled: false,
    detector: { rotation: false, maxDetected: 2, minConfidence: 0.45, skipFrames: 8, skipTime: 400 },
    mesh: { enabled: true },
    iris: { enabled: false },
    attention: { enabled: false },
    description: { enabled: true, skipFrames: 6, skipTime: 500 },
    emotion: { enabled: true, skipFrames: 20, skipTime: 1500 },
    antispoof: { enabled: true, skipFrames: 6, skipTime: 400 },
    liveness: { enabled: true, skipFrames: 6, skipTime: 400 },
  },
  hand: { enabled: false, maxDetected: 2, minConfidence: 0.4, iouThreshold: 0.2, skipFrames: 5, skipTime: 250, landmarks: true, rotation: true },
};
const CFG: Record<Kind, Partial<Config>> = {
  // hands move all the time: never reuse a cached result for them (that felt like lag)
  // a tiny face finder runs alongside (box only) so a face is never mistaken for a hand
  // Hands: the palm finder runs only every few frames; in between, the finger model follows the
  // hand from its last position (like MediaPipe's tracking), which is several times cheaper.
  hand: {
    cacheSensitivity: 0.6, hand: { enabled: true, skipFrames: 8, skipTime: 400 }, face: { enabled: false },
  } as unknown as Partial<Config>,
  face: { face: { enabled: true }, hand: { enabled: false } } as unknown as Partial<Config>,
};
// The "is that a face, not a hand?" check uses a face box from a quick look every ~0.7 s,
// instead of running the face finder on every hand frame.
const FACE_BOX: Partial<Config> = {
  cacheSensitivity: 0, hand: { enabled: false },
  face: { enabled: true, detector: { rotation: false, maxDetected: 2, minConfidence: 0.5 }, mesh: { enabled: false }, iris: { enabled: false }, attention: { enabled: false }, description: { enabled: false }, emotion: { enabled: false }, antispoof: { enabled: false }, liveness: { enabled: false } },
} as unknown as Partial<Config>;
let faceBoxes: [number, number, number, number][] = [];
let faceBoxesAt = 0;

import { isHand } from "./handshape";

let human: Human | null = null;
let ready: Promise<Human> | null = null;
const loaded: Record<Kind, Promise<void> | null> = { hand: null, face: null };
let known: number[][] = [];
let soft = false;
const post = (m: FromWorker, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

/** Graphics card if it's really there, then WebAssembly (fast on the processor), then plain JavaScript. */
function init(): Promise<Human> {
  if (!ready) ready = (async () => {
    const tried: string[] = [];
    // Without a real GPU, WebGL in here would queue behind the window's own drawing and stall it.
    for (const backend of soft ? ["wasm", "cpu"] : ["webgl", "wasm", "cpu"]) {
      try {
        const hm = human ?? new Human({ ...BASE, backend } as unknown as Partial<Config>);
        hm.config.backend = backend as Config["backend"];
        await hm.init();
        if (backend !== "cpu" && hm.tf.getBackend() !== backend) { const ok = await hm.tf.setBackend(backend).catch(() => false); if (!ok) throw new Error("not available"); }
        await hm.tf.ready();
        human = hm;
        if (hm.tf.getBackend() === backend) { tried.push(`${backend}: ok`); post({ type: "ready", backend, tried }); return hm; }
        tried.push(`${backend}: fell back to ${hm.tf.getBackend()}`);
      } catch (e) {
        tried.push(`${backend}: ${String((e as Error)?.message ?? e).slice(0, 80)}`);
      }
    }
    if (!human) throw new Error(`no vision backend (${tried.join("; ")})`);
    post({ type: "ready", backend: human.tf.getBackend(), tried });
    return human;
  })();
  return ready;
}

async function load(kind: Kind) {
  if (!loaded[kind]) loaded[kind] = (async () => {
    const hm = await init();
    const t = performance.now();
    await hm.load(CFG[kind]);
    await hm.warmup(CFG[kind]).catch(() => undefined);
    post({ type: "loaded", kind, ms: Math.round(performance.now() - t) });
  })();
  return loaded[kind];
}

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  try {
    if (m.type === "init") { soft = m.soft; await init(); }
    else if (m.type === "load") await load(m.kind);
    else if (m.type === "faces") known = m.list;
    else if (m.type === "detect") {
      await load(m.kind);
      const t = performance.now();
      if (m.kind === "hand" && t - faceBoxesAt > 700) {
        faceBoxesAt = t;
        try { faceBoxes = ((await human!.detect(m.bitmap, FACE_BOX)).face ?? []).map((f) => f.box as [number, number, number, number]); } catch { /* keep the old boxes */ }
      }
      const r = await human!.detect(m.bitmap, CFG[m.kind]);
      m.bitmap.close();
      if (m.kind === "face") faceBoxes = (r.face ?? []).map((f) => f.box as [number, number, number, number]);
      const hands: VHand[] = (r.hand ?? [])
        .map((hd) => ({ score: hd.score, keypoints: hd.keypoints.map((k) => [k[0], k[1], k[2] ?? 0] as [number, number, number]) }))
        .filter((hd) => isHand(hd, faceBoxes));
      const faces: VFace[] = m.kind === "hand" ? [] : (r.face ?? []).map((f) => {
        const emb = f.embedding && f.embedding.length ? Array.from(f.embedding) : null;
        const match = emb && known.length ? human!.match.find(emb, known) : { index: -1, similarity: 0 };
        return {
          score: f.score, box: f.box as [number, number, number, number],
          mesh: (f.mesh ?? []).filter((_, i) => i % 4 === 0).map((p) => [p[0], p[1]] as [number, number]),
          real: f.real ?? 0.5, live: f.live ?? 0.5, emotion: f.emotion?.[0]?.emotion ?? "",
          embedding: emb, match: { index: match.index, similarity: match.similarity },
        };
      });
      post({ type: "result", id: m.id, kind: m.kind, ms: Math.round(performance.now() - t), hands, faces });
    }
  } catch (err) {
    if (m.type === "detect") { try { m.bitmap.close(); } catch { /* already closed */ } }
    post({ type: "error", message: String((err as Error)?.message ?? err), id: m.type === "detect" ? m.id : undefined });
  }
};
