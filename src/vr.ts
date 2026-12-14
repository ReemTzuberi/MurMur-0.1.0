// Holo Globe in VR. Served by Murmur over the home network (see vr.rs) and opened in a
// headset's browser. WebXR with hand tracking: pinch to spin, two hands to resize, poke to
// pick; controllers work too. The same globe as the desktop World view.
import "./vr.css";
import * as THREE from "three";
import { XRHandModelFactory } from "three/examples/jsm/webxr/XRHandModelFactory.js";
import { Globe, closeupBox, countryAt, countryInText, EVENT_STYLE, eventGroup, ll, toLatLon, type Country, type Feed, type News, type Plane } from "./worldglobe";

const $ = (id: string) => document.getElementById(id)!;
const canvas = $("scene") as HTMLCanvasElement;
const codeIn = $("code") as HTMLInputElement, status = $("status"), enterBtn = $("enter") as HTMLButtonElement;

let code = (location.hash.slice(1) || sessionStorage.getItem("murmur-vr-code") || "").toUpperCase();
codeIn.value = code;
const api = async <T>(path: string, q: Record<string, string | number | boolean> = {}): Promise<T> => {
  const u = new URLSearchParams({ k: code, ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, String(v)])) });
  const r = await fetch(`/api/${path}?${u}`);
  if (r.status === 403) throw new Error("That code doesn't match the one in Murmur.");
  if (!r.ok) throw new Error(await r.text());
  return r.json() as Promise<T>;
};

// ───────── scene ─────────
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType("local-floor");
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x01040a);
const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 200);
camera.position.set(0, 1.4, 0.35);
scene.add(new THREE.HemisphereLight(0xbfe4ff, 0x060a12, 1));
{
  const sp: number[] = [];
  for (let i = 0; i < 2500; i++) { const v = new THREE.Vector3().randomDirection().multiplyScalar(40 + Math.random() * 30); sp.push(v.x, v.y, v.z); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xcfe8ff, size: 1.5, sizeAttenuation: false })));
  // a faint floor ring so the room has a sense of ground
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.2, 1.24, 96), new THREE.MeshBasicMaterial({ color: 0x5ad8ff, transparent: true, opacity: 0.25, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.002; scene.add(ring);
}

// The globe sits in a holder we can turn and scale; the globe itself keeps Earth coordinates.
const holder = new THREE.Group();
holder.position.set(0, 1.25, -0.6);
holder.scale.setScalar(0.28);
scene.add(holder);
const globe = new Globe({ texSize: 4096 });
holder.add(globe.group);
holder.rotation.y = -1.2;

// ───────── floating panels (canvas textures) ─────────
function panel(w: number, hgt: number, px = 900) {
  const c = document.createElement("canvas"); c.width = px; c.height = Math.round(px * hgt / w);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, hgt), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  return { c, g: c.getContext("2d")!, tex, mesh, w, h: hgt };
}
const info = panel(0.46, 0.34);
info.mesh.position.set(0.52, 1.3, -0.5); info.mesh.rotation.y = -0.45; scene.add(info.mesh);
const legend = panel(0.3, 0.36, 600);
legend.mesh.position.set(-0.5, 1.28, -0.5); legend.mesh.rotation.y = 0.45; scene.add(legend.mesh);
const ticker = panel(0.9, 0.07, 1400);
ticker.mesh.position.set(0, 0.86, -0.55); ticker.mesh.rotation.x = -0.35; scene.add(ticker.mesh);

