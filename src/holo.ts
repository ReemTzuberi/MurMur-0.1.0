import "./holo.css";
import * as THREE from "three";
import type { FromWorker, ToWorker, VFace, VHand } from "./vision.worker";
import { call, inTauri, on, type Settings } from "./api";
import { notchAccent } from "./notch";
import { LAND_B64, LAND_H, LAND_W } from "./landmask";
import { buildHead, type Head } from "./jarvisface";
import { initPanels, handStep, drawCursors, drawBench, openPanel, playOnDesk, closeAllPanels, explodeParts, clearBench, hasBench } from "./holopanels";
import { createWorld } from "./world";
import { createCommand } from "./command";
import { createMinds } from "./minds";
import { createWorkshop, cleanModel, partGeometry } from "./workshop";
import { createSight } from "./sight";
import { finishFor, finishMaterial, label, type Finish } from "./holotex";
import "./xviews.css";

// Jarvis, Holo Desk, Face ID and Network Radar live inside the main window as one view.
// main.ts puts `holoRoot` in the page and calls showHolo()/hideHolo() when you switch to it.
export type Mode = "jarvis" | "command" | "minds" | "workshop" | "vision" | "world" | "desk" | "face" | "radar";
const XMODES = ["command", "minds", "workshop", "vision"];
export const holoRoot = document.createElement("div");
holoRoot.className = "holo-host";
holoRoot.innerHTML = `
<div class="holo" id="h-holo" data-mode="jarvis">
  <header class="hbar">
    <div class="hlogo"><i></i><span id="h-name">JARVIS</span> <span>// HOLO</span></div>
    <nav class="htabs" role="tablist" aria-label="Jarvis modes">
      <button role="tab" data-tab="jarvis">JARVIS</button>
      <button role="tab" data-tab="command">COMMAND</button>
      <button role="tab" data-tab="minds">MINDS</button>
      <button role="tab" data-tab="workshop">WORKSHOP</button>
      <button role="tab" data-tab="vision">VISION</button>
      <button role="tab" data-tab="world">WORLD</button>
      <button role="tab" data-tab="desk">HOLO DESK</button>
      <button role="tab" data-tab="face">FACE ID</button>
      <button role="tab" data-tab="radar">NETWORK RADAR</button>
    </nav>
    <div class="hright">
      <span id="h-ctx" class="hctx" role="status" aria-label="What you're doing"></span>
      <span id="h-clock" class="hclock"></span>
      <button class="hbtn" id="h-fs" aria-label="Full screen" title="Full screen (F11)">⤢</button>
      <button class="hbtn close" id="h-close" aria-label="Exit full screen" title="Exit full screen (Esc)">✕</button>
    </div>
  </header>
  <main class="stage" id="h-stage">
    <video id="h-cam" playsinline muted></video>
    <canvas id="h-three" class="layer"></canvas>
    <canvas id="h-overlay" class="layer"></canvas>
    <canvas id="h-hands" class="layer"></canvas>
    <canvas id="h-radar" class="layer radar-canvas"></canvas>
    <div class="grid-fx" aria-hidden="true"></div>
    <div class="corners" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
    <aside class="panel left" id="h-left"></aside>
    <aside class="panel right" id="h-right"></aside>
    <div class="banner" id="h-banner" aria-live="polite"></div>
    <div class="jstate" id="h-jstate"></div>
    <div class="guide" id="h-guide"></div>
    <div class="toasts" id="h-toasts" aria-live="polite"></div>
  </main>
</div>`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => holoRoot.querySelector(`#h-${id}`) as T;
const holo = $("holo"), stage = $("stage"), video = $<HTMLVideoElement>("cam");
const threeCanvas = $<HTMLCanvasElement>("three"), overlay = $<HTMLCanvasElement>("overlay"), radarCanvas = $<HTMLCanvasElement>("radar");
const left = $("left"), right = $("right"), banner = $("banner"), guide = $("guide"), jstate = $("jstate");
let active = false;
const octx = overlay.getContext("2d")!;
const handsCanvas = $<HTMLCanvasElement>("hands");
const hctx = handsCanvas.getContext("2d")!; // hands and fingertip cursors, drawn above the windows
const rctx = radarCanvas.getContext("2d")!;

let mode: Mode = "jarvis";
let settings: Settings | null = null;
let accent = notchAccent(undefined);
let W = 0, H = 0, ui = 1;
// Which graphics device WebView2 got. "Microsoft Basic Render Driver" means Windows has no GPU
// driver running and every pixel is drawn by the processor, so draw much less in that case.
const gpuName = (() => {
  try {
    const c = document.createElement("canvas");
    const gl = (c.getContext("webgl2") || c.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) return "none";
    const d = gl.getExtension("WEBGL_debug_renderer_info");
    const name = d ? String(gl.getParameter(d.UNMASKED_RENDERER_WEBGL)) : "unknown";
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return name;
  } catch { return "none"; }
})();
export const softGpu = /basic render|swiftshader|llvmpipe|software|warp|none/i.test(gpuName);
// Canvases never need more than ~1.5x pixels; full 2x at full screen is what made it crawl.
const dpr = softGpu ? 1 : Math.min(devicePixelRatio || 1, 1.5);
let lastFrame = 0;
const hdpr = Math.min(Math.max(devicePixelRatio || 1, 1), 2); // the hand is drawn at full sharpness
const MONO = "Cascadia Mono, Consolas, monospace";

function h(tag: string, props: Record<string, any> = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c) el.append(c);
  return el;
}
function setBanner(text: string, tone: "" | "ok" | "bad" | "warn" = "") {
  if (banner.textContent === text && banner.className === "banner " + tone) return;
  banner.textContent = text; banner.className = "banner " + tone;
}
const rgba = (a: string, o: number) => `rgba(${a},${o})`;
const log = (msg: string) => void call("log_js", { msg: `holo: ${msg}` }).catch(() => {});

async function loadSettings() {
  try { settings = await call<Settings>("get_settings"); } catch { settings = null; }
  accent = notchAccent(settings?.theme);
  holoRoot.style.setProperty("--a", accent.replace(/,/g, ", "));
}

// ───────────────────────── sizing, clock, window ─────────────────────────
function resize() {
  const r = stage.getBoundingClientRect();
  if (r.width < 10 || r.height < 10) return; // hidden
  W = r.width; H = r.height;
  // Scale the whole interface with the window, so full screen on a big monitor isn't tiny.
  ui = Math.min(1.8, Math.max(0.85, Math.min(window.innerWidth / 1440, window.innerHeight / 860)));
  holoRoot.style.setProperty("--ui", String(ui));
  for (const c of [overlay, radarCanvas]) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  handsCanvas.width = Math.round(W * hdpr); handsCanvas.height = Math.round(H * hdpr);
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  hctx.setTransform(hdpr, 0, 0, hdpr, 0, 0);
  rctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  renderer?.setSize(W, H, false);
  if (cam3) { cam3.left = -W / 2; cam3.right = W / 2; cam3.top = H / 2; cam3.bottom = -H / 2; cam3.updateProjectionMatrix(); }
}
new ResizeObserver(resize).observe(stage);
window.addEventListener("resize", resize);

setInterval(() => { if (active) $("clock").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }); }, 500);

let fullscreen = false;
/** Full screen fills the monitor with the main window and hides the app's sidebar and title bar. */
export async function toggleFullscreen(want?: boolean) {
  if (want !== undefined && want === fullscreen) return;
  if (inTauri) fullscreen = await call<boolean>("holo_fullscreen");
  else {
    fullscreen = !fullscreen;
    if (fullscreen) await document.documentElement.requestFullscreen?.().catch(() => undefined);
    else if (document.fullscreenElement) await document.exitFullscreen();
  }
  document.body.classList.toggle("holo-fs", fullscreen);
  holo.classList.toggle("fs", fullscreen);
  $("fs").textContent = fullscreen ? "⤡" : "⤢";
  setTimeout(resize, 60);
  setTimeout(resize, 300);
}
$("fs").onclick = () => void toggleFullscreen();
$("close").onclick = () => void toggleFullscreen(false);
window.addEventListener("keydown", (e) => {
  if (!active) return;
  const typing = (e.target as HTMLElement)?.tagName === "INPUT";
  if (e.key === "F11") { e.preventDefault(); void toggleFullscreen(); }
  if (e.key === "Escape" && fullscreen && !typing) void toggleFullscreen(false);
});
document.addEventListener("visibilitychange", () => { if (document.hidden) stopCamera(); else if (active && (mode === "desk" || mode === "face")) void startCamera(); });

// ───────────────────────── camera + vision ─────────────────────────
let stream: MediaStream | null = null;
let starting: Promise<boolean> | null = null;
/** One camera start at a time: two at once made the second interrupt the first (AbortError). */
function startCamera(): Promise<boolean> {
  if (stream) return Promise.resolve(true);
  if (!starting) starting = (async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: "user" }, audio: false });
      if (!active || mode === "jarvis" || mode === "radar") { s.getTracks().forEach((t) => t.stop()); return false; }
      stream = s;
      video.srcObject = s;
      await video.play().catch((e) => { if ((e as Error)?.name !== "AbortError") throw e; });
      video.classList.add("on");
      return true;
    } catch (e) {
      setBanner("CAMERA UNAVAILABLE", "bad");
      log(`camera: ${String(e)}`);
      return false;
    } finally {
      starting = null;
    }
  })();
  return starting;
}
function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.classList.remove("on");
  video.srcObject = null;
}

// Vision runs in a worker on a small copy of the camera frame, so drawing never waits for it.
const det = { width: 480, height: 270 };
const worker = new Worker(new URL("./vision.worker.ts", import.meta.url), { type: "module" });
const loaded = { hand: false, face: false };
const loading: Partial<Record<"hand" | "face", Promise<void>>> = {};
let visionBackend = "";
let pending: ((r: FromWorker) => void) | null = null;
let reqId = 0;
interface VResult { hands: VHand[]; faces: VFace[] }
worker.onmessage = (e: MessageEvent<FromWorker>) => {
  const m = e.data;
  if (m.type === "ready") { visionBackend = m.backend; log(`vision backend: ${m.backend} (${m.tried.join("; ")})`); }
  else if (m.type === "loaded") { loaded[m.kind] = true; log(`${m.kind} models ready in ${m.ms} ms (${visionBackend})`); }
  else if ((m.type === "result" || m.type === "error") && pending) { const p = pending; pending = null; p(m); }
  if (m.type === "error" && m.id === undefined) log(`vision: ${m.message}`);
};
worker.onerror = (e) => log(`vision worker: ${e.message}`);
const send = (m: ToWorker, transfer: Transferable[] = []) => worker.postMessage(m, transfer);
send({ type: "init", soft: softGpu });

/** Loads only the models a mode needs, once, in the worker. */
function ensureModels(kind: "hand" | "face"): Promise<void> {
  if (loaded[kind]) return Promise.resolve();
  if (!loading[kind]) loading[kind] = new Promise<void>((resolve) => {
    send({ type: "load", kind });
    const t = setInterval(() => { if (loaded[kind]) { clearInterval(t); resolve(); } }, 100);
  });
  return loading[kind]!;
}
function syncFaces() { send({ type: "faces", list: (settings?.faces ?? []).map((f) => f.embedding) }); }

let latest: VResult | null = null;
let latestAt = 0;
let testFeed = false; // browser tests feed hands in directly
let detecting = false;
let detFps = 0;
async function detectLoop() {
  if (detecting) return;
  detecting = true;
  while (detecting) {
    const want = mode === "desk" ? "hand" : mode === "face" ? "face" : null;
    if (active && want && stream && video.readyState >= 2 && loaded[want]) {
      const vw = video.videoWidth || 960, vh = video.videoHeight || 540;
      const tw = want === "hand" ? 384 : 576;
      const th = Math.round((tw * vh) / vw);
      const t0 = performance.now();
      try {
        const bitmap = await createImageBitmap(video, { resizeWidth: tw, resizeHeight: th, resizeQuality: "low" });
        const id = ++reqId;
        const r = await new Promise<FromWorker>((resolve) => { pending = resolve; send({ type: "detect", kind: want, bitmap, id }, [bitmap]); });
        if (!testFeed && r.type === "result" && r.kind === want && mode === (want === "hand" ? "desk" : "face")) {
          det.width = tw; det.height = th;
          latest = { hands: r.hands, faces: r.faces };
          latestAt = performance.now();
        }
      } catch { if (!testFeed) latest = null; }
      detFps = detFps * 0.85 + (1000 / Math.max(1, performance.now() - t0)) * 0.15;
    } else {
      if (!testFeed) latest = null;
      await new Promise((r) => setTimeout(r, 150));
    }
    await new Promise((r) => setTimeout(r, 0));
  }
}

/** Detection-canvas pixels → stage pixels (the same factor toStage uses), for depth. */
function stageScale() { const vw = det.width || 480, vh = det.height || 270; return Math.max(W / vw, H / vh); }

/** Detection-canvas pixel → stage pixel, accounting for object-fit: cover and the mirror image. */
function toStage(x: number, y: number): [number, number] {
  const vw = det.width || 480, vh = det.height || 270;
  const s = Math.max(W / vw, H / vh);
  const ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
  return [W - (x * s + ox), y * s + oy];
}

// One Euro filter: smooth when still, responsive when moving fast. Removes hand jitter.
class OneEuro {
  private x: number | null = null; private dx = 0; private t = 0;
  constructor(private minCut = 1.1, private beta = 0.06, private dCut = 1) {}
  private a(cut: number, dt: number) { const r = 2 * Math.PI * cut * dt; return r / (r + 1); }
  f(v: number, t: number) {
    if (this.x === null) { this.x = v; this.t = t; return v; }
    const dt = Math.max(1e-3, (t - this.t) / 1000); this.t = t;
    const d = (v - this.x) / dt;
    this.dx += this.a(this.dCut, dt) * (d - this.dx);
    const cut = this.minCut + this.beta * Math.abs(this.dx);
    this.x += this.a(cut, dt) * (v - this.x);
    return this.x;
  }
}

// ───────────────────────── system stats (shared panels) ─────────────────────────
interface Stats { cpu: number; cores: number; mem_used_gb: number; mem_total_gb: number; disk_used_gb: number; disk_total_gb: number; net_down_kbps: number; net_up_kbps: number; uptime_s: number; host: string; os: string }
let stats: Stats | null = null;
const cpuHist: number[] = [], downHist: number[] = [];
async function pollStats() {
  try {
    stats = await call<Stats>("sys_stats");
    if (stats) {
      cpuHist.push(stats.cpu); if (cpuHist.length > 60) cpuHist.shift();
      downHist.push(stats.net_down_kbps); if (downHist.length > 60) downHist.shift();
    }
  } catch { /* not available */ }
  paintVitals();
}
setInterval(() => { if (!document.hidden && active) void pollStats(); }, 1500);

