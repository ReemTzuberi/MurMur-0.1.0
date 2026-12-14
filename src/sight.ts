// The VISION tab: ask the local vision model about your screen, the webcam or a picture
// (describe, read text, find errors, explain a diagram, what's happening in a game), and
// HARDWARE SCAN: identify a device or part, look up its real teardown, and list what's inside
// as structured cards. Sharper pictures: full-resolution capture, drag to crop, several angles,
// auto-contrast and sharpening. Camera only runs while this tab is open and switched on.
import { call, on, inTauri } from "./api";
import { h, md, uid, card, toggle, fill, ago } from "./xui";
import type { VObject } from "./objects.worker";

interface MindEvent { id: string; delta: string; done: boolean; error: string }
export interface HwComponent { name: string; part_number: string; group: string; function: string; confirmed: boolean; reuse: string; how_to_reuse: string; hazard: string }
export interface HwScan {
  identity: { name: string; brand: string; model: string; category: string; confidence: number; markings: string[]; visible: string[]; notes: string };
  guides: { title: string; url: string; kind: string; difficulty: string; tools: string[]; parts: string[] }[];
  components: HwComponent[];
  teardown: { difficulty: string; tools: string[]; warnings: string[]; steps: string[] };
  ideas: string[];
  grounded: boolean;
}
interface HwEvent { id: string; stage: string; message: string; scan: HwScan | null }
interface Saved { t: number; thumb: string; scan: HwScan }

const TASKS: [string, string, string][] = [
  ["scan", "HARDWARE SCAN", "What it is and everything inside"],
  ["describe", "DESCRIBE", "What's in the picture"],
  ["read", "READ TEXT", "Copy out every word (OCR)"],
  ["errors", "FIND ERRORS", "Spot error messages and broken UI"],
  ["objects", "OBJECTS", "List everything visible"],
  ["diagram", "DIAGRAM", "Explain a drawing or schematic"],
  ["game", "GAME", "What's happening and a tip"],
];
const GROUPS: [string, string][] = [["power", "POWER"], ["processing", "PROCESSING"], ["memory", "MEMORY"], ["sensors", "SENSORS"], ["input", "INPUT"], ["output", "OUTPUT"], ["display", "DISPLAY"], ["connectivity", "CONNECTIVITY"], ["mechanical", "MECHANICAL"], ["other", "OTHER"]];
const STAGES = ["identify", "lookup", "internals", "done"];
const STORE = "murmur-hwscans";

interface Opts { root: HTMLElement; soft: boolean; log: (m: string) => void; openMinds?: (mode: string, prompt: string, context?: string) => void }

/** Stretch contrast (1st–99th percentile of brightness) and sharpen with an unsharp mask. */
export function enhance(img: ImageData, amount = 0.6): ImageData {
  const { data, width: w, height: hh } = img;
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) hist[(data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8]++;
  const n = w * hh;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.01) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.01) { hi = v; break; } }
  const lut = new Uint8ClampedArray(256);
  const span = Math.max(30, hi - lo);
  for (let v = 0; v < 256; v++) lut[v] = ((v - lo) * 255) / span;
  const src = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) { src[i] = lut[data[i]]; src[i + 1] = lut[data[i + 1]]; src[i + 2] = lut[data[i + 2]]; src[i + 3] = 255; }
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (x === 0 || y === 0 || x === w - 1 || y === hh - 1) { out[i] = src[i]; out[i + 1] = src[i + 1]; out[i + 2] = src[i + 2]; out[i + 3] = 255; continue; }
      for (let c = 0; c < 3; c++) {
        const k = i + c;
        const blur = (src[k - 4] + src[k + 4] + src[k - w * 4] + src[k + w * 4] + src[k] * 4) / 8;
        out[k] = src[k] + (src[k] - blur) * amount * 2;
      }
      out[i + 3] = 255;
    }
  }
  return new ImageData(out, w, hh);
}