function frame(g: CanvasRenderingContext2D, W: number, H: number) {
  g.clearRect(0, 0, W, H);
  g.fillStyle = "rgba(3,10,20,.88)"; g.strokeStyle = "rgba(90,216,255,.6)"; g.lineWidth = 3;
  g.beginPath(); g.roundRect(2, 2, W - 4, H - 4, 18); g.fill(); g.stroke();
}
function wrap(g: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, lineH: number, maxLines: number) {
  const words = text.split(" "); let line = "", n = 0;
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (g.measureText(t).width > maxW && line) { g.fillText(line, x, y + n * lineH); n++; line = w; if (n >= maxLines) return n; }
    else line = t;
  }
  if (line && n < maxLines) { g.fillText(line, x, y + n * lineH); n++; }
  return n;
}
const MONO = "600 26px Consolas, monospace";
function paintInfo() {
  const { g, c } = info; const W = c.width, H = c.height;
  frame(g, W, H);
  g.fillStyle = "#5ad8ff"; g.font = MONO; g.fillText(sel.kind.toUpperCase(), 36, 54);
  g.fillStyle = "#f2fbff"; g.font = "600 40px system-ui, sans-serif";
  let y = 108 + wrap(g, sel.title, 36, 108, W - 72, 48, 2) * 48;
  g.fillStyle = "rgba(200,235,255,.8)"; g.font = "28px system-ui, sans-serif";
  for (const line of sel.lines.slice(0, 9)) { y += wrap(g, line, 36, y, W - 72, 36, 2) * 36 + 10; if (y > H - 40) break; }
  info.tex.needsUpdate = true;
}
const LAYERS = ["planes", "quakes", "volcanoes", "wildfires", "severeStorms", "floods", "incidents"];
const on: Record<string, boolean> = Object.fromEntries(LAYERS.map((l) => [l, true]));
const counts: Record<string, number> = {};
function paintLegend(hot = -1) {
  const { g, c } = legend; const W = c.width, H = c.height;
  frame(g, W, H);
  g.font = "600 24px Consolas, monospace"; g.fillStyle = "#5ad8ff"; g.fillText("LIVE LAYERS", 30, 50);
  LAYERS.forEach((l, i) => {
    const y = 90 + i * 62;
    const st = l === "planes" ? { label: "Planes", color: "#ffe08a" } : EVENT_STYLE[l];
    if (i === hot) { g.fillStyle = "rgba(255,176,64,.2)"; g.fillRect(14, y - 6, W - 28, 54); }
    g.fillStyle = on[l] ? st.color : "rgba(255,255,255,.15)"; g.beginPath(); g.arc(44, y + 21, 12, 0, Math.PI * 2); g.fill();
    g.fillStyle = on[l] ? "#eaf8ff" : "rgba(234,248,255,.4)"; g.font = "30px system-ui, sans-serif"; g.fillText(st.label, 72, y + 31);
    g.fillStyle = "#5ad8ff"; g.font = "24px Consolas, monospace"; const n = String(counts[l] ?? 0); g.fillText(n, W - 30 - g.measureText(n).width, y + 30);
  });
  legend.tex.needsUpdate = true;
}
let tickIdx = 0;
function paintTicker() {
  const { g, c } = ticker; const W = c.width, H = c.height;
  frame(g, W, H);
  const inc = feed?.incidents ?? [];
  g.font = "600 30px Consolas, monospace"; g.fillStyle = "#ff4fa3"; g.fillText("● LIVE", 28, H / 2 + 11);
  g.font = "34px system-ui, sans-serif"; g.fillStyle = "#eaf8ff";
  const t = inc.length ? inc[tickIdx % inc.length].title : "Loading the latest headlines…";
  g.fillText(t.length > 70 ? t.slice(0, 68) + "…" : t, 170, H / 2 + 12);
  ticker.tex.needsUpdate = true;
}
setInterval(() => { tickIdx++; paintTicker(); }, 6000);

// ───────── data ─────────
let feed: Feed | null = null;
let planes: Plane[] = [];
interface Marker { layer: string; title: string; lat: number; lon: number; lines: string[] }
const markers: Marker[] = [];
let sel: { kind: string; title: string; lines: string[] } = { kind: "Holo Globe", title: "Pinch the globe to spin it", lines: ["Poke a country to see its news.", "Poke a glowing marker for details.", "Pinch with both hands and pull to resize."] };