function spark(values: number[], max?: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.className = "spark"; c.width = 258 * dpr; c.height = 40 * dpr;
  const g = c.getContext("2d")!; g.scale(dpr, dpr);
  const m = max ?? Math.max(1, ...values);
  const color = getComputedStyle(holo).getPropertyValue("--a").trim() || accent;
  g.beginPath();
  values.forEach((v, i) => { const x = (i / 59) * 258, y = 38 - (v / m) * 34; i ? g.lineTo(x, y) : g.moveTo(x, y); });
  g.strokeStyle = `rgba(${color},.95)`; g.lineWidth = 1.5; g.stroke();
  g.lineTo(((values.length - 1) / 59) * 258, 40); g.lineTo(0, 40); g.closePath();
  g.fillStyle = `rgba(${color},.08)`; g.fill();
  return c;
}
const fmtUp = (s: number) => { const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), mm = Math.floor((s % 3600) / 60); return d ? `${d}d ${hh}h` : `${hh}h ${mm}m`; };
const fmtRate = (k: number) => k > 1000 ? `${(k / 1000).toFixed(1)} Mb/s` : `${k.toFixed(0)} kb/s`;

const vitalsBox = h("div", { style: "display:contents" });
function paintVitals() {
  if (!vitalsBox.isConnected) return;
  if (!stats) { vitalsBox.replaceChildren(h("div", { class: "card" }, h("h3", {}, "SYSTEM"), h("p", { class: "note" }, "Waiting for data…"))); return; }
  const mem = (stats.mem_used_gb / Math.max(stats.mem_total_gb, 0.1)) * 100;
  const disk = (stats.disk_used_gb / Math.max(stats.disk_total_gb, 0.1)) * 100;
  vitalsBox.replaceChildren(
    h("div", { class: "card still" }, h("h3", {}, h("span", {}, "PROCESSOR"), h("span", {}, `${stats.cores} CORES`)),
      h("div", { class: "big" }, stats.cpu.toFixed(0), h("small", {}, "%")), spark(cpuHist, 100)),
    h("div", { class: "card still" }, h("h3", {}, "MEMORY · STORAGE"),
      h("div", { class: "kv" }, h("span", {}, "RAM"), h("span", {}, `${stats.mem_used_gb.toFixed(1)} / ${stats.mem_total_gb.toFixed(0)} GB`)),
      h("div", { class: "meter" }, h("i", { style: `width:${mem}%` })),
      h("div", { class: "kv", style: "margin-top:10px" }, h("span", {}, "DISK"), h("span", {}, `${(stats.disk_total_gb - stats.disk_used_gb).toFixed(0)} GB free`)),
      h("div", { class: "meter" }, h("i", { style: `width:${disk}%` }))),
    h("div", { class: "card still" }, h("h3", {}, "NETWORK"),
      h("div", { class: "kv" }, h("span", {}, "DOWN"), h("span", {}, fmtRate(stats.net_down_kbps)), h("span", {}, "UP"), h("span", {}, fmtRate(stats.net_up_kbps)), h("span", {}, "UPTIME"), h("span", {}, fmtUp(stats.uptime_s)), h("span", {}, "HOST"), h("span", {}, stats.host || "—")),
      spark(downHist)));
}

// ───────────────────────── HOLO DESK ─────────────────────────
let renderer: THREE.WebGLRenderer | null = null;
let head: Head | null = null;
let scene: THREE.Scene, cam3: THREE.OrthographicCamera;
/** Each hologram: `group` is placed and scaled; `spin` inside it rotates. */
const holograms: { name: string; group: THREE.Group; spin: THREE.Group; tick?: (t: number) => void }[] = [];
let current = 0;
const obj = { x: 0, y: 0, tx: 0, ty: 0, scale: 1, tscale: 1, spin: 0.004, rz: 0, trz: 0, pop: 1 };

const color = () => new THREE.Color(`rgb(${accent})`);
function lineMat(o = 0.75) { return new THREE.LineBasicMaterial({ color: color(), transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false }); }
function pointMat(size = 2.4, o = 0.9) { return new THREE.PointsMaterial({ color: color(), size, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: false }); }
function wire(geo: THREE.BufferGeometry, o?: number) { return new THREE.LineSegments(new THREE.WireframeGeometry(geo), lineMat(o)); }
function circle(r: number, o: number, seg = 128, a0 = 0, a1 = Math.PI * 2) {
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints(new THREE.EllipseCurve(0, 0, r, r, a0, a1).getPoints(seg).map((p) => new THREE.Vector3(p.x, p.y, 0))), lineMat(o));
}
const ll = (lat: number, lon: number, r = 1) => {
  const phi = ((90 - lat) * Math.PI) / 180, th = ((lon + 180) * Math.PI) / 180;
  return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th));
};

// Rough home location from the time zone, for the pin on the globe. Nothing is looked up online.
const TZ: Record<string, [number, number]> = {
  "Asia/Jerusalem": [31.78, 35.22], "Asia/Tel_Aviv": [32.08, 34.78], "Europe/London": [51.5, -0.12], "Europe/Paris": [48.85, 2.35], "Europe/Berlin": [52.52, 13.4],
  "America/New_York": [40.71, -74.0], "America/Chicago": [41.88, -87.63], "America/Los_Angeles": [34.05, -118.24], "America/Sao_Paulo": [-23.55, -46.63],
  "Asia/Tokyo": [35.68, 139.69], "Asia/Shanghai": [31.23, 121.47], "Asia/Kolkata": [28.61, 77.2], "Australia/Sydney": [-33.87, 151.21], "Asia/Dubai": [25.2, 55.27],
};
const CITIES: [number, number][] = [[40.71, -74.0], [51.5, -0.12], [35.68, 139.69], [-33.87, 151.21], [1.35, 103.82], [-23.55, -46.63], [37.77, -122.42]];