export function createSight(o: Opts) {
  const root = h("div", { class: "xview xsight", "data-x": "vision" });
  o.root.append(root);
  let active = false;
  let source: "screen" | "camera" | "image" = "screen";
  let task = "scan";
  let camOn = false, live = false;
  let stream: MediaStream | null = null;
  let image: string | null = null;
  let answer = { id: "", text: "", done: true, error: "", t: 0, label: "" };
  let objects: VObject[] = [];
  let objStatus = "";
  let worker: Worker | null = null, busy = false, lastSent = 0, objMs = 0;
  let camAllowed = true;
  let shots: string[] = [];
  let crop: { x: number; y: number; w: number; h: number } | null = null; // 0..1 of the picture
  let scan: { id: string; stage: string; message: string; result: HwScan | null; error: string; thumb: string } | null = null;
  let saved: Saved[] = [];
  try { saved = JSON.parse(localStorage.getItem(STORE) ?? "[]"); } catch { saved = []; }
  let invMsg = "";

  const video = h("video", { class: "xcam", playsinline: "", muted: "", "aria-label": "Camera preview" }) as HTMLVideoElement;
  const still = h("img", { alt: "Chosen picture" }) as HTMLImageElement;
  const boxes = h("canvas", { class: "xboxes", "aria-hidden": "true" }) as HTMLCanvasElement;
  const cropLayer = h("div", { class: "xcrop", title: "Drag to crop to the part you care about", "aria-label": "Drag to crop", role: "application" });
  const cropBox = h("div", { class: "xcrop-box", hidden: "" });
  cropLayer.append(cropBox);
  const preview = h("div", { class: "xpreview" }, video, still, boxes, cropLayer);
  const question = h("input", { class: "hinput", placeholder: "Ask something specific (optional)", "aria-label": "Question about the picture" }) as HTMLInputElement;
  const hint = h("input", { class: "hinput", placeholder: "What is it? (optional) — e.g. Quest 2 right controller", "aria-label": "What the device is, if you know" }) as HTMLInputElement;
  const left = h("div", { class: "xcol" }), mid = h("div", { class: "xcol wide2" });
  root.append(h("div", { class: "xgrid sight" }, left, mid));

  // ── picture geometry (object-fit: contain) ──
  const srcEl = (): HTMLVideoElement | HTMLImageElement => (source === "image" ? still : video);
  const natural = () => { const el = srcEl(); return el instanceof HTMLVideoElement ? [el.videoWidth, el.videoHeight] : [el.naturalWidth, el.naturalHeight]; };
  function fitRect() {
    const [nw, nh] = natural();
    const w = preview.clientWidth, hh = preview.clientHeight;
    if (!nw || !nh || !w || !hh) return null;
    const r = nw / nh, br = w / hh;
    const dw = r > br ? w : hh * r, dh = r > br ? w / r : hh;
    return { x: (w - dw) / 2, y: (hh - dh) / 2, w: dw, h: dh };
  }
  function paintCrop() {
    const f = fitRect();
    if (!crop || !f) { cropBox.hidden = true; return; }
    cropBox.hidden = false;
    Object.assign(cropBox.style, { left: `${f.x + crop.x * f.w}px`, top: `${f.y + crop.y * f.h}px`, width: `${crop.w * f.w}px`, height: `${crop.h * f.h}px` });
  }
  let dragFrom: [number, number] | null = null;
  cropLayer.addEventListener("pointerdown", (e) => {
    const f = fitRect(); if (!f) return;
    const r = cropLayer.getBoundingClientRect();
    dragFrom = [(e.clientX - r.left - f.x) / f.w, (e.clientY - r.top - f.y) / f.h];
    cropLayer.setPointerCapture(e.pointerId);
  });
  cropLayer.addEventListener("pointermove", (e) => {
    const f = fitRect(); if (!f || !dragFrom) return;
    const r = cropLayer.getBoundingClientRect();
    const cx = Math.min(1, Math.max(0, (e.clientX - r.left - f.x) / f.w)), cy = Math.min(1, Math.max(0, (e.clientY - r.top - f.y) / f.h));
    const fx = Math.min(1, Math.max(0, dragFrom[0])), fy = Math.min(1, Math.max(0, dragFrom[1]));
    crop = { x: Math.min(fx, cx), y: Math.min(fy, cy), w: Math.abs(cx - fx), h: Math.abs(cy - fy) };
    paintCrop();
  });
  cropLayer.addEventListener("pointerup", () => { if (!dragFrom) return; dragFrom = null; if (crop && (crop.w < 0.04 || crop.h < 0.04)) crop = null; paintCrop(); render(); });

  async function startCam() {
    if (stream || !active) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      if (!active || !camOn) { stopCam(); return; }
      // continuous autofocus where the camera supports it
      const track = stream.getVideoTracks()[0];
      const caps = (track.getCapabilities?.() ?? {}) as { focusMode?: string[] };
      if (caps.focusMode?.includes("continuous")) await track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
      video.srcObject = stream; await video.play();
    } catch (e) { objStatus = `Camera: ${String(e).slice(0, 80)}`; camOn = false; render(); }
  }
  function stopCam() { stream?.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; objects = []; }

  /** A sharp JPEG of the picture (or the cropped part), contrast-stretched and sharpened. */
  function capture(maxW = 1600): string | null {
    const el = srcEl();
    const [nw, nh] = natural();
    if (!nw || !nh || (el === video && !stream)) return null;
    const c0 = crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const sx = c0.x * nw, sy = c0.y * nh, sw = c0.w * nw, sh = c0.h * nh;
    // small crops get scaled up so the model sees the detail
    const scale = Math.min(maxW / sw, Math.max(1, 900 / Math.max(sw, sh)));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(sw * scale)); c.height = Math.max(1, Math.round(sh * scale));
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.imageSmoothingQuality = "high";
    g.drawImage(el, sx, sy, sw, sh, 0, 0, c.width, c.height);
    try { g.putImageData(enhance(g.getImageData(0, 0, c.width, c.height)), 0, 0); } catch { /* tainted or tiny: send as is */ }
    return c.toDataURL("image/jpeg", 0.9);
  }

  async function ensureSource(): Promise<boolean> {
    if (source === "camera") {
      if (!camOn) { camOn = true; render(); await startCam(); await new Promise((r) => setTimeout(r, 700)); }
      return !!stream;
    }
    return source !== "image" || !!image;
  }

  async function addAngle() {
    if (source === "screen") return;
    if (!(await ensureSource())) return;
    const s = capture();
    if (s) { shots = [...shots, s].slice(-4); render(); }
  }

  async function ask(t = task, q = question.value) {
    if (t === "scan") return runScan();
    let img: string | null = null;
    if (source !== "screen") {
      if (!(await ensureSource())) { answer = { id: "", text: "", done: true, error: source === "image" ? "Choose a picture first." : "The camera isn't ready yet.", t: Date.now(), label: "" }; render(); return; }
      img = capture();
      if (!img) { answer = { id: "", text: "", done: true, error: "Couldn't take the picture.", t: Date.now(), label: "" }; render(); return; }
    }
    const id = uid();
    answer = { id, text: "", done: false, error: "", t: Date.now(), label: `${TASKS.find((x) => x[0] === t)?.[1] ?? t} · ${source.toUpperCase()}` };
    scan = null;
    render();
    try { await call("vision_ask", { id, source, task: t, question: q || null, image: img }); }
    catch (e) { answer.error = String(e); answer.done = true; paint(); }
  }

  async function runScan() {
    if (source === "screen") { source = "camera"; if (camAllowed) camOn = true; render(); }
    if (!(await ensureSource())) { scan = { id: "", stage: "error", message: "", result: null, error: source === "image" ? "Choose a picture first." : "Switch the camera on first.", thumb: "" }; render(); return; }
    const imgs = shots.length ? shots.slice() : [capture()].filter((x): x is string => !!x);
    if (!imgs.length) { scan = { id: "", stage: "error", message: "", result: null, error: "Couldn't take the picture.", thumb: "" }; render(); return; }
    const id = uid();
    scan = { id, stage: "identify", message: "Identifying it and reading the markings…", result: null, error: "", thumb: thumbOf(imgs[0]) };
    answer = { id: "", text: "", done: true, error: "", t: 0, label: "" };
    invMsg = "";
    render();
    try { await call("hardware_scan", { id, images: imgs, hint: hint.value.trim() || null }); }
    catch (e) { if (scan?.id === id) { scan.error = String(e); scan.stage = "error"; render(); } }
  }

  /** A small copy of the current picture for the history list. */
  function thumbOf(_dataUrl: string): string {
    const el = srcEl();
    const [nw, nh] = natural();
    if (!nw || !nh) return "";
    const c0 = crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const sw = c0.w * nw, sh = c0.h * nh;
    const c = document.createElement("canvas");
    c.width = 160; c.height = Math.max(1, Math.round((160 * sh) / sw));
    try { c.getContext("2d")!.drawImage(el, c0.x * nw, c0.y * nh, sw, sh, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.7); } catch { return ""; }
  }

  // ── live objects ──
  function ensureWorker() {
    if (worker) return;
    worker = new Worker(new URL("./objects.worker.ts", import.meta.url), { type: "module" });
    objStatus = "Loading the object model…";
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === "ready") { objStatus = `Detecting (${m.backend})`; render(); }
      else if (m.type === "result") { objects = m.objects; objMs = m.ms; busy = false; }
      else if (m.type === "error") { busy = false; objStatus = m.message; o.log(`objects: ${m.message}`); }
      else if (m.type === "log") o.log(`objects: ${m.message}`);
    };
    worker.postMessage({ type: "init", soft: o.soft });
  }
  async function sendFrame(now: number) {
    if (!worker || busy || !video.videoWidth || now - lastSent < (o.soft ? 700 : 250)) return;
    busy = true; lastSent = now;
    try {
      const bmp = await createImageBitmap(video, { resizeWidth: 640, resizeHeight: Math.round((640 * video.videoHeight) / video.videoWidth) });
      worker.postMessage({ type: "detect", bitmap: bmp, id: now }, [bmp]);
    } catch { busy = false; }
  }
  function cropToObject() {
    if (!objects.length || !video.videoWidth) return;
    const big = objects.slice().sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0];
    const H = Math.round((640 * video.videoHeight) / video.videoWidth);
    const pad = 0.08;
    const x = Math.max(0, big.box[0] / 640 - pad), y = Math.max(0, big.box[1] / H - pad);
    crop = { x, y, w: Math.min(1 - x, big.box[2] / 640 + pad * 2), h: Math.min(1 - y, big.box[3] / H + pad * 2) };
    paintCrop(); render();
  }
  function drawBoxes() {
    const w = boxes.clientWidth, hh = boxes.clientHeight;
    if (!w || !hh) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (boxes.width !== Math.round(w * dpr)) { boxes.width = Math.round(w * dpr); boxes.height = Math.round(hh * dpr); }
    const g = boxes.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hh);
    if (!live || !video.videoWidth || source !== "camera") return;
    const f = fitRect(); if (!f) return;
    const sx = f.w / 640, sy = f.h / Math.round((640 * video.videoHeight) / video.videoWidth);
    g.font = "600 12px ui-monospace, Consolas, monospace";
    for (const ob of objects) {
      const [x, y, bw, bh] = ob.box;
      const X = f.x + x * sx, Y = f.y + y * sy;
      g.strokeStyle = "rgba(90,216,255,.95)"; g.lineWidth = 2; g.shadowColor = "#5ad8ff"; g.shadowBlur = 8;
      g.strokeRect(X, Y, bw * sx, bh * sy); g.shadowBlur = 0;
      const label = `${ob.label.toUpperCase()} ${Math.round(ob.score * 100)}%`;
      const tw = g.measureText(label).width + 10;
      g.fillStyle = "rgba(2,20,32,.85)"; g.fillRect(X, Y - 18, tw, 18);
      g.fillStyle = "#bff4ff"; g.fillText(label, X + 5, Y - 5);
    }
  }

  // ── results ──
  async function addToInventory(r: HwScan) {
    const keep = r.components.filter((c) => c.reuse !== "no");
    for (const c of keep) await call("brain_put", { kind: "item", item: { name: c.part_number ? `${c.name} (${c.part_number})` : c.name, kind: "component", qty: 1, unit: "", location: "", project: `From ${r.identity.name}`, notes: c.how_to_reuse } });
    invMsg = `${keep.length} parts added to the Workshop inventory.`;
    render();
  }
  function scanText(r: HwScan) {
    return [`${r.identity.name} (${r.identity.category})`, ...r.components.map((c) => `- [${c.confirmed ? "confirmed" : "likely"}] ${c.name}${c.part_number ? ` ${c.part_number}` : ""}: ${c.function} (reuse: ${c.reuse})`), "", `Tools: ${r.teardown.tools.join(", ")}`, ...r.teardown.steps.map((x, i) => `${i + 1}. ${x}`)].join("\n");
  }
  function scanView(): HTMLElement {
    const s = scan!;
    const r = s.result;
    const stageIdx = STAGES.indexOf(s.stage);
    const steps = h("ol", { class: "xstages", "aria-label": "Scan progress" }, [["identify", "IDENTIFY"], ["lookup", "TEARDOWN LOOKUP"], ["internals", "PARTS LIST"]].map(([, l], i) => h("li", { class: s.stage === "done" || stageIdx > i ? "done" : stageIdx === i ? "now" : "" }, l)));
    const out: (HTMLElement | null)[] = [steps];
    if (s.stage !== "done" && s.stage !== "error") out.push(h("p", { class: "xstatus" }, h("i", { class: "xspin" }), s.message));
    if (s.error) out.push(h("p", { class: "xwarn" }, s.error));
    else if (s.stage === "done" && s.message && r && !r.components.length) out.push(h("p", { class: "xwarn" }, s.message));
    if (r) {
      const id = r.identity;
      out.push(h("div", { class: "xhw-id" },
        s.thumb ? h("img", { src: s.thumb, alt: "" }) : null,
        h("div", {}, h("span", { class: "xbadge" }, id.category || "device"), h("h2", {}, id.name), id.brand || id.model ? h("small", {}, [id.brand, id.model].filter(Boolean).join(" · ")) : null,
          h("div", { class: "xconf" }, h("span", {}, "CONFIDENCE"), h("div", { class: "meter" + (id.confidence < 0.5 ? " bad" : "") }, h("i", { style: `width:${Math.round(id.confidence * 100)}%` })), h("b", {}, `${Math.round(id.confidence * 100)}%`)),
          id.markings.length ? h("div", { class: "xchips" }, h("small", { class: "xmuted" }, "READ ON IT:"), id.markings.map((m) => h("span", { class: "xchip sm" }, m))) : null,
          id.notes ? h("small", { class: "xmuted" }, id.notes) : null)));
      if (s.stage === "done" && r.components.length) {
        out.push(h("p", { class: r.grounded ? "xgood" : "xwarn" }, r.grounded ? `✓ Based on ${r.guides.length} iFixit guide${r.guides.length === 1 ? "" : "s"}. CONFIRMED parts are named in the guide; LIKELY parts are the AI's best guess.` : "No teardown found online, so every part is the AI's best guess (LIKELY). Check before you buy or cut anything."));
      }
      if (r.components.length) {
        const byGroup = GROUPS.map(([g, l]) => [l, r.components.filter((c) => (c.group || "other") === g)] as const).filter(([, list]) => list.length);
        out.push(h("div", { class: "xhw-parts" }, byGroup.map(([label, list]) => h("section", { class: "xhw-group", "aria-label": label }, h("h4", {}, label),
          list.map((c) => h("div", { class: "xhw-part" + (c.confirmed ? " confirmed" : "") },
            h("div", { class: "xrow between" }, h("b", {}, c.name), h("span", { class: `xbadge ${c.confirmed ? "ok" : "guess"}` }, c.confirmed ? "CONFIRMED" : "LIKELY")),
            c.part_number ? h("code", {}, c.part_number) : null,
            h("span", {}, c.function),
            h("div", { class: "xrow" }, h("span", { class: `xbadge reuse-${c.reuse}` }, c.reuse === "easy" ? "♻ EASY TO REUSE" : c.reuse === "possible" ? "◐ REUSE WITH WORK" : "✕ NOT REUSABLE"), c.how_to_reuse ? h("small", {}, c.how_to_reuse) : null),
            c.hazard ? h("small", { class: "xwarn" }, `⚠ ${c.hazard}`) : null))))));
      }
      const td = r.teardown;
      if (td.steps.length || td.tools.length) {
        out.push(h("div", { class: "xhw-tear" },
          h("h4", {}, `TEARDOWN${td.difficulty ? " · " + td.difficulty.toUpperCase() : ""}`),
          td.tools.length ? h("div", { class: "xchips" }, td.tools.map((t) => h("span", { class: "xchip sm" }, t))) : null,
          td.warnings.length ? h("ul", { class: "xwarnlist" }, td.warnings.map((w) => h("li", {}, w))) : null,
          td.steps.length ? h("ol", {}, td.steps.map((x) => h("li", {}, x))) : null));
      }
      if (r.guides.length) out.push(h("div", { class: "xhw-guides" }, h("h4", {}, "GUIDES"), r.guides.map((g) => h("a", { href: g.url, onclick: (e: Event) => { e.preventDefault(); void call("launch_target", { target: g.url }); } }, `${g.title} · ${g.kind}${g.difficulty ? " · " + g.difficulty : ""}`))));
      if (r.ideas.length) out.push(h("div", { class: "xhw-ideas" }, h("h4", {}, "BUILD SOMETHING WITH IT"), h("ul", {}, r.ideas.map((x) => h("li", {}, x)))));
      if (s.stage === "done" && r.components.length) out.push(h("div", { class: "xrow" },
        h("button", { class: "hbtn-wide sm", onclick: () => void addToInventory(r) }, "ADD REUSABLE PARTS TO INVENTORY"),
        o.openMinds ? h("button", { class: "hbtn-wide ghost sm", onclick: () => o.openMinds!("planner", `A project that reuses parts salvaged from a ${r.identity.name}`, r.components.filter((c) => c.reuse !== "no").map((c) => `${c.name}${c.part_number ? ` (${c.part_number})` : ""}: ${c.function}`).join("\n")) }, "PLAN A PROJECT") : null,
        h("button", { class: "hbtn-wide ghost sm", onclick: () => void navigator.clipboard.writeText(scanText(r)) }, "COPY"),
        invMsg ? h("span", { class: "xmuted", role: "status" }, invMsg) : null));
    }
    const sec = h("section", { class: "xcard xanswer xhw", "aria-live": "polite" }, h("h3", {}, "HARDWARE SCAN"));
    for (const x of out) if (x) sec.append(x);
    return sec;
  }

  function paint() {
    const out = mid.querySelector(".xanswer:not(.xhw)");
    if (!out) return;
    const body = h("div", { class: "md", html: md(answer.text) });
    fill(out,
      answer.label ? h("header", {}, h("span", { class: "xbadge" }, answer.label)) : h("p", { class: "xmuted" }, task === "scan" ? "Show it a device or a part and press SCAN. Crop to it and add a couple of angles for the best result." : "Pick a source and a task. The answer appears here."),
      !answer.done ? h("p", { class: "xstatus" }, h("i", { class: "xspin" }), "Looking… (the vision model can take 10–30 seconds on the processor)") : null,
      answer.error ? h("p", { class: "xwarn" }, answer.error) : null,
      body,
      answer.done && answer.text ? h("div", { class: "xrow" }, h("button", { class: "hbtn-wide ghost sm", onclick: () => void navigator.clipboard.writeText(answer.text) }, "COPY")) : null);
  }

  function render() {
    const file = h("input", { type: "file", accept: "image/*", class: "sr-only", id: "xsight-file", "aria-label": "Choose a picture", tabindex: "-1", onchange: (e: Event) => { const f = (e.target as HTMLInputElement).files?.[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => { image = rd.result as string; still.src = image; source = "image"; crop = null; shots = []; render(); }; rd.readAsDataURL(f); } });
    const showPreview = (source === "camera" && camOn) || (source === "image" && !!image);
    video.style.display = source === "camera" ? "" : "none";
    still.style.display = source === "image" ? "" : "none";
    fill(left,
      card("SOURCE", h("div", { class: "xchips", role: "radiogroup", "aria-label": "Picture source" },
        ([["screen", "▭ SCREEN"], ["camera", "◉ CAMERA"], ["image", "◩ PICTURE"]] as const).map(([s, l]) => h("button", { class: "xchip" + (source === s ? " on" : ""), role: "radio", "aria-checked": String(source === s), onclick: () => { source = s; crop = null; shots = []; if (s === "camera" && camAllowed) { camOn = true; void startCam(); } render(); } }, l))),
        source === "image" ? h("label", { class: "hbtn-wide ghost", for: "xsight-file", tabindex: "0", role: "button", onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); (document.getElementById("xsight-file") as HTMLInputElement).click(); } } }, image ? "CHOOSE ANOTHER" : "CHOOSE A PICTURE") : null, file,
        source === "screen" ? h("p", { class: "xmuted" }, task === "scan" ? "Hardware scan uses the camera or a picture." : "Murmur steps aside for a moment so it can see what's behind it.") : null),
      card("TASK", h("div", { class: "xtasks", role: "radiogroup", "aria-label": "Task" }, TASKS.map(([id, name, blurb]) => h("button", { class: "xmode" + (task === id ? " on" : ""), role: "radio", "aria-checked": String(task === id), onclick: () => { task = id; if (id === "scan" && source === "screen") { source = "camera"; if (camAllowed) { camOn = true; void startCam(); } } render(); } }, h("b", {}, name), h("small", {}, blurb))))),
      card("PRIVACY", h("div", { class: "xtoggles" },
        toggle("Camera on", camOn, (v) => { camOn = v; if (v) void startCam(); else { live = false; stopCam(); } render(); }, camOn ? "● Recording light is on. Frames stay on this PC." : "Off. Nothing is watched."),
        toggle("Live object detection", live, (v) => { live = v; if (v) { if (!camOn) { camOn = true; void startCam(); } ensureWorker(); } else objects = []; render(); }, live ? objStatus + (objMs ? ` · ${objMs} ms` : "") : "Boxes around 80 kinds of everyday things.")),
        h("p", { class: "xmuted" }, "Pictures go only to Ollama on this PC and are never stored. Hardware scan looks the device's name up on iFixit.")),
      saved.length ? card("EARLIER SCANS", h("div", { class: "xlist" }, saved.slice(0, 8).map((sv) => h("button", { class: "xitem btn xhw-hist", onclick: () => { scan = { id: "", stage: "done", message: "", result: sv.scan, error: "", thumb: sv.thumb }; render(); } }, sv.thumb ? h("img", { src: sv.thumb, alt: "" }) : null, h("b", {}, sv.scan.identity.name), h("small", {}, `${sv.scan.components.length} parts · ${ago(sv.t)}`))))) : null);

    fill(mid,
      card("VIEW", showPreview ? preview : h("div", { class: "xempty" }, h("b", {}, source === "screen" ? "Your screen" : source === "camera" ? "Camera is off" : "No picture yet"), h("p", {}, source === "screen" ? "Press LOOK to capture it." : source === "camera" ? "Switch the camera on in Privacy." : "Choose a picture.")),
        showPreview ? h("div", { class: "xrow" },
          h("small", { class: "xmuted" }, crop ? "Cropped: only the box is sent, at full detail." : "Tip: drag on the picture to crop to the part you care about."),
          crop ? h("button", { class: "xchip sm", onclick: () => { crop = null; paintCrop(); render(); } }, "CLEAR CROP") : null,
          live && objects.length ? h("button", { class: "xchip sm", onclick: cropToObject }, "CROP TO OBJECT") : null,
          h("button", { class: "xchip sm", onclick: () => void addAngle() }, `+ ADD ANGLE${shots.length ? ` (${shots.length}/4)` : ""}`),
          shots.length ? h("button", { class: "xchip sm", onclick: () => { shots = []; render(); } }, "CLEAR ANGLES") : null) : null,
        shots.length ? h("div", { class: "xshots" }, shots.map((s, i) => h("img", { src: s, alt: `Angle ${i + 1}` }))) : null,
        live && objects.length ? h("div", { class: "xchips" }, [...new Set(objects.map((x) => x.label))].map((l) => h("span", { class: "xchip sm" }, l))) : null,
        task === "scan" ? h("div", { class: "xrow" }, hint, h("button", { class: "hbtn-wide", disabled: scan && !["done", "error"].includes(scan.stage) ? "" : undefined, onclick: () => void runScan() }, "SCAN")) : h("div", { class: "xrow" }, question, h("button", { class: "hbtn-wide", disabled: !answer.done ? "" : undefined, onclick: () => void ask() }, "LOOK"))),
      scan ? scanView() : h("section", { class: "xcard xanswer" }));
    if (!scan) paint();
    requestAnimationFrame(paintCrop);
  }

  void on<MindEvent>("mind", (e) => {
    if (e.id !== answer.id) return;
    answer.text += e.delta;
    if (e.error) answer.error = e.error;
    if (e.done) answer.done = true;
    if (active) paint();
    if (e.done) render();
  });
  void on<HwEvent>("hwscan", (e) => {
    if (!scan || e.id !== scan.id) return;
    scan.stage = e.stage;
    scan.message = e.message;
    if (e.scan) scan.result = e.scan;
    if (e.stage === "error") scan.error = e.message;
    if (e.stage === "done" && e.scan) {
      saved.unshift({ t: Date.now(), thumb: scan.thumb, scan: e.scan });
      saved = saved.slice(0, 12);
      try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* full */ }
    }
    if (active) render();
  });
  void on<{ source: string; task?: string; question?: string }>("vision-ask", (v) => {
    source = v.source === "camera" ? "camera" : "screen";
    const q = v.question ?? "";
    const t = v.task ?? (/inside|scan|component|part|hardware|recogni|holding|apart/.test(q) ? "scan" : "objects");
    task = t;
    if (source === "camera" && camAllowed) camOn = true;
    render();
    if (camOn) void startCam();
    setTimeout(() => void ask(t, t === "scan" ? "" : q), 900);
  });

  return {
    show() { active = true; void call<{ privacy: { camera_vision: boolean } }>("brain_get").then((b) => { camAllowed = b.privacy.camera_vision; }).catch(() => {}); render(); if (camOn) void startCam(); },
    hide() { active = false; stopCam(); live = false; },
    step(now: number) { if (!active) return; if (live && camOn) void sendFrame(now); drawBoxes(); },
    inTauri,
  };
}