async function loadFeed() {
  feed = await api<Feed>("world");
  markers.length = 0;
  const groups = new Map<string, Marker[]>();
  const push = (m: Marker) => { markers.push(m); if (!groups.has(m.layer)) groups.set(m.layer, []); groups.get(m.layer)!.push(m); };
  for (const q of feed.quakes) push({ layer: "quakes", title: `M${q.mag.toFixed(1)} earthquake`, lat: q.lat, lon: q.lon, lines: [q.place, `Depth ${q.depth_km.toFixed(0)} km`] });
  for (const e of feed.events) { const g = eventGroup(e.kind); if (LAYERS.includes(g)) push({ layer: g, title: e.title, lat: e.lat, lon: e.lon, lines: [EVENT_STYLE[g].label, e.date.slice(0, 10)] }); }
  for (const n of feed.incidents) { const c = countryInText(n.title); if (c) push({ layer: "incidents", title: n.title, lat: c.c[0] + (Math.random() - 0.5), lon: c.c[1] + (Math.random() - 0.5), lines: [c.n, n.source] }); }
  for (const l of LAYERS) {
    if (l === "planes") continue;
    const list = groups.get(l) ?? [];
    counts[l] = list.length;
    globe.setDots(l, list.map((m) => ({ lat: m.lat, lon: m.lon, color: EVENT_STYLE[l].color, size: l === "quakes" ? 6 + Number(m.title.slice(1, 4)) * 3 : 9 })), on[l]);
  }
  globe.setPulses(feed.quakes.filter((q) => q.mag >= 5).map((q) => ({ lat: q.lat, lon: q.lon, color: EVENT_STYLE.quakes.color })));
  paintLegend(); paintTicker();
}
async function loadPlanes() {
  try { planes = await api<Plane[]>("planes", { lat: 0, lon: 0, global: 1 }); counts.planes = planes.length; globe.setPlanes(planes, 0.006, on.planes); paintLegend(); } catch { /* try again later */ }
}

// ───────── picking ─────────
function localLatLon(worldPoint: THREE.Vector3): [number, number] { return toLatLon(globe.group.worldToLocal(worldPoint.clone())); }
function nearestMarker(worldPoint: THREE.Vector3, reach: number): Marker | null {
  let best: Marker | null = null, bd = reach;
  for (const m of markers) {
    if (!on[m.layer]) continue;
    const d = globe.group.localToWorld(ll(m.lat, m.lon, 1.006)).distanceTo(worldPoint);
    if (d < bd) { bd = d; best = m; }
  }
  return best;
}
async function pickCountry(c: Country) {
  globe.select(c);
  sel = { kind: c.cont, title: c.n, lines: ["Loading the latest news…"] };
  paintInfo();
  const box = closeupBox(c);
  globe.setCloseup(`/api/image?${new URLSearchParams({ k: code, s: String(box[0]), w: String(box[1]), n: String(box[2]), e: String(box[3]), px: "2048" })}`, box);
  try {
    const n = await api<News[]>("news", { q: c.n });
    sel = { kind: c.cont, title: c.n, lines: n.slice(0, 6).map((x) => `• ${x.title} (${x.source})`) };
  } catch { sel.lines = ["Couldn't load the news."]; }
  paintInfo();
}
function pickAt(worldPoint: THREE.Vector3, reach: number) {
  const m = nearestMarker(worldPoint, reach);
  if (m) { sel = { kind: EVENT_STYLE[m.layer]?.label ?? m.layer, title: m.title, lines: m.lines }; paintInfo(); return; }
  const [lat, lon] = localLatLon(worldPoint);
  const c = countryAt(lat, lon);
  if (c) void pickCountry(c);
}
function legendRowAt(worldPoint: THREE.Vector3): number {
  const p = legend.mesh.worldToLocal(worldPoint.clone());
  if (Math.abs(p.z) > 0.04 || Math.abs(p.x) > legend.w / 2 || Math.abs(p.y) > legend.h / 2) return -1;
  const py = (legend.h / 2 - p.y) / legend.h * legend.c.height;
  const row = Math.floor((py - 84) / 62);
  return row >= 0 && row < LAYERS.length ? row : -1;
}
function toggleLayer(row: number) {
  const l = LAYERS[row]; on[l] = !on[l]; globe.setVisible(l, on[l]); paintLegend(row);
}