function testFeedEarthOff() { try { return localStorage.getItem("murmur-earth-offline") === "1"; } catch { return false; } }
function buildEarth() {
  const group = new THREE.Group(), spin = new THREE.Group();
  group.add(spin);
  spin.rotation.z = (23.4 * Math.PI) / 180;
  const earth = new THREE.Group(); spin.add(earth);
  const bits = Uint8Array.from(atob(LAND_B64), (c) => c.charCodeAt(0));
  const isLand = (lat: number, lon: number) => {
    const r = Math.min(LAND_H - 1, Math.max(0, Math.floor(90 - lat))), c = Math.min(LAND_W - 1, Math.max(0, Math.floor(lon + 180)));
    const i = r * LAND_W + c; return (bits[i >> 3] >> (i & 7)) & 1;
  };
  const land: number[] = [], sea: number[] = [];
  for (let lat = -88; lat <= 88; lat += 1.35) {
    const step = 1.35 / Math.max(0.12, Math.cos((lat * Math.PI) / 180));
    for (let lon = -180; lon < 180; lon += step) {
      const v = ll(lat, lon);
      if (isLand(lat, lon)) land.push(v.x, v.y, v.z);
      else if (Math.round((lat + 90) / 1.35) % 4 === 0 && Math.round(lon / step) % 4 === 0) sea.push(v.x, v.y, v.z);
    }
  }
  const lg = new THREE.BufferGeometry(); lg.setAttribute("position", new THREE.Float32BufferAttribute(land, 3));
  const landPts = new THREE.Points(lg, pointMat(2.2, 0.95)); earth.add(landPts);
  const sg = new THREE.BufferGeometry(); sg.setAttribute("position", new THREE.Float32BufferAttribute(sea, 3));
  const seaPts = new THREE.Points(sg, pointMat(1.2, 0.25)); earth.add(seaPts);
  // the real planet: NASA's Blue Marble satellite picture, lit by the sun, with a hologram rim.
  // Until it arrives (or with no internet) the dotted hologram Earth shows instead.
  const tint = color();
  const earthMat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: null }, uTint: { value: new THREE.Vector3(tint.r, tint.g, tint.b) }, uShow: { value: 0 }, uSun: { value: new THREE.Vector3(-0.6, 0.35, 0.72).normalize() } },
    vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main(){ vUv = uv; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform sampler2D uMap; uniform vec3 uTint; uniform float uShow; uniform vec3 uSun; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main(){
  vec3 n = normalize(vN);
  vec3 col = texture2D(uMap, vUv).rgb;
  float light = 0.35 + 0.75 * max(dot(n, uSun), 0.0);
  float rim = pow(1.0 - max(dot(n, vec3(0.,0.,1.)), 0.0), 2.6);
  vec3 c = col * light * 1.15 + uTint * rim * 0.85;
  gl_FragColor = vec4(c, uShow);
}`,
    transparent: true, depthWrite: true,
  });
  const globe = new THREE.Mesh(new THREE.SphereGeometry(0.995, softGpu ? 64 : 96, softGpu ? 48 : 64), earthMat);
  globe.renderOrder = -1; globe.visible = false; earth.add(globe);
  const atm = new THREE.Mesh(new THREE.SphereGeometry(1.05, 64, 48), new THREE.ShaderMaterial({
    uniforms: { uTint: { value: new THREE.Vector3(tint.r * 0.6 + 0.25, tint.g * 0.6 + 0.35, tint.b * 0.6 + 0.4) }, uShow: { value: 0 } },
    vertexShader: `varying vec3 vN; void main(){ vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
    fragmentShader: `uniform vec3 uTint; uniform float uShow; varying vec3 vN; void main(){ float f = pow(1.0 - abs(vN.z), 3.0); gl_FragColor = vec4(uTint, f * 0.8 * uShow); }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide,
  }));
  group.add(atm);
  const GIBS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&CRS=EPSG:4326&BBOX=-90,-180,90,180&FORMAT=image/jpeg&LAYERS=BlueMarble_NextGeneration";
  let shown = 0, want = 0;
  if (!testFeedEarthOff()) {
    const ld = new THREE.TextureLoader(); ld.setCrossOrigin("anonymous");
    ld.load(`${GIBS}&WIDTH=${softGpu ? 2048 : 4096}&HEIGHT=${softGpu ? 1024 : 2048}`, (t) => {
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; earthMat.uniforms.uMap.value = t; want = 1;
    }, undefined, () => { /* offline: keep the dotted Earth */ });
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const r = Math.cos((lat * Math.PI) / 180), y = Math.sin((lat * Math.PI) / 180);
    const c = circle(r, lat === 0 ? 0.35 : 0.12, 96); c.rotation.x = Math.PI / 2; c.position.y = y; earth.add(c);
  }
  for (let lon = 0; lon < 180; lon += 30) { const m = circle(1, 0.1, 96); m.rotation.y = (lon * Math.PI) / 180; earth.add(m); }
  const home = TZ[Intl.DateTimeFormat().resolvedOptions().timeZone];
  let pulse: THREE.Mesh | null = null;
  if (home) {
    const p = ll(home[0], home[1], 1.005);
    earth.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, ll(home[0], home[1], 1.32)]), lineMat(0.95)));
    earth.add(new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([p.x, p.y, p.z], 3)), pointMat(9, 1)));
    pulse = new THREE.Mesh(new THREE.RingGeometry(0.03, 0.04, 40), new THREE.MeshBasicMaterial({ color: color(), transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    pulse.position.copy(p); pulse.lookAt(p.clone().multiplyScalar(2)); earth.add(pulse);
    for (const c of CITIES) {
      const a = ll(home[0], home[1]), b = ll(c[0], c[1]);
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 48; i++) { const t = i / 48; const v = a.clone().lerp(b, t).normalize(); pts.push(v.multiplyScalar(1 + Math.sin(Math.PI * t) * 0.22 * a.distanceTo(b))); }
      earth.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat(0.4)));
    }
  }
  group.add(circle(1.04, 0.5, 160));
  group.add(circle(1.12, 0.18, 160));
  const tickRing = circle(1.22, 0.45, 60, 0, Math.PI * 1.4); group.add(tickRing);
  const tickRing2 = circle(1.28, 0.25, 40, Math.PI, Math.PI * 1.6); group.add(tickRing2);
  return {
    name: "EARTH · SATELLITE VIEW", group, spin,
    tick: (t: number) => {
      earth.rotation.y += 0.0018;
      if (shown !== want) {
        shown += Math.sign(want - shown) * Math.min(Math.abs(want - shown), 0.03);
        earthMat.uniforms.uShow.value = shown; globe.visible = shown > 0.01; (atm.material as THREE.ShaderMaterial).uniforms.uShow.value = shown;
        (landPts.material as THREE.PointsMaterial).opacity = 0.95 - shown * 0.75;
        (seaPts.material as THREE.PointsMaterial).opacity = 0.25 * (1 - shown);
      }
      tickRing.rotation.z = t / 4000; tickRing2.rotation.z = -t / 6000;
      if (pulse) { const k = (t / 1400) % 1; pulse.scale.setScalar(1 + k * 3.5); (pulse.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - k); }
    },
  };
}

// ───────── engineering models with real surfaces and named parts ─────────
type Holo = { name: string; group: THREE.Group; spin: THREE.Group; tick?: (t: number) => void };
/** A name label floating out from a point on a model, with a thin leader line. */
function callout(parent: THREE.Object3D, at: [number, number, number], off: [number, number, number], text: string, sub = "", size = 1) {
  const sp = label(text, color(), sub); sp.scale.multiplyScalar(size); const a = new THREE.Vector3(...at), b = a.clone().add(new THREE.Vector3(...off));
  sp.position.copy(b); sp.center.set(off[0] < 0 ? 1 : 0, 0.5);
  const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), lineMat(0.8)); ln.renderOrder = 9;
  (ln.material as THREE.LineBasicMaterial).depthTest = false;
  parent.add(sp, ln);
}
function solid(geo: THREE.BufferGeometry, f: Finish, opts: { tint?: string; repeat?: number; edges?: number } = {}) {
  const m = new THREE.Mesh(geo, finishMaterial(f, color(), opts));
  if (opts.edges) m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), lineMat(opts.edges)));
  return m;
}
/** Brushless (BLDC) motor, opened up: bell with magnets, copper stator, steel shaft, bearings. */
function buildMotor(): Holo {
  const group = new THREE.Group(), spin = new THREE.Group(); group.add(spin);
  const m = new THREE.Group(); spin.add(m); m.rotation.x = -0.15;
  // base mount (aluminium)
  const base = solid(new THREE.CylinderGeometry(0.8, 0.8, 0.12, 48), "aluminium", { edges: 0.25 }); base.position.y = -0.7; m.add(base);
  for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2 + Math.PI / 4; const sc = solid(new THREE.CylinderGeometry(0.05, 0.05, 0.14, 12), "steel"); sc.position.set(Math.cos(a) * 0.6, -0.69, Math.sin(a) * 0.6); m.add(sc); }
  // stator: steel core with 12 copper-wound teeth
  const stator = new THREE.Group(); stator.position.y = -0.25; m.add(stator);
  stator.add(solid(new THREE.CylinderGeometry(0.28, 0.28, 0.5, 32), "steel"));
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2, tooth = solid(new THREE.BoxGeometry(0.3, 0.46, 0.13), "coil");
    tooth.position.set(Math.cos(a) * 0.42, 0, Math.sin(a) * 0.42); tooth.rotation.y = -a; stator.add(tooth);
  }
  // shaft + bearing
  const shaft = solid(new THREE.CylinderGeometry(0.06, 0.06, 1.9, 20), "steel"); shaft.position.y = 0.2; m.add(shaft);
  const bearing = solid(new THREE.TorusGeometry(0.11, 0.04, 12, 32), "steel"); bearing.rotation.x = Math.PI / 2; bearing.position.y = 0.05; m.add(bearing);
  // rotor bell, lifted off so you can see inside, with magnets inside its rim
  const bell = new THREE.Group(); bell.position.y = 0.62; m.add(bell);
  bell.add(solid(new THREE.CylinderGeometry(0.72, 0.72, 0.5, 48, 1, true), "aluminium", { tint: "#ff7a3c", edges: 0.2 }));
  const cap = solid(new THREE.CylinderGeometry(0.72, 0.72, 0.06, 48), "aluminium", { tint: "#ff7a3c" }); cap.position.y = 0.25; bell.add(cap);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2, mg = solid(new THREE.BoxGeometry(0.08, 0.42, 0.26), "magnet");
    mg.position.set(Math.cos(a) * 0.66, 0, Math.sin(a) * 0.66); mg.rotation.y = -a; bell.add(mg);
  }
  callout(m, [0.72, 0.75, 0], [0.55, 0.35, 0], "Rotor bell", "spins · 14 magnets inside");
  callout(m, [-0.55, -0.25, 0], [-0.6, 0.15, 0], "Stator coils", "copper windings · 12 teeth");
  callout(m, [0, 1.15, 0], [-0.55, 0.3, 0], "Steel shaft", "carries the load");
  callout(m, [0.7, -0.7, 0], [0.45, -0.25, 0], "Mount", "aluminium base, 4 screws");
  return { name: "BRUSHLESS MOTOR · EXPLODED", group, spin, tick: () => { bell.rotation.y += 0.05; shaft.rotation.y += 0.05; } };
}
/** Turbofan jet engine, cut open: fan, compressor, combustor, turbine, nozzle. */
function buildTurbofan(): Holo {
  const group = new THREE.Group(), spin = new THREE.Group(); group.add(spin);
  const e = new THREE.Group(); spin.add(e); e.rotation.z = Math.PI / 2; // lie along x
  // half nacelle (cut away so the inside shows)
  const nac = solid(new THREE.CylinderGeometry(0.62, 0.55, 2.2, 48, 1, true, 0, Math.PI * 1.25), "aluminium", { edges: 0.18 });
  (nac.material as THREE.MeshPhongMaterial).side = THREE.DoubleSide; e.add(nac);
  // fan (titanium blades)
  const fan = new THREE.Group(); fan.position.y = 0.95; e.add(fan);
  fan.add(solid(new THREE.ConeGeometry(0.16, 0.3, 24), "steel"));
  for (let i = 0; i < 18; i++) {
    const b = solid(new THREE.BoxGeometry(0.06, 0.02, 0.44), "titanium"); const a = (i / 18) * Math.PI * 2;
    b.position.set(Math.cos(a) * 0.32, -0.12, Math.sin(a) * 0.32); b.rotation.y = -a; b.rotation.z = 0.45; fan.add(b);
  }
  // compressor stages (steel discs, shrinking)
  const comp = new THREE.Group(); e.add(comp);
  for (let i = 0; i < 6; i++) { const d = solid(new THREE.CylinderGeometry(0.38 - i * 0.03, 0.38 - i * 0.03, 0.06, 36), "steel", { edges: 0.2 }); d.position.y = 0.55 - i * 0.12; comp.add(d); }
  // combustor (glowing)
  const burn = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.08, 14, 40), new THREE.MeshBasicMaterial({ color: 0xff8a3c, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
  burn.rotation.x = Math.PI / 2; burn.position.y = -0.3; e.add(burn);
  // turbine + shaft
  const turb = new THREE.Group(); e.add(turb);
  for (let i = 0; i < 3; i++) { const d = solid(new THREE.CylinderGeometry(0.3, 0.3, 0.07, 36), "titanium", { edges: 0.2 }); d.position.y = -0.55 - i * 0.12; turb.add(d); }
  const shaft = solid(new THREE.CylinderGeometry(0.05, 0.05, 2, 16), "steel"); e.add(shaft);
  const noz = solid(new THREE.ConeGeometry(0.14, 0.45, 24), "steel"); noz.position.y = -1.1; noz.rotation.x = Math.PI; e.add(noz);
  callout(e, [0, 0.95, 0.4], [0.7, 0.3, 0.2], "Fan", "titanium blades · most of the thrust");
  callout(e, [0, 0.35, 0.36], [-0.55, 0.35, 0.3], "Compressor", "squeezes the air ~40×");
  callout(e, [0, -0.3, 0.3], [0.65, -0.1, 0.3], "Combustor", "fuel burns here");
  callout(e, [0, -0.7, 0.3], [-0.6, -0.4, 0.3], "Turbine", "drives the fan and compressor");
  return { name: "TURBOFAN ENGINE · CUTAWAY", group, spin, tick: (t) => { fan.rotation.y += 0.12; comp.rotation.y += 0.09; turb.rotation.y += 0.09; (burn.material as THREE.MeshBasicMaterial).opacity = 0.7 + Math.sin(t / 90) * 0.2; } };
}
/** A microcontroller board, like the ones you reuse from teardowns. */
function buildBoard(): Holo {
  const group = new THREE.Group(), spin = new THREE.Group(); group.add(spin);
  const b = new THREE.Group(); spin.add(b); b.rotation.x = 0.5;
  b.add(solid(new THREE.BoxGeometry(2, 0.06, 1.2), "pcb", { edges: 0.3 }));
  const chip = solid(new THREE.BoxGeometry(0.5, 0.08, 0.5), "plastic"); chip.position.set(0.1, 0.07, 0); b.add(chip);
  const shield = solid(new THREE.BoxGeometry(0.62, 0.1, 0.46), "steel", { edges: 0.3 }); shield.position.set(-0.55, 0.08, -0.1); b.add(shield);
  const usb = solid(new THREE.BoxGeometry(0.3, 0.12, 0.22), "steel"); usb.position.set(-0.92, 0.09, 0.3); b.add(usb);
  const ant = solid(new THREE.BoxGeometry(0.3, 0.02, 0.5), "copper"); ant.position.set(-0.98, 0.04, -0.2); b.add(ant);
  for (let i = 0; i < 2; i++) { const btn = solid(new THREE.BoxGeometry(0.14, 0.08, 0.14), "steel"); btn.position.set(0.55 + i * 0.3, 0.07, 0.42); b.add(btn); const cap = solid(new THREE.CylinderGeometry(0.04, 0.04, 0.05, 12), "rubber"); cap.position.set(0.55 + i * 0.3, 0.13, 0.42); b.add(cap); }
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.04, 12, 8), new THREE.MeshBasicMaterial({ color: 0x3cff7a })); led.position.set(0.8, 0.07, -0.4); b.add(led);
  for (let i = 0; i < 15; i++) for (const side of [-1, 1]) { const pin = solid(new THREE.BoxGeometry(0.05, 0.22, 0.05), "brass"); pin.position.set(-0.85 + i * 0.12, -0.12, side * 0.56); b.add(pin); }
  callout(b, [0.1, 0.12, 0], [0.55, 0.5, -0.3], "Microcontroller", "the brain · runs your code");
  callout(b, [-0.55, 0.14, -0.1], [-0.5, 0.55, -0.4], "Wi-Fi + Bluetooth", "radio under the metal shield");
  callout(b, [-0.92, 0.1, 0.3], [-0.6, 0.2, 0.5], "USB port", "power + programming");
  callout(b, [0.2, -0.2, 0.56], [0.55, -0.45, 0.5], "Header pins", "wire sensors and motors here");
  return { name: "MICROCONTROLLER BOARD", group, spin, tick: (t) => { (led.material as THREE.MeshBasicMaterial).color.setHSL(0.36, 1, 0.35 + 0.25 * (Math.sin(t / 300) > 0 ? 1 : 0)); } };
}

/** Your Workshop model as a hologram you can grab, turn and resize like the others. */
let modelSig = "";
function buildModel() {
  const group = new THREE.Group(), spin = new THREE.Group(); group.add(spin);
  const raw = localStorage.getItem("murmur-workshop-model") ?? "";
  modelSig = raw;
  let m = null;
  try { m = cleanModel(JSON.parse(raw || "null")); } catch { m = null; }
  if (!m) {
    spin.add(wire(new THREE.BoxGeometry(1.2, 1.2, 1.2), 0.35));
    return { name: "NO MODEL YET · BUILD ONE IN WORKSHOP", group, spin };
  }
  const inner = new THREE.Group(); spin.add(inner);
  for (const part of m.parts) {
    const g = partGeometry(part);
    // each part gets the real look of what it's made of (aluminium, PLA, carbon, PCB...)
    const f = finishFor(part.material, part.name, part.color);
    const fill = new THREE.Mesh(g, finishMaterial(f, color(), { tint: f === "plastic" ? part.color : undefined, repeat: 1 }));
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 18), lineMat(0.35));
    const holder = new THREE.Group(); holder.add(fill, edges);
    holder.position.set(...part.pos); holder.rotation.set(...(part.rot.map((r) => (r * Math.PI) / 180) as [number, number, number]));
    inner.add(holder);
  }
  // centre it and scale it to the same size as the other holograms
  const box = new THREE.Box3().setFromObject(inner), c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2 || 1;
  inner.position.sub(c); inner.parent!.scale.setScalar(1 / r);
  // name the biggest few parts so the model reads at a glance
  m.parts.map((p, i) => ({ p, i, v: p.size[0] * p.size[1] * p.size[2] })).sort((a, b) => b.v - a.v).slice(0, 4).forEach(({ p }, k) => {
    const at = new THREE.Vector3(...p.pos).sub(c), side = k % 2 ? -1 : 1;
    callout(inner, [at.x, at.y, at.z], [side * r * 0.7, (k < 2 ? 0.35 : -0.35) * r, 0], p.name, p.material ?? finishFor(p.material, p.name, p.color), r);
  });
  const base = circle(1.15, 0.3, 96); base.rotation.x = Math.PI / 2; base.position.y = -0.85; group.add(base);
  return { name: `MODEL · ${m.name.toUpperCase()}`, group, spin, tick: (t: number) => { base.rotation.z = t / 5000; } };
}
let modelIdx = -1;
/** Swap in the latest Workshop model and show it. */
export function showModelHologram() {
  if (!renderer) return;
  if (modelIdx >= 0 && (localStorage.getItem("murmur-workshop-model") ?? "") !== modelSig) {
    scene.remove(holograms[modelIdx].group);
    holograms[modelIdx] = buildModel();
    holograms[modelIdx].group.visible = false;
    scene.add(holograms[modelIdx].group);
  }
  if (modelIdx >= 0 && current !== modelIdx) switchHologram(modelIdx - current);
}

function initThree() {
  if (renderer) return;
  renderer = new THREE.WebGLRenderer({ canvas: threeCanvas, alpha: true, antialias: !softGpu, powerPreference: "high-performance" });
  renderer.setPixelRatio(softGpu ? 1 : Math.min(devicePixelRatio || 1, 1.5));
  scene = new THREE.Scene();
  cam3 = new THREE.OrthographicCamera(-1, 1, 1, -1, -5000, 5000);
  // light for the textured models (the line/point holograms ignore it)
  scene.add(new THREE.AmbientLight(0xffffff, 0.75));
  const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(-0.5, 0.8, 1); scene.add(key);
  const rimL = new THREE.DirectionalLight(color(), 0.9); rimL.position.set(0.8, -0.3, -0.6); scene.add(rimL);
  holograms.push(buildEarth(), buildMotor(), buildTurbofan(), buildBoard(), buildModel());
  modelIdx = holograms.length - 1;
  holograms.forEach((hg, i) => { hg.group.visible = i === 0 && mode === "desk"; scene.add(hg.group); });
  head = buildHead(accent);
  head.group.visible = mode === "jarvis";
  scene.add(head.group);
  resize();

  let drag: { x: number; y: number; spin: boolean } | null = null;
  threeCanvas.addEventListener("contextmenu", (e) => e.preventDefault());
  threeCanvas.addEventListener("pointerdown", (e) => {
    if (mode !== "desk") return; drag = { x: e.clientX, y: e.clientY, spin: e.button === 2 }; threeCanvas.setPointerCapture(e.pointerId); threeCanvas.style.cursor = "grabbing"; });
  threeCanvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (drag.spin) { obj.spin += dx * 0.0004; holograms[current].spin.rotation.x += dy * 0.005; }
    else { obj.tx += dx; obj.ty -= dy; }
    drag.x = e.clientX; drag.y = e.clientY;
  });
  threeCanvas.addEventListener("pointerup", () => { drag = null; threeCanvas.style.cursor = "grab"; });
  threeCanvas.addEventListener("wheel", (e) => {
    if (mode !== "desk") return; e.preventDefault(); obj.tscale = Math.min(3, Math.max(0.4, obj.tscale * (e.deltaY < 0 ? 1.1 : 0.9))); }, { passive: false });
  threeCanvas.addEventListener("dblclick", () => { if (mode === "desk") switchHologram(1); });
}

function switchHologram(dir: number) {
  holograms[current].group.visible = false;
  current = (current + dir + holograms.length) % holograms.length;
  if (current === modelIdx && (localStorage.getItem("murmur-workshop-model") ?? "") !== modelSig) {
    scene.remove(holograms[modelIdx].group);
    holograms[modelIdx] = buildModel();
    scene.add(holograms[modelIdx].group);
  }
  holograms[current].group.visible = true;
  obj.pop = 0.25;
  const name = holograms[current].name;
  setBanner(name);
  setTimeout(() => { if (banner.textContent === name) setBanner(""); }, 1400);
}

// hands
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
interface Track {
  filters: OneEuro[]; pts: [number, number][]; vel: [number, number][]; pinch: boolean; pinchFrames: number; seen: number;
  hist: { x: number; y: number; t: number }[]; centre: [number, number]; gesture: string; gestureSince: number; gestureFired: boolean;
  label: string; labelNext: string; labelSince: number;
  z: number[]; fingerEma: number[]; fingerOn: boolean[];
  /** What's drawn: eased toward the tracked points every screen frame, so motion is fluid between camera frames. */
  disp: [number, number][] | null; dispT: number; dv: [number, number][]; detDt: number;
  /** Recent fingertip and palm positions for the light trails. */
  trail: { x: number; y: number; px: number; py: number; t: number }[];
}
interface HandState { alpha: number; pts: [number, number][]; pinch: boolean; open: boolean; fist: boolean; fingers: boolean[]; pinchAt: [number, number]; palm: [number, number]; track: Track }
const tracks: Track[] = [];
let lastDetAt = 0;
let grab: { dx: number; dy: number } | null = null;
let twoGrab: { d0: number; s0: number; a0: number; r0: number } | null = null;
let fistSince = 0, lastSwipe = 0;
const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Match each detected hand to the nearest track from the last frame, so the two hands never swap. */
function updateTracks(hands: VHand[], now: number) {
  // A new hand needs a confident detection; a hand we're already following stays with a weaker
  // one, so it doesn't blink out every time the camera is unsure for a frame.
  const found = hands.filter((hd) => hd.score > 0.4 && hd.keypoints.length >= 21).slice(0, 2)
    .map((hd) => ({ score: hd.score, pts: hd.keypoints.map((k) => toStage(k[0], k[1])), z: hd.keypoints.map((k) => k[2] * stageScale()) }));
  const used = new Set<Track>();
  for (const { score, pts: raw, z } of found) {
    const c: [number, number] = [(raw[0][0] + raw[9][0]) / 2, (raw[0][1] + raw[9][1]) / 2];
    let best: Track | null = null, bd = Infinity;
    for (const t of tracks) { if (used.has(t)) continue; const d = dist(t.centre, c); if (d < bd) { bd = d; best = t; } }
    if ((!best || bd > W * 0.25) && score < 0.7) continue;
    if (!best || bd > W * 0.25) {
      best = { filters: Array.from({ length: 42 }, () => new OneEuro()), pts: raw, vel: raw.map(() => [0, 0] as [number, number]), pinch: false, pinchFrames: 0, seen: now, hist: [], centre: c, gesture: "", gestureSince: 0, gestureFired: false, label: "POINT", labelNext: "", labelSince: 0, z, fingerEma: [0.5, 0.5, 0.5, 0.5, 0.5], fingerOn: [false, false, false, false, false], disp: null, dispT: 0, dv: raw.map(() => [0, 0] as [number, number]), detDt: 120, trail: [] };
      tracks.push(best);
    }
    used.add(best);
    const tr = best;
    const dt = Math.max(16, now - tr.seen);
    const next = raw.map((p, i) => [tr.filters[i * 2].f(p[0], now), tr.filters[i * 2 + 1].f(p[1], now)] as [number, number]);
    // how fast each point moves, so the drawn hand can run slightly ahead of the camera
    // velocity, lightly smoothed (a single camera step is noisy)
    tr.vel = next.map((p, i) => [tr.vel[i][0] * 0.35 + ((p[0] - tr.pts[i][0]) / dt) * 0.65, tr.vel[i][1] * 0.35 + ((p[1] - tr.pts[i][1]) / dt) * 0.65] as [number, number]);
    tr.detDt = tr.detDt * 0.8 + Math.min(400, dt) * 0.2;
    tr.pts = next;
    tr.centre = c; tr.seen = now; tr.z = z;
    updateFingers(tr);
  }
  // keep a hand for almost a second after the camera last saw it (it fades out instead of blinking)
  for (let i = tracks.length - 1; i >= 0; i--) if (now - tracks[i].seen > 900) tracks.splice(i, 1);
}

// Finger reading: a finger is straight when its joints line up (in 3D, so it works however the
// hand is turned) and its tip is further from the wrist than its middle joint. Each finger's
// reading is smoothed over a few frames and needs a clear margin to flip, so signs hold steady.
const FINGERS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
function updateFingers(t: Track) {
  const P = (i: number) => [t.pts[i][0], t.pts[i][1], t.z[i] ?? 0];
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const len = (v: number[]) => Math.hypot(v[0], v[1], v[2]) || 1;
  const cos = (a: number[], b: number[]) => (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (len(a) * len(b));
  const wrist = P(0), palm = len(sub(P(9), wrist));
  FINGERS.forEach(([mcp, pip, dip, tip], i) => {
    let s: number;
    if (i === 0) {
      // thumb: straight, and its tip well away from the side of the palm
      const straight = cos(sub(P(pip), P(mcp)), sub(P(tip), P(dip)));
      const away = len(sub(P(tip), P(5))) / palm;
      s = (straight > 0.7 ? 0.5 : 0) + (away > 0.6 ? 0.5 : away > 0.45 ? 0.25 : 0);
    } else {
      const straight = Math.min(cos(sub(P(pip), P(mcp)), sub(P(dip), P(pip))), cos(sub(P(dip), P(pip)), sub(P(tip), P(dip))));
      const reach = len(sub(P(tip), wrist)) / len(sub(P(pip), wrist));
      s = (straight > 0.75 ? 0.5 : straight > 0.4 ? 0.2 : 0) + (reach > 1.15 ? 0.5 : reach > 1.0 ? 0.2 : 0);
    }
    t.fingerEma[i] = t.fingerEma[i] * 0.55 + s * 0.45;
    if (t.fingerOn[i] ? t.fingerEma[i] < 0.35 : t.fingerEma[i] > 0.68) t.fingerOn[i] = !t.fingerOn[i];
  });
}
/** True when every finger is clearly up or clearly down (no half-bent fingers). */
const fingersCertain = (t: Track) => t.fingerEma.every((e) => e > 0.68 || e < 0.35);

function handStates(now: number): HandState[] {
  return tracks.filter((t) => now - t.seen < 800).map((t) => {
    // Predict a little past the last camera frame, then ease the drawn hand toward that every
    // screen frame (a critically-damped follow), so it glides at 60 fps instead of stepping at
    // the camera's rate, without the overshoot of pure prediction.
    // Look ahead along the hand's motion for up to one camera interval, easing off so a stop
    // doesn't overshoot; then a critically-damped spring pulls the drawn hand there. The spring
    // keeps position AND speed continuous, so the hand glides like a 60 fps tracker even when
    // the camera model only manages 8–15 frames a second.
    const since = now - t.seen;
    const horizon = Math.min(since, t.detDt * 1.1, 220);
    const lead = horizon * (1 - horizon / (2 * Math.max(80, t.detDt * 1.6)));
    const pred = t.pts.map((p, i) => [p[0] + t.vel[i][0] * lead, p[1] + t.vel[i][1] * lead] as [number, number]);
    if (!t.disp) { t.disp = pred.map((p) => [p[0], p[1]] as [number, number]); t.dv = pred.map(() => [0, 0] as [number, number]); t.dispT = now; }
    let fdt = Math.min(100, Math.max(1, now - t.dispT)); t.dispT = now;
    const speed = Math.hypot(t.vel[9][0], t.vel[9][1]) * 1000 / Math.max(W, 1); // screen widths per second
    const w = speed > 1.2 ? 30 : speed > 0.4 ? 22 : 15; // stiffer when moving fast, softer (steadier) at rest
    while (fdt > 0) {
      const step = Math.min(8, fdt); fdt -= step; const hs = step / 1000;
      for (let i = 0; i < 21; i++) for (let k = 0; k < 2; k++) {
        const a = w * w * (pred[i][k] - t.disp[i][k]) - 2 * w * t.dv[i][k];
        t.dv[i][k] += a * hs; t.disp[i][k] += t.dv[i][k] * hs;
      }
    }
    const pts = t.disp.map((p) => [p[0], p[1]] as [number, number]);
    const size = Math.max(20, dist(pred[0], pred[9]));
    const d = dist(pred[4], pred[8]) / size;
    // A pinch starts at once when the fingers clearly touch, and ends only on a clear release
    // that lasts two frames, so a drag never drops halfway.
    if (!t.pinch) { if (d < 0.3) { t.pinch = true; t.pinchFrames = 0; } }
    else { t.pinchFrames = d > 0.5 ? t.pinchFrames + 1 : 0; if (t.pinchFrames >= 2) t.pinch = false; }
    const fingers = [...t.fingerOn];
    const ext = fingers.slice(1).filter(Boolean).length;
    const palm: [number, number] = [(pts[0][0] + pts[9][0]) / 2, (pts[0][1] + pts[9][1]) / 2];
    const age = now - t.seen;
    const alpha = age < 300 ? 1 : Math.max(0.3, 1 - (age - 300) / 500);
    return { alpha, pts, pinch: t.pinch, open: ext >= 4 && !t.pinch, fist: ext === 0 && !fingers[0] && !t.pinch, fingers, pinchAt: [(pts[4][0] + pts[8][0]) / 2, (pts[4][1] + pts[8][1]) / 2], palm, track: t };
  });
}

// ───────── hand signs ─────────
// Hold a sign for half a second to fire it. Each sign fires once until you change it.
// Only gestures that help an engineering session: parts, missions, the model. Everything else
// (pointing, pinching, grabbing, turning) is direct manipulation and needs no sign.
const SIGNS: { name: string; label: string | (() => string); test: (h: HandState) => boolean; run: () => void }[] = [
  { name: "peace", label: () => (hasBench() ? "✌  PARTS GATHERED" : "✌  PARTS LAID OUT"), test: (h) => !h.pinch && h.fingers[1] && h.fingers[2] && !h.fingers[3] && !h.fingers[4], run: () => { if (hasBench()) clearBench(); else explodeParts(); } },
  { name: "three", label: "3  MISSIONS", test: (h) => !h.pinch && h.fingers[1] && h.fingers[2] && h.fingers[3] && !h.fingers[4], run: () => openPanel("missions") },
  { name: "thumbs", label: "👍  OBJECTIVE DONE", test: (h) => h.fingers[0] && !h.fingers[1] && !h.fingers[2] && !h.fingers[3] && !h.fingers[4] && h.pts[4][1] < h.pts[0][1] - dist(h.pts[0], h.pts[9]) * 0.6, run: () => void completeObjective() },
  { name: "call", label: "🤙  YOUR 3D MODEL", test: (h) => h.fingers[0] && !h.fingers[1] && !h.fingers[2] && !h.fingers[3] && h.fingers[4], run: () => showModelHologram() },
];
/** Tick off the next open objective of your first active mission. */
async function completeObjective() {
  try {
    type M = { status: string; title: string; objectives: { text: string; done: boolean }[] };
    const b = await call<{ missions: M[] }>("brain_get");
    const m = b.missions.find((x) => x.status === "active" && x.objectives.some((o) => !o.done));
    if (!m) { signBanner("NO OPEN OBJECTIVES"); return; }
    const i = m.objectives.findIndex((o) => !o.done);
    const objectives = m.objectives.map((o, k) => (k === i ? { ...o, done: true } : o));
    await call("brain_put", { kind: "mission", item: { ...m, objectives, status: objectives.every((o) => o.done) ? "done" : m.status } });
    signBanner(`✓  ${m.objectives[i].text.toUpperCase().slice(0, 48)}`);
  } catch { signBanner("COULDN'T UPDATE THE MISSION"); }
}
function signBanner(text: string) { setBanner(text); const t = text; setTimeout(() => { if (banner.textContent === t) setBanner(""); }, 1300); }
let bothPalmsSince = 0;
function stepSigns(hands: HandState[], now: number) {
  for (const hd of hands) {
    const t = hd.track;
    const sign = hd.alpha === 1 && !hd.pinch && fingersCertain(t) ? (SIGNS.find((s) => s.test(hd))?.name ?? "") : "";
    if (sign !== t.gesture) { t.gesture = sign; t.gestureSince = now; t.gestureFired = false; }
    else if (sign && !t.gestureFired && now - t.gestureSince > 450) {
      t.gestureFired = true;
      const s = SIGNS.find((x) => x.name === sign)!;
      const label = typeof s.label === "function" ? s.label() : s.label;
      s.run(); if (s.name !== "thumbs") signBanner(label);
    }
  }
  // two open palms held up together: close every window
  if (hands.length === 2 && hands.every((x) => x.open)) {
    if (!bothPalmsSince) bothPalmsSince = now;
    else if (now - bothPalmsSince > 1200) { bothPalmsSince = now + 1e9; closeAllPanels(); signBanner("🙌  CLOSED ALL WINDOWS"); }
  } else bothPalmsSince = 0;
}

/** Light trails: the index fingertip leaves a glowing ribbon; a sweeping palm leaves a wide soft one. */
const TRAIL_MS = 520;
interface Spark { x: number; y: number; vx: number; vy: number; t: number; life: number; hue: number }
const sparks: Spark[] = [];
let trailsOn = localStorage.getItem("murmur-desk-trails") !== "off";
function pushTrail(hd: HandState, now: number) {
  const tr = hd.track;
  const tip = hd.pts[8], palm = hd.pts[9];
  tr.trail.push({ x: tip[0], y: tip[1], px: palm[0], py: palm[1], t: now });
  while (tr.trail.length && now - tr.trail[0].t > TRAIL_MS) tr.trail.shift();
  const n = tr.trail.length;
  if (n > 1 && trailsOn) {
    const a = tr.trail[n - 2], b = tr.trail[n - 1];
    const sp = Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, b.t - a.t); // px per ms
    if (sp > 0.9 && sparks.length < (softGpu ? 50 : 140)) {
      for (let k = 0; k < Math.min(3, sp); k++) sparks.push({ x: b.x, y: b.y, vx: (Math.random() - 0.5) * 0.12 + (b.x - a.x) * 0.004, vy: (Math.random() - 0.5) * 0.12 + (b.y - a.y) * 0.004, t: now, life: 380 + Math.random() * 380, hue: Math.random() });
    }
  }
}
function ribbon(g: CanvasRenderingContext2D, pts: { x: number; y: number; t: number }[], now: number, width: number, col: string, head: string) {
  if (pts.length < 3) return;
  // a filled ribbon that tapers to nothing at the tail
  const L: [number, number][] = [], R: [number, number][] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[Math.min(pts.length - 1, i + 1)], o = pts[Math.max(0, i - 1)];
    let nx = -(q.y - o.y), ny = q.x - o.x; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const life = 1 - (now - p.t) / TRAIL_MS;
    const w = width * Math.max(0, life) * (0.35 + 0.65 * (i / (pts.length - 1)));
    L.push([p.x + nx * w, p.y + ny * w]); R.push([p.x - nx * w, p.y - ny * w]);
  }
  const first = pts[0], last = pts[pts.length - 1];
  const grad = g.createLinearGradient(first.x, first.y, last.x, last.y);
  grad.addColorStop(0, rgba(col, 0)); grad.addColorStop(0.6, rgba(col, 0.45)); grad.addColorStop(1, rgba(head, 0.95));
  g.beginPath(); g.moveTo(L[0][0], L[0][1]);
  for (let i = 1; i < L.length; i++) { const m = [(L[i - 1][0] + L[i][0]) / 2, (L[i - 1][1] + L[i][1]) / 2]; g.quadraticCurveTo(L[i - 1][0], L[i - 1][1], m[0], m[1]); }
  g.lineTo(L[L.length - 1][0], L[L.length - 1][1]); g.lineTo(R[R.length - 1][0], R[R.length - 1][1]);
  for (let i = R.length - 2; i >= 0; i--) { const m = [(R[i + 1][0] + R[i][0]) / 2, (R[i + 1][1] + R[i][1]) / 2]; g.quadraticCurveTo(R[i + 1][0], R[i + 1][1], m[0], m[1]); }
  g.closePath(); g.fillStyle = grad; g.fill();
}
function drawTrails(hands: HandState[], now: number) {
  if (!trailsOn) return;
  const g = hctx;
  g.save();
  g.globalCompositeOperation = "lighter";
  for (const hd of hands) {
    const tr = hd.track.trail;
    if (tr.length < 3) continue;
    const moved = Math.hypot(tr[tr.length - 1].px - tr[0].px, tr[tr.length - 1].py - tr[0].py);
    // the palm ribbon only shows on a real sweep, not while your hand rests
    if (moved > W * 0.06) ribbon(g, tr.map((p) => ({ x: p.px, y: p.py, t: p.t })), now, 22 * ui, accent, "200,140,255");
    ribbon(g, tr, now, 6 * ui, accent, "255,255,255");
  }
  for (let i = sparks.length - 1; i >= 0; i--) {
    const sp = sparks[i], age = now - sp.t;
    if (age > sp.life) { sparks.splice(i, 1); continue; }
    const k = 1 - age / sp.life;
    sp.x += sp.vx * 16; sp.y += sp.vy * 16; sp.vy += 0.0015 * 16;
    g.beginPath(); g.arc(sp.x, sp.y, (1 + 2.2 * k) * ui, 0, Math.PI * 2);
    g.fillStyle = sp.hue > 0.5 ? rgba(accent, k * 0.9) : `rgba(230,200,255,${k * 0.8})`; g.fill();
  }
  g.restore();
}

/** Width of each bone where it starts and ends (thick at the palm, fine at the fingertips). */
const BONE_W: Record<string, [number, number]> = {};
for (const [a, b] of BONES) {
  const fingerJoint = b % 4; // 1 = knuckle bone … 0 = tip
  const palmBone = a === 0 || (a === 5 && b === 9) || (a === 9 && b === 13) || (a === 13 && b === 17) || (a === 0 && b === 17);
  BONE_W[`${a}-${b}`] = palmBone ? [7, 6.5] : fingerJoint === 2 ? [6.2, 5.2] : fingerJoint === 3 ? [5.2, 4.4] : fingerJoint === 0 ? [4.4, 3.4] : [6.5, 6];
}
function capsule(g: CanvasRenderingContext2D, a: [number, number], b: [number, number], wa: number, wb: number) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
  const nx = -dy / l, ny = dx / l, ang = Math.atan2(dy, dx);
  g.beginPath();
  g.moveTo(a[0] + nx * wa, a[1] + ny * wa);
  g.lineTo(b[0] + nx * wb, b[1] + ny * wb);
  g.arc(b[0], b[1], wb, ang + Math.PI / 2, ang - Math.PI / 2, true);
  g.lineTo(a[0] - nx * wa, a[1] - ny * wa);
  g.arc(a[0], a[1], wa, ang - Math.PI / 2, ang + Math.PI / 2, true);
  g.closePath();
}

/** A glowing glass hand: tapered light-bones, a soft palm, ringed joints and bright fingertips. */
function drawHand(hd: HandState, locked: boolean) {
  const g = hctx, p = hd.pts;
  g.save();
  g.globalAlpha = hd.alpha;
  const col = hd.pinch ? "255,176,64" : accent;
  const tipCol = hd.pinch ? "255,226,170" : "235,250,255";
  // palm: a soft glow with a fine outline
  const pc = hd.palm, pr = dist(p[0], p[9]) * 0.75;
  const pg = g.createRadialGradient(pc[0], pc[1], 0, pc[0], pc[1], pr);
  pg.addColorStop(0, rgba(col, 0.26)); pg.addColorStop(1, rgba(col, 0.02));
  g.beginPath(); for (const i of [0, 1, 5, 9, 13, 17]) { i ? g.lineTo(p[i][0], p[i][1]) : g.moveTo(p[i][0], p[i][1]); } g.closePath();
  g.fillStyle = pg; g.fill();
  g.strokeStyle = rgba(col, 0.35); g.lineWidth = 1 * ui; g.stroke();
  // bones: a dark soft shadow (readable on bright rooms), a glow, a gradient body and a bright core
  for (const [a, b] of BONES) {
    const [wa, wb] = BONE_W[`${a}-${b}`];
    capsule(g, p[a], p[b], (wa + 2.5) * ui * 0.5, (wb + 2.5) * ui * 0.5); g.fillStyle = "rgba(0,8,16,.35)"; g.fill();
  }
  g.globalCompositeOperation = "lighter";
  for (const [a, b] of BONES) {
    const [wa, wb] = BONE_W[`${a}-${b}`];
    capsule(g, p[a], p[b], wa * ui * 1.35, wb * ui * 1.35); g.fillStyle = rgba(col, 0.1); g.fill();
    capsule(g, p[a], p[b], wa * ui * 0.9, wb * ui * 0.9); g.fillStyle = rgba(col, 0.16); g.fill();
    const gr = g.createLinearGradient(p[a][0], p[a][1], p[b][0], p[b][1]);
    gr.addColorStop(0, rgba(col, 0.9)); gr.addColorStop(0.5, rgba(tipCol, 0.75)); gr.addColorStop(1, rgba(col, 0.8));
    capsule(g, p[a], p[b], wa * ui * 0.6, wb * ui * 0.6); g.fillStyle = gr; g.fill();
    g.beginPath(); g.moveTo(p[a][0], p[a][1]); g.lineTo(p[b][0], p[b][1]);
    g.strokeStyle = "rgba(255,255,255,.85)"; g.lineWidth = 1.1 * ui; g.lineCap = "round"; g.stroke();
  }
  // joints and fingertips
  for (let i = 0; i < 21; i++) {
    const tip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    const [x, y] = p[i];
    if (tip) {
      const halo = g.createRadialGradient(x, y, 0, x, y, 11 * ui);
      halo.addColorStop(0, rgba(tipCol, 1)); halo.addColorStop(0.35, rgba(col, 0.7)); halo.addColorStop(1, rgba(col, 0));
      g.beginPath(); g.arc(x, y, 11 * ui, 0, Math.PI * 2); g.fillStyle = halo; g.fill();
    } else {
      g.beginPath(); g.arc(x, y, 3.6 * ui, 0, Math.PI * 2); g.strokeStyle = rgba(col, 0.95); g.lineWidth = 1.3 * ui; g.stroke();
      g.beginPath(); g.arc(x, y, 1.4 * ui, 0, Math.PI * 2); g.fillStyle = "rgba(255,255,255,.95)"; g.fill();
    }
  }
  g.globalCompositeOperation = "source-over";
  // pinch point
  const [px, py] = hd.pinchAt;
  g.beginPath(); g.arc(px, py, (hd.pinch ? 12 : 18) * ui, 0, Math.PI * 2);
  g.strokeStyle = rgba(col, hd.pinch ? 1 : 0.45); g.lineWidth = (hd.pinch ? 3 : 1.2) * ui; g.setLineDash(hd.pinch ? [] : [4 * ui, 5 * ui]); g.stroke(); g.setLineDash([]);
  if (hd.pinch) { g.fillStyle = rgba(col, 0.25); g.fill(); }
  // what the hand is doing
  const want = hd.pinch ? (locked ? "GRAB" : "PINCH") : hd.track.gestureFired ? hd.track.gesture.toUpperCase() : hd.fist ? "FIST" : hd.open ? "OPEN" : "POINT";
  // only switch the label once it has held for a moment, so it doesn't flicker between words
  const tr = hd.track, t = performance.now();
  if (want === tr.label || hd.pinch) { tr.label = want; tr.labelNext = ""; }
  else if (want !== tr.labelNext) { tr.labelNext = want; tr.labelSince = t; }
  else if (t - tr.labelSince > 220) { tr.label = want; tr.labelNext = ""; }
  const label = tr.label;
  g.font = `700 ${10.5 * ui}px ${MONO}`;
  const w = g.measureText(label).width + 16 * ui, lx = p[0][0] - w / 2, ly = p[0][1] + 18 * ui;
  g.fillStyle = "rgba(2,10,18,.72)"; g.beginPath(); g.roundRect(lx, ly, w, 18 * ui, 9 * ui); g.fill();
  g.strokeStyle = rgba(col, 0.6); g.lineWidth = 1; g.stroke();
  g.fillStyle = rgba(col, 1); g.fillText(label, lx + 8 * ui, ly + 13 * ui);
  g.restore();
}

function stepDesk(now: number) {
  if (latest && latestAt > lastDetAt) { lastDetAt = latestAt; updateTracks(latest.hands, now); }
  const hands = handStates(now);
  const base = Math.min(W, H) * 0.2; // hologram size follows the window
  const toWorld = (p: [number, number]): [number, number] => [p[0] - W / 2, H / 2 - p[1]];
  const centre: [number, number] = [obj.x + W / 2, H / 2 - obj.y];
  const radius = base * obj.scale;

  // windows and the dock get first claim on a hand; the rest can grab the hologram
  const busy = handStep(hands.map((x) => ({ key: x.track, tip: x.pts[8], pinch: x.pinch, pinchAt: x.pinchAt, open: x.open, palm: x.palm })), now);
  const free = hands.filter((x) => !busy.has(x.track));
  const pinching = free.filter((x) => x.pinch);
  if (pinching.length === 2) {
    const [a, b] = pinching.map((x) => x.pinchAt);
    const d = dist(a, b), ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (!twoGrab) twoGrab = { d0: d, s0: obj.tscale, a0: ang, r0: obj.trz };
    obj.tscale = Math.min(3, Math.max(0.35, twoGrab.s0 * (d / Math.max(twoGrab.d0, 1))));
    obj.trz = twoGrab.r0 - (ang - twoGrab.a0);
    const mid = toWorld([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    obj.tx = mid[0]; obj.ty = mid[1];
    grab = null;
  } else {
    twoGrab = null;
    const p = pinching[0];
    if (p) {
      if (!grab && dist(p.pinchAt, centre) < radius * 1.6) { const w = toWorld(p.pinchAt); grab = { dx: obj.x - w[0], dy: obj.y - w[1] }; }
      if (grab) { const w = toWorld(p.pinchAt); obj.tx = w[0] + grab.dx; obj.ty = w[1] + grab.dy; }
    } else grab = null;
  }

  stepSigns(free, now);
  for (const hd of free) {
    const s = hd.track;
    s.hist.push({ x: hd.palm[0], y: hd.palm[1], t: now }); while (s.hist.length && now - s.hist[0].t > 200) s.hist.shift();
    if (!hd.open || grab || twoGrab || s.hist.length < 4) continue;
    const dx = s.hist[s.hist.length - 1].x - s.hist[0].x, dt = Math.max(0.03, (now - s.hist[0].t) / 1000);
    const v = dx / dt;
    obj.spin += (v / W) * 0.0016;
    if (Math.abs(dx) > W * 0.2 && Math.abs(v) > W * 1.1 && now - lastSwipe > 900) { lastSwipe = now; switchHologram(dx > 0 ? 1 : -1); s.hist = []; }
  }
  if (free.some((x) => x.fist)) {
    if (!fistSince) fistSince = now;
    if (now - fistSince > 900) { obj.tx = 0; obj.ty = 0; obj.tscale = 1; obj.trz = 0; obj.spin = 0.004; fistSince = now + 1e9; setBanner("RESET"); setTimeout(() => setBanner(""), 900); }
  } else fistSince = 0;

  const k = grab || twoGrab ? 0.35 : 0.18;
  obj.x += (obj.tx - obj.x) * k; obj.y += (obj.ty - obj.y) * k;
  obj.scale += (obj.tscale - obj.scale) * 0.22; obj.rz += (obj.trz - obj.rz) * 0.22;
  obj.pop += (1 - obj.pop) * 0.14;
  obj.spin += (0.004 - obj.spin) * 0.02;
  obj.spin = Math.max(-0.12, Math.min(0.12, obj.spin));
  const hg = holograms[current];
  hg.group.position.set(obj.x, obj.y, 0);
  const sc = base * obj.scale * obj.pop;
  hg.group.scale.set(sc, sc, sc);
  hg.group.rotation.z = obj.rz;
  hg.spin.rotation.y += obj.spin;
  hg.spin.rotation.x += (0.3 + Math.sin(now / 3000) * 0.08 - hg.spin.rotation.x) * 0.02;
  hg.tick?.(now);
  renderer?.render(scene, cam3);

  octx.clearRect(0, 0, W, H);
  const cx = obj.x + W / 2, cy = H / 2 - obj.y, R = base * obj.scale * 1.45;
  const locked = !!(grab || twoGrab);
  octx.strokeStyle = rgba(accent, locked ? 0.95 : 0.4); octx.lineWidth = 1.5;
  const L = 22 * ui;
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    octx.beginPath(); octx.moveTo(cx + sx * R, cy + sy * (R - L)); octx.lineTo(cx + sx * R, cy + sy * R); octx.lineTo(cx + sx * (R - L), cy + sy * R); octx.stroke();
  }
  octx.font = `600 ${11 * ui}px ${MONO}`; octx.fillStyle = rgba(accent, 0.9);
  octx.fillText(`${hg.name}  ·  ${(obj.scale * 100).toFixed(0)}%${locked ? "  ·  LOCKED" : ""}`, cx - R, cy - R - 10 * ui);
  hctx.clearRect(0, 0, W, H);
  drawBench(hctx, accent, ui, now);
  for (const hd of hands) pushTrail(hd, now);
  drawTrails(hands, now);
  for (const hd of hands) drawHand(hd, locked);
  drawCursors(hctx, accent, ui);
  if (stream) { octx.fillStyle = rgba(accent, 0.45); octx.font = `${10 * ui}px ${MONO}`; octx.fillText(`VISION ${detFps.toFixed(0)} FPS · ${visionBackend.toUpperCase()}`, W - 170 * ui, H - 16 * ui); }
}

// ───────────────────────── FACE ID ─────────────────────────
type FaceState = "scan" | "ok" | "unknown" | "denied" | "none";
let realEma = 0.5, faceFrames = 0, stableState: FaceState = "scan", stableCount = 0;
let matchName = "", matchSim = 0, lastFaceAt = 0;
let enrolling: { name: string; samples: number[][]; until: number } | null = null;
let holdBannerUntil = 0;
let lockName = "", bestName = "", simEma = 0, lowCount = 0, faceGoneSince = 0;
const spokenThisVisit = new Set<string>();
const faceBox = { x: 0, y: 0, w: 0, h: 0, init: false };

function normalize(v: number[]) { const n = Math.hypot(...v) || 1; return v.map((x) => x / n); }

async function saveFace(name: string, samples: number[][]) {
  const len = samples[0].length;
  const avg = normalize(Array.from({ length: len }, (_, i) => samples.reduce((s, v) => s + v[i], 0) / samples.length));
  await loadSettings();
  if (!settings) return;
  const faces = settings.faces.filter((f) => f.name.toLowerCase() !== name.toLowerCase());
  faces.push({ name, embedding: avg });
  settings = await call<Settings>("save_settings", { settings: { ...settings, faces } });
  syncFaces();
  paintFacePanel();
}

function startEnroll(name?: string) {
  const n = (name ?? settings?.profile_name ?? "").trim() || "Me";
  enrolling = { name: n, samples: [], until: performance.now() + 8000 };
  setBanner("HOLD STILL · SCANNING FACE", "warn");
}

function stepFace(now: number) {
  octx.clearRect(0, 0, W, H);
  const fresh = !!latest && latestAt > lastFaceAt;
  if (fresh) lastFaceAt = latestAt;
  const faces = (latest?.faces ?? []).filter((f) => f.score > 0.5);
  const known = settings?.faces ?? [];
  const sweepY = ((now / 2200) % 1) * H;
  const grd = octx.createLinearGradient(0, sweepY - 60, 0, sweepY);
  grd.addColorStop(0, rgba(accent, 0)); grd.addColorStop(1, rgba(accent, 0.1));
  octx.fillStyle = grd; octx.fillRect(0, sweepY - 60, W, 60);

  if (enrolling && now > enrolling.until) { enrolling = null; holdBannerUntil = now + 5000; setBanner("COULDN'T GET A CLEAR SCAN · TRY AGAIN", "bad"); }
  const routine = now > holdBannerUntil; // don't overwrite a result message straight away
  if (!faces.length) {
    if (fresh) faceFrames = 0;
    if (!faceGoneSince) faceGoneSince = now;
    if (now - faceGoneSince > 2500) { lockName = ""; simEma = 0; bestName = ""; lowCount = 0; stableState = "scan"; spokenThisVisit.clear(); }
    faceBox.init = false;
    if (!enrolling && routine) setBanner(stream ? (loaded.face ? "LOOK AT THE CAMERA" : "LOADING FACE ID") : "", loaded.face ? "" : "warn");
    paintFaceReadout(null, "scan");
    return;
  }
  faceGoneSince = 0;
  const f = faces.sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0];
  if (fresh) {
    faceFrames++;
    const real = Math.min(f.real, f.live);
    realEma = faceFrames === 1 ? real : realEma * 0.65 + real * 0.35;

    if (enrolling) {
      if (f.embedding && realEma > 0.5 && enrolling.samples.length < 6 && faceFrames % 2 === 0) enrolling.samples.push([...f.embedding]);
      if (enrolling.samples.length >= 6) {
        const e = enrolling; enrolling = null;
        void saveFace(e.name, e.samples).then(() => {
          holdBannerUntil = performance.now() + 4000;
          setBanner(`FACE ID SAVED · ${e.name.toUpperCase()}`, "ok");
          void call("assistant_announce", { text: `Face ID is set up. I'll recognise you from now on, ${e.name.split(/\s+/)[0]}.` }).catch(() => {});
        });
      } else if (now > enrolling.until) { enrolling = null; holdBannerUntil = now + 5000; setBanner("COULDN'T GET A CLEAR SCAN · TRY AGAIN", "bad"); }
    }

    // Smooth the match score per person, so one noisy frame can't change the answer.
    if (f.embedding && known.length && f.match.index >= 0) {
      const name = known[f.match.index].name;
      simEma = name === bestName ? simEma * 0.6 + f.match.similarity * 0.4 : f.match.similarity;
      bestName = name;
    }
    let state: FaceState;
    if (faceFrames < 3) state = "scan";
    else if (lockName) {
      // Once confirmed, stay confirmed while this face is in view. Only a clear, lasting
      // change (another person, or a photo) undoes it.
      lowCount = realEma < 0.2 || simEma < 0.42 ? lowCount + 1 : 0;
      if (lowCount >= 10) { state = realEma < 0.2 ? "denied" : "unknown"; lockName = ""; } else state = "ok";
    } else if (realEma < 0.32 && faceFrames >= 6) state = "denied";
    else if (!known.length) state = realEma > 0.45 ? "none" : "scan";
    else if (realEma > 0.45 && simEma >= 0.55) { state = "ok"; lockName = bestName; lowCount = 0; }
    else if (realEma > 0.45 && faceFrames >= 8 && simEma < 0.45) state = "unknown";
    else state = stableState === "unknown" ? "unknown" : "scan";
    if (lockName) matchName = lockName;
    matchSim = simEma;
    if (state === stableState) stableCount++; else { stableState = state; stableCount = 0; }

    // Speak once per visit: a greeting, or a warning, never both back to back.
    const key = state === "ok" ? `ok:${matchName}` : state;
    const greeted = [...spokenThisVisit].some((k) => k.startsWith("ok:"));
    if (!enrolling && stableCount === 3 && (state === "ok" || state === "denied" || (state === "unknown" && !greeted)) && !spokenThisVisit.has(key)) {
      spokenThisVisit.add(key);
      const addr = settings?.address ? `, ${settings.address}` : "";
      const text = state === "ok" ? `Identity confirmed. Welcome back, ${matchName.split(/\s+/)[0]}.` : state === "denied" ? `Access denied. That isn't a live face${addr}.` : "I don't recognise you, I'm afraid.";
      void call("assistant_announce", { text }).catch(() => {});
    }
  }
  const state = stableState;

  // smooth the box so the ring glides instead of jumping
  const [x1, y1] = toStage(f.box[0], f.box[1]), [x2, y2] = toStage(f.box[0] + f.box[2], f.box[1] + f.box[3]);
  const tb = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  if (!faceBox.init) Object.assign(faceBox, tb, { init: true });
  for (const k of ["x", "y", "w", "h"] as const) faceBox[k] += (tb[k] - faceBox[k]) * 0.35;
  const { x: bx, y: by, w: bw, h: bh } = faceBox;
  const col = state === "ok" ? "64,255,160" : state === "denied" ? "255,77,46" : state === "unknown" ? "255,176,64" : accent;

  if (f.mesh?.length) {
    octx.fillStyle = rgba(col, 0.3);
    const s = 1.4 * ui;
    for (const p of f.mesh) { const [mx, my] = toStage(p[0], p[1]); octx.fillRect(mx, my, s, s); }
  }
  octx.strokeStyle = rgba(col, 0.95); octx.lineWidth = 2.5 * ui;
  if (state === "ok") {
    const cx = bx + bw / 2, cy = by + bh / 2, r = Math.max(bw, bh) * 0.72;
    for (let k = 0; k < 4; k++) { const a = now / 900 + (k * Math.PI) / 2; octx.beginPath(); octx.arc(cx, cy, r, a, a + Math.PI / 3.2); octx.stroke(); }
    octx.lineWidth = 1; octx.beginPath(); octx.arc(cx, cy, r + 10 * ui, 0, Math.PI * 2); octx.strokeStyle = rgba(col, 0.35); octx.stroke();
  } else {
    const L = Math.min(bw, bh) * 0.22;
    for (const [px, py, sx, sy] of [[bx, by, 1, 1], [bx + bw, by, -1, 1], [bx, by + bh, 1, -1], [bx + bw, by + bh, -1, -1]]) {
      octx.beginPath(); octx.moveTo(px, py + sy * L); octx.lineTo(px, py); octx.lineTo(px + sx * L, py); octx.stroke();
    }
    if (state === "scan" || enrolling) { const sy = by + ((now / 900) % 1) * bh; octx.lineWidth = 1.5; octx.beginPath(); octx.moveTo(bx, sy); octx.lineTo(bx + bw, sy); octx.stroke(); }
  }
  octx.font = `600 ${13 * ui}px ${MONO}`; octx.fillStyle = rgba(col, 1);
  const label = enrolling ? `SCANNING ${enrolling.samples.length}/6` : state === "ok" ? matchName.toUpperCase() : state === "denied" ? "ACCESS DENIED" : state === "unknown" ? "UNKNOWN PERSON" : state === "none" ? "NO FACE ID SET UP" : "ANALYSING…";
  octx.fillText(label, bx, by - 16 * ui);
  octx.font = `${11 * ui}px ${MONO}`; octx.fillStyle = rgba(col, 0.8);
  octx.fillText(state === "ok" ? `IDENTITY CONFIRMED · ${(matchSim * 100).toFixed(0)}%` : state === "denied" ? "NOT A LIVE FACE" : `LIVENESS ${(realEma * 100).toFixed(0)}%`, bx, by + bh + 20 * ui);

  if (!enrolling && routine) {
    if (state === "ok") setBanner(`WELCOME BACK, ${matchName.split(/\s+/)[0].toUpperCase()}`, "ok");
    else if (state === "denied") setBanner("ACCESS DENIED", "bad");
    else if (state === "unknown") setBanner("IDENTITY UNKNOWN", "warn");
    else if (state === "none") setBanner("ADD YOUR FACE TO ENABLE FACE ID", "warn");
    else setBanner("ANALYSING");
  }
  paintFaceReadout(f, state);
}

const readout = h("div", { class: "card" });
let lastReadout = 0;
function paintFaceReadout(f: VFace | null, state: FaceState) {
  const t = performance.now();
  if (t - lastReadout < 300) return;
  lastReadout = t;
  const mood = f?.emotion || "—";
  readout.replaceChildren(h("h3", {}, "SUBJECT"),
    h("div", { class: "kv" },
      h("span", {}, "STATUS"), h("span", {}, f ? ({ ok: "CONFIRMED", denied: "DENIED", unknown: "UNKNOWN", none: "NOT ENROLLED", scan: "ANALYSING" } as const)[state] : "NO FACE"),
      h("span", {}, "IDENTITY"), h("span", {}, state === "ok" ? matchName : "—"),
      h("span", {}, "MATCH"), h("span", {}, state === "ok" ? `${(matchSim * 100).toFixed(0)}%` : "—"),
      h("span", {}, "LIVENESS"), h("span", {}, f ? `${(realEma * 100).toFixed(0)}%` : "—"),
      h("span", {}, "MOOD"), h("span", {}, String(mood).toUpperCase()),
      h("span", {}, "VISION"), h("span", {}, `${detFps.toFixed(0)} FPS · ${visionBackend.toUpperCase() || "…"}`)));
}

function paintFacePanel() {
  const known = settings?.faces ?? [];
  const nameIn = h("input", { class: "hinput", value: settings?.profile_name || "", placeholder: "Name for this face", "aria-label": "Name for this face" }) as HTMLInputElement;
  right.replaceChildren(readout,
    h("div", { class: "card" }, h("h3", {}, h("span", {}, "FACE ID"), h("span", {}, `${known.length} SAVED`)),
      nameIn,
      h("button", { class: "hbtn-wide", onclick: () => startEnroll(nameIn.value) }, known.length ? "ADD ANOTHER FACE" : "ADD MY FACE"),
      h("div", { style: "margin-top:10px" }, ...known.map((k) => h("div", { class: "face-row" }, h("span", {}, k.name), h("button", { onclick: async () => {
        await loadSettings(); if (!settings) return;
        settings = await call<Settings>("save_settings", { settings: { ...settings, faces: settings.faces.filter((x) => x.name !== k.name) } });
        syncFaces();
        paintFacePanel();
      } }, "REMOVE")))),
      h("p", { class: "note", style: "margin-top:10px" }, "Only a numeric face signature is saved on this PC. No photos are stored. A photo held up to the camera is rejected.")));
}