// ───────── hands ─────────
const handFactory = new XRHandModelFactory();
interface HandState { pinch: boolean; grabbing: boolean; prevDir: THREE.Vector3 | null; tipInside: number; tipEnteredAt: number }
const hands = [0, 1].map((i) => {
  const hand = renderer.xr.getHand(i);
  hand.add(handFactory.createHandModel(hand, "spheres"));
  scene.add(hand);
  return { hand, st: { pinch: false, grabbing: false, prevDir: null, tipInside: 0, tipEnteredAt: 0 } as HandState };
});
const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), centre = new THREE.Vector3();
let twoHand: { d0: number; s0: number } | null = null;
function jointPos(hand: THREE.Group, name: string, out: THREE.Vector3): boolean {
  const j = (hand as unknown as { joints: Record<string, THREE.Object3D | undefined> }).joints?.[name];
  if (!j || !j.visible) return false;
  j.getWorldPosition(out); return true;
}
function stepHands(now: number) {
  holder.getWorldPosition(centre);
  const radius = holder.scale.x * 1.0;
  const pinchPts: (THREE.Vector3 | null)[] = [];
  for (const { hand, st } of hands) {
    const tip = new THREE.Vector3(), thumb = new THREE.Vector3();
    if (!jointPos(hand, "index-finger-tip", tip) || !jointPos(hand, "thumb-tip", thumb)) { st.pinch = false; st.grabbing = false; pinchPts.push(null); continue; }
    const d = tip.distanceTo(thumb);
    const was = st.pinch;
    st.pinch = was ? d < 0.035 : d < 0.018;
    const mid = tip.clone().add(thumb).multiplyScalar(0.5);
    pinchPts.push(st.pinch ? mid : null);
    if (st.pinch && !was) {
      const row = legendRowAt(mid);
      if (row >= 0) { toggleLayer(row); st.grabbing = false; }
      else st.grabbing = mid.distanceTo(centre) < radius * 1.35;
      st.prevDir = mid.clone().sub(centre).normalize();
    }
    if (!st.pinch) st.grabbing = false;
    // one hand grabbing: turn the globe with the hand (not while both hands resize it)
    if (st.grabbing) {
      const dir = mid.clone().sub(centre).normalize();
      if (st.prevDir && !twoHand) holder.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(st.prevDir, dir));
      st.prevDir = dir;
    }
    // poke: fingertip dips into the globe briefly → pick what's there
    const inside = tip.distanceTo(centre) < radius * 1.01;
    if (inside && !st.tipInside) { st.tipInside = 1; st.tipEnteredAt = now; }
    if (!inside && st.tipInside) { st.tipInside = 0; if (now - st.tipEnteredAt < 700 && !st.pinch) pickAt(tip.clone().sub(centre).setLength(radius).add(centre), radius * 0.05); }
  }
  // two hands pinching on the globe → resize
  if (pinchPts[0] && pinchPts[1] && hands[0].st.grabbing && hands[1].st.grabbing) {
    const d = pinchPts[0].distanceTo(pinchPts[1]);
    if (!twoHand) twoHand = { d0: d, s0: holder.scale.x };
    holder.scale.setScalar(Math.max(0.12, Math.min(0.9, twoHand.s0 * d / Math.max(0.02, twoHand.d0))));
  } else twoHand = null;
}