// ───────────────────────── NETWORK RADAR ─────────────────────────
interface Device { ip: string; mac: string; name: string; kind: string; ports: number[]; latency_ms: number | null; is_gateway: boolean; is_me: boolean; private_mac: boolean }
interface Scan { local_ip: string; gateway: string | null; gateway_ms: number | null; internet_ms: number | null; devices: Device[]; took_ms: number }
let scan: Scan | null = null;
let scanning = false;
const blipSeen = new Map<string, number>();
const hash = (s: string) => { let x = 2166136261; for (const c of s) x = Math.imul(x ^ c.charCodeAt(0), 16777619); return ((x >>> 0) % 3600) / 3600; };
const ICON: Record<string, string> = { Router: "RT", "This PC": "ME", iPhone: "PH", iPad: "TB", "Android phone": "PH", "Phone or tablet": "PH", Computer: "PC", "Linux device": "LX", "Raspberry Pi": "PI", "Smart TV": "TV", "Google Cast device": "TV", Camera: "CM", "Smart home": "IO", Printer: "PR", Device: "··" };

async function runScan() {
  if (scanning) return;
  scanning = true; paintRadarPanels();
  setBanner("SCANNING NETWORK", "warn");
  try { scan = await call<Scan>("net_scan"); setBanner(`${scan?.devices.length ?? 0} DEVICES FOUND`); setTimeout(() => setBanner(""), 2500); }
  catch (e) { setBanner("SCAN FAILED", "bad"); log(`scan: ${String(e)}`); }
  scanning = false; paintRadarPanels();
}

function paintRadarPanels() {
  left.replaceChildren(vitalsBox); paintVitals();
  const devs = scan?.devices ?? [];
  right.replaceChildren(
    h("div", { class: "card" }, h("h3", {}, h("span", {}, "NETWORK RADAR"), h("span", {}, scanning ? "SCANNING…" : scan ? `${devs.length} DEVICES` : "IDLE")),
      h("div", { class: "kv" },
        h("span", {}, "THIS PC"), h("span", {}, scan?.local_ip ?? "—"),
        h("span", {}, "ROUTER"), h("span", {}, scan?.gateway ? `${scan.gateway}${scan.gateway_ms != null ? ` · ${scan.gateway_ms} ms` : ""}` : "—"),
        h("span", {}, "INTERNET"), h("span", {}, scan?.internet_ms != null ? `${scan.internet_ms} ms` : "—")),
      h("button", { class: "hbtn-wide", style: "margin-top:12px", disabled: scanning || undefined, onclick: () => void runScan() }, scanning ? "SCANNING…" : scan ? "SCAN AGAIN" : "SCAN NETWORK")),
    h("div", { class: "card fill" }, h("h3", {}, "DEVICES"),
      devs.length ? h("div", { class: "list" }, ...devs.map((d, i) => h("div", { class: "dev" + (d.is_gateway ? " gw" : "") + (d.is_me ? " me" : ""), style: `animation-delay:${i * 40}ms` },
        h("span", { class: "ic" }, ICON[d.kind] ?? "··"),
        h("span", {}, h("b", {}, d.name || d.kind), h("small", {}, `${d.ip}${d.name ? " · " + d.kind : ""}`),
          d.ports.length ? h("span", { class: "tagrow" }, ...d.ports.map((p) => h("i", {}, String(p)))) : null),
        h("em", {}, d.latency_ms != null ? `${d.latency_ms} ms` : ""))))
        : h("p", { class: "note" }, scanning ? "Listening for devices…" : "Press scan, or say “scan my network”.")));
}