// ───────── controllers (if no hand tracking) ─────────
const rayLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), new THREE.LineBasicMaterial({ color: 0x5ad8ff }));
const raycaster = new THREE.Raycaster();
[0, 1].forEach((i) => {
  const ctl = renderer.xr.getController(i);
  const line = rayLine.clone(); line.scale.z = 2; ctl.add(line);
  scene.add(ctl);
  let grab: { q: THREE.Quaternion; start: number; moved: number } | null = null;
  ctl.addEventListener("selectstart", () => { grab = { q: ctl.getWorldQuaternion(new THREE.Quaternion()), start: performance.now(), moved: 0 }; });
  ctl.addEventListener("selectend", () => {
    if (grab && grab.moved < 0.05 && performance.now() - grab.start < 500) {
      raycaster.setFromXRController(ctl);
      const hit = raycaster.intersectObject(globe.earth, false)[0];
      if (hit) pickAt(hit.point, holder.scale.x * 0.06);
      else { const lh = raycaster.intersectObject(legend.mesh, false)[0]; if (lh) { const r = legendRowAt(lh.point); if (r >= 0) toggleLayer(r); } }
    }
    grab = null;
  });
  ctl.userData.step = () => {
    if (!grab) return;
    const q = ctl.getWorldQuaternion(new THREE.Quaternion());
    const delta = q.clone().multiply(grab.q.clone().invert());
    grab.moved += 2 * Math.acos(Math.min(1, Math.abs(delta.w)));
    holder.quaternion.premultiply(delta);
    grab.q = q;
  };
});

// ───────── desktop preview (before entering VR) ─────────
let drag: { x: number; y: number } | null = null;
canvas.addEventListener("pointerdown", (e) => (drag = { x: e.clientX, y: e.clientY }));
canvas.addEventListener("pointermove", (e) => { if (!drag) return; holder.rotation.y += (e.clientX - drag.x) * 0.006; holder.rotation.x += (e.clientY - drag.y) * 0.006; drag = { x: e.clientX, y: e.clientY }; });
canvas.addEventListener("pointerup", () => (drag = null));
function resize() { renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }
addEventListener("resize", resize); resize();

renderer.setAnimationLoop((t) => {
  if (renderer.xr.isPresenting) {
    stepHands(t);
    scene.traverse((o) => o.userData.step?.());
  } else if (!drag) holder.rotation.y += 0.0012;
  const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  globe.update(cam.getWorldPosition(v1), t, renderer.xr.isPresenting ? 1.8 : renderer.getPixelRatio());
  void v2;
  renderer.render(scene, camera);
});

// ───────── gate: code, then ENTER VR ─────────
async function connect() {
  code = codeIn.value.trim().toUpperCase();
  if (code.length !== 6) { status.textContent = "Type the 6-character code from Murmur."; return; }
  status.textContent = "Connecting…";
  try {
    await loadFeed();
    sessionStorage.setItem("murmur-vr-code", code);
    status.textContent = `Connected · ${feed!.quakes.length} earthquakes, ${feed!.events.length} natural events.`;
    void loadPlanes();
    setInterval(() => void loadFeed().catch(() => {}), 120000);
    setInterval(() => void loadPlanes(), 300000);
    const ok = !!navigator.xr && (await navigator.xr.isSessionSupported("immersive-vr").catch(() => false));
    enterBtn.disabled = !ok;
    if (!ok) status.textContent += " This browser can't do VR: open this page in your headset's browser.";
    paintInfo(); paintLegend(); paintTicker();
  } catch (e) { status.textContent = String((e as Error).message ?? e); }
}
$("connect").addEventListener("click", () => void connect());
codeIn.addEventListener("keydown", (e) => { if (e.key === "Enter") void connect(); });
enterBtn.addEventListener("click", async () => {
  const session = await navigator.xr!.requestSession("immersive-vr", { optionalFeatures: ["local-floor", "bounded-floor", "hand-tracking"] });
  await renderer.xr.setSession(session);
  document.body.classList.add("in-vr");
  session.addEventListener("end", () => document.body.classList.remove("in-vr"));
});
paintInfo(); paintLegend(); paintTicker();
if (code.length === 6) void connect();