function stepRadar(now: number) {
  const g = rctx;
  const side = (left.getBoundingClientRect().width + 28 * ui) * 2 + 40 * ui; // leave room for both panels
  const cx = W / 2, cy = H / 2 + 6 * ui, R = Math.min(W - side, H - 90 * ui) / 2;
  g.clearRect(0, 0, W, H);
  if (R < 60) return;
  const red = "255,77,46", amber = "255,140,60";
  g.lineWidth = 1;
  for (let i = 1; i <= 4; i++) { g.beginPath(); g.arc(cx, cy, (R * i) / 4, 0, Math.PI * 2); g.strokeStyle = rgba(red, i === 4 ? 0.55 : 0.2); g.stroke(); }
  for (let a = 0; a < 12; a++) { const t = (a / 12) * Math.PI * 2; g.beginPath(); g.moveTo(cx + Math.cos(t) * R * 0.08, cy + Math.sin(t) * R * 0.08); g.lineTo(cx + Math.cos(t) * R, cy + Math.sin(t) * R); g.strokeStyle = rgba(red, 0.1); g.stroke(); }
  for (let t = 0; t < 72; t++) { const a = (t / 72) * Math.PI * 2, l = (t % 6 ? 6 : 14) * ui; g.beginPath(); g.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); g.lineTo(cx + Math.cos(a) * (R + l), cy + Math.sin(a) * (R + l)); g.strokeStyle = rgba(red, 0.5); g.stroke(); }
  const sweep = ((now / (scanning ? 1400 : 3600)) % 1) * Math.PI * 2;
  const cone = g.createConicGradient(sweep - 0.8, cx, cy);
  cone.addColorStop(0, rgba(red, 0)); cone.addColorStop(0.127, rgba(red, 0.28)); cone.addColorStop(0.128, rgba(red, 0)); cone.addColorStop(1, rgba(red, 0));
  g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, sweep - 0.8, sweep); g.closePath(); g.fillStyle = cone; g.fill();
  g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(sweep) * R, cy + Math.sin(sweep) * R); g.strokeStyle = rgba(amber, 0.95); g.lineWidth = 2; g.stroke();
  g.font = `600 ${10.5 * ui}px ${MONO}`;
  for (const d of scan?.devices ?? []) {
    const ang = d.is_gateway ? -Math.PI / 2 : hash(d.ip) * Math.PI * 2;
    const rr = d.is_gateway ? 0.16 : d.is_me ? 0.32 : 0.42 + ((d.latency_ms ?? 30) / 80) * 0.5 + hash(d.mac + d.ip) * 0.12;
    const r = Math.min(0.95, rr) * R;
    const x = cx + Math.cos(ang) * r, y = cy + Math.sin(ang) * r;
    const diff = ((sweep - ((ang + Math.PI * 2) % (Math.PI * 2))) + Math.PI * 4) % (Math.PI * 2);
    if (diff < 0.08) blipSeen.set(d.ip, now);
    const glow = Math.max(0, 1 - (now - (blipSeen.get(d.ip) ?? 0)) / 2600);
    const col = d.is_me ? "255,230,200" : d.is_gateway ? amber : red;
    g.beginPath(); g.arc(x, y, (4 + glow * 4) * ui, 0, Math.PI * 2); g.fillStyle = rgba(col, 0.45 + glow * 0.55); g.fill();
    if (glow > 0) { g.beginPath(); g.arc(x, y, (10 + (1 - glow) * 18) * ui, 0, Math.PI * 2); g.strokeStyle = rgba(col, glow * 0.6); g.lineWidth = 1; g.stroke(); }
    g.fillStyle = rgba(col, 0.55 + glow * 0.45);
    g.fillText(d.is_me ? "YOU" : d.is_gateway ? "ROUTER" : (d.name || d.kind).slice(0, 16).toUpperCase(), x + 10 * ui, y - 6 * ui);
  }
  g.beginPath(); g.arc(cx, cy, 5 * ui, 0, Math.PI * 2); g.fillStyle = rgba(amber, 1); g.fill();
  g.fillStyle = rgba(red, 0.75); g.font = `600 ${11 * ui}px ${MONO}`;
  g.fillText(scanning ? "SWEEPING 254 ADDRESSES" : scan ? `${scan.devices.length} CONTACTS · LAN ${scan.local_ip.replace(/\.\d+$/, ".0/24")}` : "STANDBY", cx - R, cy + R + 30 * ui);
}

// ───────────────────────── JARVIS ─────────────────────────
type JState = "idle" | "listening" | "thinking" | "speaking" | "follow" | "error";
interface HudEvent { state: JState; heard: string | null; reply: string | null; epoch: number }
interface Photo { title: string; thumb: string; page: string; full: string }
interface WallChange { query: string; photo: Photo; path: string }
let jState: JState = "idle", talking = false, voiceAmp = 0, mouth = 0;
const pointer: [number, number] = [0, 0];
holoRoot.addEventListener("pointermove", (e) => {
  const r = stage.getBoundingClientRect();
  pointer[0] = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
  pointer[1] = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
});
const convo: { epoch: number; heard: string | null; reply: string | null }[] = [];
const STATE_COL: Record<JState, string> = { idle: "", listening: "64,255,160", thinking: "255,176,64", speaking: "", follow: "64,255,160", error: "255,77,46" };

function onHud(e: HudEvent) {
  jState = e.state;
  if (e.heard || e.reply) {
    let row = convo.find((c) => c.epoch === e.epoch && (!e.heard || !c.heard || c.heard === e.heard));
    if (!row) { row = { epoch: e.epoch, heard: null, reply: null }; convo.push(row); if (convo.length > 40) convo.shift(); }
    if (e.heard) row.heard = e.heard;
    if (e.reply) row.reply = e.reply;
    paintConvo();
  }
  paintJState();
}

function paintJState() {
  if (mode !== "jarvis") return;
  const hk = (settings?.assistant_hotkey || "shift+F5").replace(/\b\w/g, (c) => c.toUpperCase());
  const wake = settings?.wake_enabled ? `say “${cap(settings.wake_phrase || "hey jarvis")}” or ` : "";
  const text = talking || jState === "speaking" ? "SPEAKING" : jState === "listening" ? "LISTENING" : jState === "thinking" ? "THINKING" : jState === "follow" ? "STILL LISTENING" : jState === "error" ? "COULDN'T DO THAT" : "STANDING BY";
  jstate.replaceChildren(h("b", {}, text), h("span", {}, jState === "idle" && !talking ? `${wake}press ${hk}` : ""));
  jstate.dataset.state = talking ? "speaking" : jState;
}
const cap = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

const convoList = h("div", { class: "jconvo" });
function paintConvo() {
  if (!convoList.isConnected) return;
  const rows = convo.slice(-14);
  convoList.replaceChildren(...(rows.length ? rows.flatMap((r) => [
    r.heard ? h("div", { class: "jmsg jm-you" }, h("small", {}, "YOU"), r.heard) : null,
    r.reply ? h("div", { class: "jmsg jm-jv" }, h("small", {}, (settings?.assistant_name || "Jarvis").toUpperCase()), r.reply) : null,
  ].filter(Boolean) as HTMLElement[]) : [h("p", { class: "note" }, "Nothing yet. Ask something below, or talk to me.")]));
  convoList.scrollTop = convoList.scrollHeight;
}

let wall: WallChange | null = null, wallBusy = "", wallErr = "";
const wallCard = h("div", { class: "card wallcard" });
async function wallDo(cmd: string, args?: Record<string, unknown>, label = "SEARCHING") {
  if (wallBusy) return;
  wallBusy = label; wallErr = ""; paintWall();
  try {
    const r = await call<WallChange | null>(cmd, args);
    if (cmd === "wallpaper_undo") wall = null; else if (r) wall = r;
  } catch (e) { wallErr = String(e).replace(/^Error: /, ""); }
  wallBusy = ""; paintWall();
}
function paintWall() {
  if (!wallCard.isConnected) return;
  const input = h("input", { class: "hinput", placeholder: "Beach at sunset, snowy mountains…", "aria-label": "Describe a wallpaper", value: "" }) as HTMLInputElement;
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && input.value.trim()) void wallDo("wallpaper_set", { query: input.value.trim() }); });
  wallCard.replaceChildren(...[
    h("h3", {}, h("span", {}, "WALLPAPER"), h("span", {}, wallBusy || (wall ? wall.query.toUpperCase().slice(0, 18) : "VOICE"))),
    wall ? h("div", { class: "wthumb", title: wall.photo.title }, h("img", { src: wall.photo.thumb, alt: wall.photo.title }), h("span", {}, wall.photo.title)) : null,
    wallErr ? h("p", { class: "note bad" }, wallErr) : !wall ? h("p", { class: "note" }, "Say “change my wallpaper to a beach photo”, then “not that one” for another.") : null,
    input,
    h("div", { class: "wbtns" },
      h("button", { class: "hbtn-wide", disabled: !!wallBusy || undefined, onclick: () => input.value.trim() ? void wallDo("wallpaper_set", { query: input.value.trim() }) : void wallDo("wallpaper_next", undefined, "FINDING") }, input.value ? "SET" : wall ? "ANOTHER" : "SURPRISE ME"),
      wall ? h("button", { class: "hbtn-wide ghost", disabled: !!wallBusy || undefined, onclick: () => void wallDo("wallpaper_undo", undefined, "RESTORING") }, "PUT BACK") : null),
  ].filter(Boolean) as HTMLElement[]);
  input.addEventListener("input", () => { const b = wallCard.querySelector(".wbtns .hbtn-wide"); if (b) b.textContent = input.value.trim() ? "SET" : wall ? "ANOTHER" : "SURPRISE ME"; });
}

function paintJarvisPanels() {
  left.replaceChildren(wallCard, vitalsBox); paintWall(); paintVitals();
  const ask = h("input", { class: "hinput", placeholder: `Ask ${settings?.assistant_name || "Jarvis"} anything…`, "aria-label": "Ask a question" }) as HTMLInputElement;
  ask.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !ask.value.trim()) return;
    void call("assistant_ask", { text: ask.value.trim() }).catch(() => {});
    ask.value = "";
  });
  right.replaceChildren(h("div", { class: "card fill" }, h("h3", {}, h("span", {}, "CONVERSATION"), h("span", {}, convo.length ? `${convo.length}` : "")), convoList), h("div", { class: "card" }, ask));
  paintConvo(); paintJState();
}

function stepJarvis(now: number) {
  if (!head || !renderer) return;
  // fit the face and its rings between the side panels
  const avail = W - 2 * (left.offsetWidth ? left.offsetWidth + 44 * ui : 24 * ui);
  const base = Math.max(60, Math.min((avail / 2 - 34 * ui) / 2.14, (H / 2 - 40 * ui) / 2.14));
  voiceAmp *= 0.9;
  const speaking = talking;
  const syll = 0.5 + 0.5 * Math.sin(now / 62) * Math.sin(now / 31 + 1.3);
  const target = speaking ? 0.12 + 0.75 * Math.max(voiceAmp * 0.9, syll * 0.7) : 0;
  mouth += (target - mouth) * (target > mouth ? 0.45 : 0.25);
  if (target === 0 && mouth < 0.015) mouth = 0;
  const glow = 0.85 + (speaking ? 0.35 * syll : 0) + (jState === "listening" ? 0.25 : 0);
  head.group.position.set(0, base * 0.18, 0);
  head.group.scale.setScalar(base);
  head.update(now, mouth, pointer, glow);
  renderer.render(scene, cam3);

  // the ring "orb" around the face
  const g = octx;
  g.clearRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2 + base * 0.02, R = base * 1.62;
  const sc = (STATE_COL[speaking ? "speaking" : jState] || accent);
  const spin = now / (jState === "thinking" ? 700 : 2600);
  g.lineWidth = 1;
  g.beginPath(); g.arc(cx, cy, R * 1.22, 0, Math.PI * 2); g.strokeStyle = rgba(accent, 0.12); g.stroke();
  for (let i = 0; i < 120; i++) {
    const a = (i / 120) * Math.PI * 2 + spin * 0.1, l = i % 10 ? 5 : 12;
    g.beginPath(); g.moveTo(cx + Math.cos(a) * R * 1.12, cy + Math.sin(a) * R * 1.12); g.lineTo(cx + Math.cos(a) * (R * 1.12 + l * ui), cy + Math.sin(a) * (R * 1.12 + l * ui));
    g.strokeStyle = rgba(accent, i % 10 ? 0.25 : 0.6); g.stroke();
  }
  const arcs: [number, number, number, string, number][] = [[R, 0, 1.3, sc, 3], [R, Math.PI, 0.8, "255,140,60", 3], [R * 1.05, spin * -1.4, 2.2, accent, 1.5], [R * 0.97, spin * 0.9 + 2, 0.5, "255,140,60", 2]];
  for (const [r, a0, len, col, w] of arcs) {
    const a = a0 + spin;
    g.beginPath(); g.arc(cx, cy, r, a, a + len); g.strokeStyle = rgba(col, 0.85); g.lineWidth = w * ui;
    g.stroke();
  }
  // voice bars when it talks or listens
  const lvl = speaking ? 0.4 + mouth : jState === "listening" || jState === "follow" ? 0.25 + 0.15 * Math.sin(now / 120) : 0;
  if (lvl > 0.01) {
    g.lineWidth = 2 * ui; g.strokeStyle = rgba(sc, 0.7);
    g.beginPath();
    for (let i = 0; i < 90; i++) {
      const a = (i / 90) * Math.PI * 2;
      const n = 0.5 + 0.5 * Math.sin(a * 7 + now / 90) * Math.sin(a * 3 - now / 140);
      const l = (4 + n * 22 * lvl) * ui;
      g.moveTo(cx + Math.cos(a) * R * 1.32, cy + Math.sin(a) * R * 1.32);
      g.lineTo(cx + Math.cos(a) * (R * 1.32 + l), cy + Math.sin(a) * (R * 1.32 + l));
    }
    g.stroke();
  }
  g.lineWidth = 1;
}

// ───────────────────────── modes ─────────────────────────
async function setMode(m: Mode) {
  mode = m;
  holo.dataset.mode = m;
  if (m !== "world") world.hide();
  if (m !== "command") command.hide();
  if (m !== "minds") minds.hide();
  if (m !== "workshop") workshop.hide();
  if (m !== "vision") sight.hide();
  if (head) head.group.visible = m === "jarvis";
  holograms.forEach((hg, i) => (hg.group.visible = m === "desk" && i === current));
  holoRoot.querySelectorAll<HTMLButtonElement>(".htabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === m)));
  setBanner(""); octx.clearRect(0, 0, W, H); hctx.clearRect(0, 0, W, H);
  left.replaceChildren(); right.replaceChildren(); guide.replaceChildren();
  latest = null; tracks.length = 0; faceFrames = 0; faceBox.init = false;
  if (m === "world") {
    stopCamera();
    world.show();
    return;
  }
  if (XMODES.includes(m)) {
    stopCamera();
    if (m === "command") void command.show();
    else if (m === "minds") minds.show();
    else if (m === "workshop") workshop.show();
    else sight.show();
    return;
  }
  if (m === "jarvis") {
    stopCamera();
    initThree();
    if (head) head.group.visible = true;
    paintJarvisPanels();
    return;
  }
  if (m === "radar") {
    stopCamera();
    paintRadarPanels();
    if (!scan && !scanning) void runScan();
    return;
  }
  if (m === "desk") {
    initThree();
    left.replaceChildren(); // the System window shows the vitals here, and the room goes to windows
    // the dock along the bottom replaces the gesture hints (they're in the Gestures panel)
  } else {
    paintFacePanel();
    left.replaceChildren(h("div", { class: "card" }, h("h3", {}, "FACE ID"), h("p", { class: "note" }, "Recognises saved faces and checks the face is real, not a photo or a screen. Everything runs on this PC.")));
  }
  const kind = m === "desk" ? "hand" : "face";
  if (!loaded[kind]) setBanner(kind === "hand" ? "LOADING HAND TRACKING" : "LOADING FACE ID", "warn");
  if (kind === "face") syncFaces();
  const [ok] = await Promise.all([startCamera(), ensureModels(kind)]);
  if (!ok) return;
  if (banner.textContent?.startsWith("LOADING")) setBanner("");
  void detectLoop();
  // get the other mode's models ready in the background, so switching is instant
  // with a real graphics card, get the other mode's models ready too so switching is instant
  // (on the processor that would stall tracking for several seconds, so skip it there)
  setTimeout(() => { if (visionBackend === "webgl") void ensureModels(kind === "hand" ? "face" : "hand"); }, 2500);
}

holoRoot.querySelectorAll<HTMLButtonElement>(".htabs button").forEach((b) => (b.onclick = () => void setMode(b.dataset.tab as Mode)));

function frame(now: number) {
  // without a GPU, 30 frames a second is plenty and halves the work
  const due = !softGpu || now - lastFrame >= 31;
  if (due) lastFrame = now;
  if (!document.hidden && due) {
    if (!active) { /* hidden */ }
    else if (mode === "jarvis") stepJarvis(now);
    else if (mode === "world") world.step(now);
    else if (mode === "command") command.step(now);
    else if (mode === "workshop") workshop.step();
    else if (mode === "vision") sight.step(now);
    else if (mode === "desk" && renderer) stepDesk(now);
    else if (mode === "face") stepFace(now);
    else if (mode === "radar") stepRadar(now);
  }
  requestAnimationFrame(frame);
}

/** Called by the main window when the Jarvis view opens. */
let warnedGpu = false;
export function showHolo(m: string = mode) {
  active = true;
  if (softGpu && !warnedGpu) {
    warnedGpu = true;
    setTimeout(() => { setBanner("NO GPU DRIVER · LOW-POWER MODE", "warn"); setTimeout(() => { if (banner.textContent?.startsWith("NO GPU")) setBanner(""); }, 6000); }, 800);
  }
  requestAnimationFrame(resize);
  if (settings?.assistant_name) $("name").textContent = settings.assistant_name.toUpperCase();
  if (m === "face-enroll") { void setMode("face").then(() => setTimeout(() => startEnroll(), 900)); return; }
  if (!booted) boot3();
  void setMode((["jarvis", "command", "minds", "workshop", "vision", "world", "desk", "face", "radar"].includes(m) ? m : "jarvis") as Mode);
}
export function hideHolo() {
  active = false;
  world.hide();
  command.hide(); minds.hide(); workshop.hide(); sight.hide();
  stopCamera();
  if (fullscreen) void toggleFullscreen(false);
}

const world = createWorld({
  stage, left, right, soft: softGpu, log,
  banner: (t) => { setBanner(t, "warn"); setTimeout(() => { if (banner.textContent === t) setBanner(""); }, 2500); },
});
new ResizeObserver(() => world.resize()).observe(stage);
const openMinds = (modeId: string, prompt: string, context?: string) => { void setMode("minds").then(() => minds.run(modeId, prompt, context)); };
const command = createCommand({ root: stage, log, openMinds, toast: (n) => showToast(n) });
const minds = createMinds({ root: stage, log });
const workshop = createWorkshop({ root: stage, soft: softGpu, log, openMinds });
const sight = createSight({ root: stage, soft: softGpu, log, openMinds });

// ── startup sequence (once per launch) ──
let booted = false;
function boot3() {
  booted = true;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || sessionStorage.getItem("murmur-booted")) return;
  sessionStorage.setItem("murmur-booted", "1");
  const name = (settings?.assistant_name || "Jarvis").toUpperCase();
  const lines = ["CORE SYSTEMS", "VOICE INTERFACE", "VISION MODULES", "MISSION MEMORY", "WORKSHOP", "GLOBAL SENSORS", "SECURITY PROTOCOLS"];
  const el = h("div", { class: "boot", role: "status", "aria-label": `${name} starting` },
    h("div", { class: "boot-ring" }, h("i"), h("i"), h("i")),
    h("div", { class: "boot-name" }, name),
    h("div", { class: "boot-lines" }, ...lines.map((l, i) => h("div", { style: `animation-delay:${0.25 + i * 0.18}s` }, h("span", {}, l), h("b", {}, "ONLINE")))),
    h("div", { class: "boot-bar" }, h("i")));
  const end = () => { el.classList.add("out"); setTimeout(() => el.remove(), 500); };
  el.addEventListener("click", end);
  holo.append(el);
  setTimeout(end, 2600);
}

// ── floating notifications and what-you're-doing chip ──
interface Notice { title: string; body: string; level: string; t: number }
const toasts = $("toasts");
void on<Notice>("notify", (n) => showToast(n));
function showToast(n: Notice) {
  if (!active) return;
  const t = h("div", { class: `toast lvl-${n.level}` }, h("b", {}, n.title), h("span", {}, n.body));
  toasts.prepend(t);
  while (toasts.children.length > 4) toasts.lastElementChild?.remove();
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 400); }, 6000);
}
const CTX_LABEL: Record<string, string> = { coding: "CODING", browsing: "BROWSING", gaming: "GAMING", media: "MEDIA", meeting: "MEETING", writing: "WRITING", design: "DESIGNING", chat: "CHATTING", files: "FILES", other: "" };
void on<{ app: string; kind: string; idle_s: number }>("context", (c) => {
  const label = c.idle_s > 300 ? "AWAY" : CTX_LABEL[c.kind] ?? "";
  const chip = $("ctx");
  chip.textContent = label ? `● ${label}` : "";
  chip.title = c.app ? `In front: ${c.app}` : "";
  holo.dataset.ctx = c.idle_s > 300 ? "away" : c.kind;
});

// ── view clarity (how clearly the camera shows through) and trail switch, both hand-operable ──
const clarityBar = h("div", { class: "hclarity", "data-slider": "1", role: "slider", "aria-label": "Camera clarity", tabindex: "0", "aria-valuemin": "0", "aria-valuemax": "100" }, h("span", {}, "CLARITY"), h("div", { class: "hcl-track" }, h("i")), h("b"));
const trailBtn = h("button", { class: "htrail", "data-hand": "1", "aria-pressed": String(trailsOn), onclick: () => { trailsOn = !trailsOn; localStorage.setItem("murmur-desk-trails", trailsOn ? "on" : "off"); trailBtn.setAttribute("aria-pressed", String(trailsOn)); trailBtn.textContent = trailsOn ? "TRAILS ON" : "TRAILS OFF"; } }, trailsOn ? "TRAILS ON" : "TRAILS OFF");
stage.append(h("div", { class: "hview" }, clarityBar, trailBtn));
function setClarity(v: number) {
  v = Math.max(0, Math.min(1, v));
  holo.style.setProperty("--clarity", v.toFixed(2));
  (clarityBar.querySelector("i") as HTMLElement).style.width = `${v * 100}%`;
  (clarityBar.querySelector("b") as HTMLElement).textContent = `${Math.round(v * 100)}%`;
  clarityBar.setAttribute("aria-valuenow", String(Math.round(v * 100)));
  localStorage.setItem("murmur-desk-clarity", String(v));
}
setClarity(Number(localStorage.getItem("murmur-desk-clarity") ?? "0.85"));
clarityBar.addEventListener("hand-slide", (e) => setClarity((e as CustomEvent<{ f: number }>).detail.f));
clarityBar.addEventListener("pointerdown", (e) => {
  const tr = clarityBar.querySelector(".hcl-track")!.getBoundingClientRect();
  const move = (ev: PointerEvent) => setClarity((ev.clientX - tr.left) / tr.width);
  move(e); clarityBar.setPointerCapture(e.pointerId);
  clarityBar.onpointermove = (ev) => { if (ev.buttons) move(ev); };
});
clarityBar.addEventListener("keydown", (e) => { const v = Number(localStorage.getItem("murmur-desk-clarity") ?? "0.85"); if (e.key === "ArrowRight") setClarity(v + 0.05); if (e.key === "ArrowLeft") setClarity(v - 0.05); });

initPanels({
  showModel: () => showModelHologram(),
  stage,
  leftInset: () => (left.offsetWidth ? left.offsetLeft + left.offsetWidth : 0),
  getStats: () => stats,
  home: TZ[Intl.DateTimeFormat().resolvedOptions().timeZone] ?? null,
  log,
  announce: (text) => void call("assistant_announce", { text }).catch(() => {}),
  onTab: (t) => void setMode(t as Mode),
});
export { openPanel };
// Browser test builds only: lets the tests feed in a fake hand.
if (!inTauri) (window as unknown as { __holoHands: unknown }).__holoHands = {
  handStep, stage,
  /** Feed hands as if the camera saw them (keypoints in a 384×216 detection frame). */
  inject: (hands: { score: number; keypoints: [number, number, number][] }[]) => { testFeed = true; det.width = 384; det.height = 216; latest = { hands, faces: [] }; latestAt = performance.now(); },
};

async function boot() {
  log(`graphics: ${gpuName}${softGpu ? " (software, low-power mode)" : ""}`);
  await loadSettings();
  if (settings?.assistant_name) $("name").textContent = settings.assistant_name.toUpperCase();
  void pollStats();
  await on("netscan-start", () => { scanning = true; if (mode === "radar") paintRadarPanels(); });
  await on<Scan>("netscan", (s) => { scan = s; scanning = false; if (mode === "radar") paintRadarPanels(); });
  await on<Settings>("settings-changed", (s) => { settings = s; syncFaces(); accent = notchAccent(s.theme); head?.setColor(accent); $("name").textContent = (s.assistant_name || "Jarvis").toUpperCase(); });
  await on<HudEvent>("hud", onHud);
  await on<boolean>("talking", (b) => { talking = b; if (b) jState = "speaking"; paintJState(); });
  await on("voice-word", () => { voiceAmp = 1; });
  await on("stop-speaking", () => { talking = false; paintJState(); });
  await on<string>("world-focus", (name) => { const go = () => world.focus(name); if (mode === "world") go(); else { void setMode("world"); setTimeout(go, 300); } });
  await on<string>("holo-panel", (id) => { const go = () => openPanel(id); if (mode === "desk") go(); else setTimeout(go, 400); });
  await on<string>("holo-play", (q) => { const go = () => playOnDesk(q); if (mode === "desk") go(); else setTimeout(go, 400); });
  await on<WallChange | null>("wallpaper", (c) => { wall = c ?? null; wallErr = ""; paintWall(); });
  requestAnimationFrame(frame);
}
void boot();
