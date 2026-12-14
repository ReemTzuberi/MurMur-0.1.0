// Holo Desk windows: a dock of apps along the bottom, floating panels you can grab and
// move with your hands, and a ring menu that opens around an open palm.
import { call, on } from "./api";
import { partPicture } from "./holotex";

type Kids = (Node | string | null | undefined | false)[];
function h(tag: string, props: Record<string, any> = {}, ...kids: Kids): HTMLElement {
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

export interface Stats { cpu: number; mem_used_gb: number; mem_total_gb: number; disk_used_gb: number; disk_total_gb: number; net_down_kbps: number; net_up_kbps: number }
export interface HandIn { key: object; tip: [number, number]; pinch: boolean; pinchAt: [number, number]; open: boolean; palm: [number, number] }
interface Opts { showModel: () => void; leftInset: () => number; stage: HTMLElement; getStats: () => Stats | null; home: [number, number] | null; log: (m: string) => void; announce: (t: string) => void; onTab: (t: string) => void }

// ───────────── icons (simple line art) ─────────────
const svg = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const IC: Record<string, string> = {
  all: svg('<circle cx="6" cy="6" r="2"/><circle cx="12" cy="6" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="6" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18" cy="12" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="12" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>'),
  youtube: svg('<rect x="2.5" y="5.5" width="19" height="13" rx="3.5"/><path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor"/>'),
  music: svg('<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>'),
  system: svg('<path d="M4 15a8 8 0 1 1 16 0"/><path d="M12 15l4-5"/><circle cx="12" cy="15" r="1.3"/>'),
  apps: svg('<rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><path d="M17 13.5v7M13.5 17h7"/>'),
  weather: svg('<circle cx="8" cy="9" r="3"/><path d="M8 2.5v1.5M2.5 9H4M3.9 4.9l1 1M12.1 4.9l-1 1"/><path d="M8 20h9a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.3 1.7A2.8 2.8 0 0 0 8 20z"/>'),
  notes: svg('<path d="M6 3.5h9l4 4V20a.5.5 0 0 1-.5.5h-12A.5.5 0 0 1 6 20z"/><path d="M15 3.5V8h4M9 12h7M9 15.5h7"/>'),
  timer: svg('<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2M9.5 2.5h5"/>'),
  help: svg('<path d="M7 11V6.5a1.5 1.5 0 0 1 3 0V11M10 10V4.5a1.5 1.5 0 0 1 3 0V10M13 10V5.5a1.5 1.5 0 0 1 3 0v6.5M7 11a1.5 1.5 0 0 0-3 0v2a8 8 0 0 0 8 8h1a7 7 0 0 0 7-7v-3.5a1.5 1.5 0 0 0-3 0"/>'),
  radar: svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6-6"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  parts: svg('<rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M9.5 7V4M14.5 7V4M9.5 20v-3M14.5 20v-3M7 9.5H4M7 14.5H4M20 9.5h-3M20 14.5h-3"/>'),
  model: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>'),
  missions: svg('<path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/>'),
  protocols: svg('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
  agents: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>'),
};

// ───────────── panels ─────────────
interface PanelDef { id: string; title: string; icon: string; w: number; h: number; build: (p: Panel) => HTMLElement; tick?: (p: Panel, now: number) => void; onClose?: () => void }
interface Panel { def: PanelDef; el: HTMLElement; body: HTMLElement; x: number; y: number; w: number; h: number }

let opts: Opts;
let ytSearch: ((q: string, autoplay: boolean) => void) | null = null;
/** "Play lofi on the holo desk": open the YouTube window and play the first result. */
export function playOnDesk(query: string) {
  openPanel("youtube");
  ytSearch?.(query, true);
}
let layer: HTMLElement, dock: HTMLElement, ring: HTMLElement;
const open = new Map<string, Panel>();
let z = 10;
let defs: PanelDef[] = [];

function focusPanel(p: Panel) { p.el.style.zIndex = String(++z); }
function place(p: Panel) {
  const W = opts.stage.clientWidth, H = opts.stage.clientHeight;
  p.w = Math.max(220, Math.min(p.w, W - 20)); p.h = Math.max(140, Math.min(p.h, H - 90));
  p.x = Math.max(6, Math.min(p.x, W - p.w - 6)); p.y = Math.max(6, Math.min(p.y, H - p.h - 70));
  Object.assign(p.el.style, { left: `${p.x}px`, top: `${p.y}px`, width: `${p.w}px`, height: `${p.h}px` });
}

export function openPanel(id: string) {
  const existing = open.get(id);
  if (existing) { focusPanel(existing); existing.el.classList.remove("flash"); void existing.el.offsetWidth; existing.el.classList.add("flash"); return; }
  const def = defs.find((d) => d.id === id);
  if (!def) return;
  const W = opts.stage.clientWidth, H = opts.stage.clientHeight;
  const n = open.size;
  const body = h("div", { class: "hp-body" });
  const el = h("section", { class: "hp", "aria-label": def.title },
    h("header", { class: "hp-bar", "data-grab": "1" }, h("span", { class: "hp-ic", html: def.icon }), h("b", {}, def.title),
      h("button", { class: "hp-x", "data-hand": "1", "aria-label": `Close ${def.title}`, html: IC.close, onclick: () => closePanel(id) })),
    body, h("i", { class: "hp-grip", "data-resize": "1", "aria-hidden": "true" }));
  const spot = freeSpot(def.w, def.h);
  const p: Panel = { def, el, body, w: def.w, h: def.h, x: spot?.[0] ?? W / 2 - def.w / 2 + ((n % 4) - 1.5) * 60, y: spot?.[1] ?? H * 0.12 + (n % 4) * 34 };
  body.append(def.build(p));
  layer.append(el);
  open.set(id, p);
  place(p); focusPanel(p);
  el.addEventListener("pointerdown", () => focusPanel(p));
  mouseDrag(p);
  paintDock();
}
/** First place a new window fits without covering another one or the side panel. */
function freeSpot(w: number, hgt: number): [number, number] | null {
  const W = opts.stage.clientWidth, H = opts.stage.clientHeight - 80;
  const x0 = Math.min(opts.leftInset() + 12, Math.max(6, W - w - 6));
  const taken = [...open.values()].map((p) => [p.x - 8, p.y - 8, p.x + p.w + 8, p.y + p.h + 8]);
  const cx = (x0 + W) / 2;
  const xs: number[] = [];
  for (let x = x0; x + w <= W - 6; x += 24) xs.push(x);
  xs.sort((a, b) => Math.abs(a + w / 2 - cx) - Math.abs(b + w / 2 - cx)); // prefer the middle
  for (let y = 12; y + hgt <= H; y += 24) {
    for (const x of xs) {
      if (!taken.some(([a, b, c, d]) => x < c && x + w > a && y < d && y + hgt > b)) return [x, y];
    }
  }
  return null;
}
export function closePanel(id: string) {
  const p = open.get(id);
  if (!p) return;
  p.def.onClose?.();
  p.el.classList.add("closing");
  setTimeout(() => p.el.remove(), 180);
  open.delete(id);
  paintDock();
}
export function closeAllPanels() { for (const id of [...open.keys()]) closePanel(id); }

function mouseDrag(p: Panel) {
  let mode: "" | "move" | "size" = "", sx = 0, sy = 0, ox = 0, oy = 0;
  p.el.addEventListener("pointerdown", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("button,input,textarea,iframe,a,select")) return;
    if (t.closest("[data-resize]")) mode = "size"; else if (t.closest("[data-grab]")) mode = "move"; else return;
    sx = e.clientX; sy = e.clientY; ox = mode === "move" ? p.x : p.w; oy = mode === "move" ? p.y : p.h;
    p.el.setPointerCapture(e.pointerId); p.el.classList.add("dragging"); e.preventDefault();
  });
  p.el.addEventListener("pointermove", (e) => {
    if (!mode) return;
    if (mode === "move") { p.x = ox + e.clientX - sx; p.y = oy + e.clientY - sy; } else { p.w = ox + e.clientX - sx; p.h = oy + e.clientY - sy; }
    place(p);
  });
  const end = () => { mode = ""; p.el.classList.remove("dragging"); };
  p.el.addEventListener("pointerup", end); p.el.addEventListener("pointercancel", end);
}

// YouTube
interface Video { id: string; title: string; channel: string; length: string }
interface Watched extends Video { at: number }
const HISTORY_KEY = "murmur-holo-watched";
function loadHistory(): Watched[] { try { return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]") as Watched[]; } catch { return []; } }
function remember(v: Video) {
  const list = [{ ...v, at: Date.now() }, ...loadHistory().filter((x) => x.id !== v.id)].slice(0, 60);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch { /* storage off */ }
}
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const clock = (s: number) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };

const ICP = {
  play: svg('<path d="M8 5.5v13l10-6.5z" fill="currentColor"/>'),
  pause: svg('<path d="M8 5.5v13M16 5.5v13" stroke-width="3"/>'),
  back: svg('<path d="M11 7l-5 5 5 5M18 7l-5 5 5 5"/>'),
  fwd: svg('<path d="M13 7l5 5-5 5M6 7l5 5-5 5"/>'),
};

function youtubePanel(p: Panel): HTMLElement {
  const wrap = h("div", { class: "yt" });
  const input = h("input", { class: "hinput", placeholder: "Search YouTube…", "aria-label": "Search YouTube" }) as HTMLInputElement;
  const list = h("div", { class: "yt-list" });
  const status = h("p", { class: "note" }, "Search, or pick one below.");
  let results: Video[] = [];
  let tab: "results" | "history" = "results";
  let stopPlayer: (() => void) | null = null;

  // The YouTube player is driven by messages, so our own big buttons and bar work by hand.
  const play = (v: Video) => {
    stopPlayer?.();
    remember(v);
    const origin = encodeURIComponent(location.origin);
    const frame = h("iframe", {
      class: "yt-frame", title: v.title, allow: "autoplay; encrypted-media; picture-in-picture; fullscreen", allowfullscreen: "",
      referrerpolicy: "strict-origin-when-cross-origin",
      src: `https://www.youtube-nocookie.com/embed/${v.id}?autoplay=1&rel=0&modestbranding=1&playsinline=1&enablejsapi=1&origin=${origin}`,
    }) as HTMLIFrameElement;
    let cur = 0, dur = 0, playing = true, seekingUntil = 0;
    const send = (func: string, args: unknown[] = []) => frame.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args, id: 1, channel: "widget" }), "*");
    const playBtn = h("button", { class: "mbtn big", "data-hand": "1", "aria-label": "Pause", html: ICP.pause }) as HTMLButtonElement;
    const paintPlay = () => { playBtn.innerHTML = playing ? ICP.pause : ICP.play; playBtn.setAttribute("aria-label", playing ? "Pause" : "Play"); };
    playBtn.onclick = () => { playing = !playing; send(playing ? "playVideo" : "pauseVideo"); paintPlay(); };
    const fill = h("i", { class: "yt-fill" }), knob = h("b", { class: "yt-knob" });
    const bar = h("div", { class: "yt-bar", "data-slider": "1", role: "slider", "aria-label": "Video position", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0", tabindex: "0" }, fill, knob);
    const time = h("small", { class: "yt-time" }, "0:00 / 0:00");
    const paintBar = (f: number) => { const pc = `${(f * 100).toFixed(2)}%`; fill.style.width = pc; knob.style.left = pc; bar.setAttribute("aria-valuenow", String(Math.round(f * 100))); time.textContent = `${clock(f * dur)} / ${clock(dur)}`; };
    const seek = (f: number, final: boolean) => {
      if (!dur) return;
      seekingUntil = performance.now() + 900;
      paintBar(f);
      send("seekTo", [f * dur, final]);
      if (final) cur = f * dur;
    };
    bar.addEventListener("hand-slide", (e) => { const d = (e as CustomEvent<{ f: number; final: boolean }>).detail; seek(d.f, d.final); });
    // mouse: click or drag along the bar
    bar.addEventListener("pointerdown", (e) => {
      bar.setPointerCapture(e.pointerId);
      const at = (ev: PointerEvent, final: boolean) => { const q = bar.getBoundingClientRect(); seek(Math.max(0, Math.min(1, (ev.clientX - q.left) / q.width)), final); };
      at(e, false);
      const move = (ev: PointerEvent) => at(ev, false);
      const up = (ev: PointerEvent) => { at(ev, true); bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", up); };
      bar.addEventListener("pointermove", move); bar.addEventListener("pointerup", up);
    });
    bar.addEventListener("keydown", (e) => { if (!dur) return; if (e.key === "ArrowRight") seek(Math.min(1, (cur + 10) / dur), true); if (e.key === "ArrowLeft") seek(Math.max(0, (cur - 10) / dur), true); });
    const jump = (s: number) => { if (dur) seek(Math.max(0, Math.min(1, (cur + s) / dur)), true); };
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || typeof e.data !== "string") return;
      let m: { event?: string; info?: { currentTime?: number; duration?: number; playerState?: number } };
      try { m = JSON.parse(e.data); } catch { return; }
      const info = m.info;
      if (!info) return;
      if (typeof info.duration === "number" && info.duration > 0) dur = info.duration;
      if (typeof info.currentTime === "number") cur = info.currentTime;
      if (typeof info.playerState === "number") { const was = playing; playing = info.playerState === 1 || info.playerState === 3; if (was !== playing) paintPlay(); }
      if (dur && performance.now() > seekingUntil) paintBar(cur / dur);
    };
    window.addEventListener("message", onMsg);
    const listen = () => frame.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*");
    frame.addEventListener("load", () => { listen(); setTimeout(listen, 800); });
    stopPlayer = () => { window.removeEventListener("message", onMsg); stopPlayer = null; };
    wrap.replaceChildren(frame,
      h("div", { class: "yt-seek" }, bar, time),
      h("div", { class: "yt-ctl" },
        h("button", { class: "mbtn", "data-hand": "1", "aria-label": "Back 10 seconds", html: ICP.back, onclick: () => jump(-10) }),
        playBtn,
        h("button", { class: "mbtn", "data-hand": "1", "aria-label": "Forward 10 seconds", html: ICP.fwd, onclick: () => jump(10) })),
      h("div", { class: "yt-acts" },
        h("button", { class: "hbtn-wide ghost", "data-hand": "1", onclick: () => { stopPlayer?.(); paintList(); } }, "◀ BACK"),
        h("button", { class: "hbtn-wide ghost", "data-hand": "1", onclick: () => void call("launch_target", { target: `https://www.youtube.com/watch?v=${v.id}&t=${Math.floor(cur)}` }) }, "OPEN IN BROWSER")),
      h("p", { class: "yt-now" }, v.title));
    if (p.w < 500 || p.h < 480) { p.w = Math.max(p.w, 540); p.h = Math.max(p.h, 500); place(p); }
  };

  const item = (v: Video, sub: string) => h("button", { class: "yt-item", "data-hand": "1", onclick: () => play(v) },
    h("img", { src: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, alt: "", loading: "lazy" }),
    h("span", {}, h("b", {}, v.title), h("small", {}, sub)));
  const paintList = () => {
    const tabs = h("div", { class: "yt-tabs", role: "tablist", "aria-label": "YouTube lists" },
      h("button", { role: "tab", "aria-selected": String(tab === "results"), "data-hand": "1", onclick: () => { tab = "results"; paintList(); } }, "RESULTS"),
      h("button", { role: "tab", "aria-selected": String(tab === "history"), "data-hand": "1", onclick: () => { tab = "history"; paintList(); } }, "HISTORY"));
    if (tab === "history") {
      const hist = loadHistory();
      const clear = h("button", { class: "hbtn-wide ghost", "data-hand": "1", onclick: () => { try { localStorage.removeItem(HISTORY_KEY); } catch { /* storage off */ } paintList(); } }, "CLEAR HISTORY");
      if (hist.length) wrap.replaceChildren(tabs, h("div", { class: "yt-list" }, ...hist.map((v) => item(v, `${v.channel ? v.channel + " · " : ""}${ago(v.at)}`))), clear);
      else wrap.replaceChildren(tabs, h("p", { class: "note" }, "Nothing watched yet."));
      return;
    }
    wrap.replaceChildren(tabs, h("div", { class: "yt-search" }, input, h("button", { class: "hbtn-wide", "data-hand": "1", onclick: () => void search(input.value) }, "SEARCH")),
      h("div", { class: "chiprow" }, ...["lofi beats", "music mix", "news today", "movie trailers", "funny videos", "podcast"].map((q) =>
        h("button", { class: "hchip", "data-hand": "1", onclick: () => { input.value = q; void search(q); } }, q))),
      status, list);
    list.replaceChildren(...results.map((v) => item(v, `${v.channel}${v.channel ? " · " : ""}${v.length}`)));
  };
  const search = async (q: string, autoplay = false) => {
    q = q.trim(); if (!q) return;
    input.value = q; tab = "results";
    status.textContent = "Searching…"; list.replaceChildren();
    try { results = await call<Video[]>("youtube_search", { query: q }); status.textContent = `${results.length} videos for “${q}”`; }
    catch (e) { results = []; status.textContent = String(e).replace(/^Error: /, ""); }
    paintList();
    if (autoplay && results[0]) play(results[0]);
  };
  ytSearch = (q, auto) => void search(q, auto);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") void search(input.value); });
  paintList();
  return wrap;
}

// Music / media keys
function musicPanel(): HTMLElement {
  const btn = (label: string, action: string, icon: string, big = false) =>
    h("button", { class: "mbtn" + (big ? " big" : ""), "data-hand": "1", "aria-label": label, html: icon, onclick: () => void call("pc_control", { action }).catch(() => {}) });
  return h("div", { class: "music" },
    h("p", { class: "note" }, "Controls whatever is playing on your PC: Spotify, YouTube, anything."),
    h("div", { class: "mrow" },
      btn("Previous", "previous", svg('<path d="M18 6v12L9 12zM6 6v12"/>')),
      btn("Play or pause", "play_pause", svg('<path d="M8 5.5v13l10-6.5z" fill="currentColor"/>'), true),
      btn("Next", "next", svg('<path d="M6 6v12l9-6zM18 6v12"/>'))),
    h("div", { class: "mrow" },
      btn("Volume down", "volume_down", svg('<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 12h4"/>')),
      btn("Mute", "mute", svg('<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 9.5l5 5M21 9.5l-5 5"/>')),
      btn("Volume up", "volume_up", svg('<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 12h5M18.5 9.5v5"/>'))));
}

// System gauges
function systemPanel(p: Panel): HTMLElement {
  const box = h("div", { class: "gauges" });
  const mk = (label: string) => { const c = document.createElement("canvas"); c.width = c.height = 220; const cell = h("div", { class: "gauge" }, c, h("small", {}, label)); box.append(cell); return c; };
  (p as Panel & { canvases?: HTMLCanvasElement[] }).canvases = [mk("CPU"), mk("MEMORY"), mk("DISK"), mk("NETWORK")];
  return box;
}
function systemTick(p: Panel) {
  const s = opts.getStats();
  const cs = (p as Panel & { canvases?: HTMLCanvasElement[] }).canvases;
  if (!s || !cs) return;
  const vals: [number, string][] = [
    [s.cpu / 100, `${s.cpu.toFixed(0)}%`],
    [s.mem_used_gb / Math.max(s.mem_total_gb, 0.1), `${s.mem_used_gb.toFixed(1)}G`],
    [s.disk_used_gb / Math.max(s.disk_total_gb, 0.1), `${Math.round((s.disk_used_gb / Math.max(s.disk_total_gb, 0.1)) * 100)}%`],
    [Math.min(1, s.net_down_kbps / 20000), s.net_down_kbps > 1000 ? `${(s.net_down_kbps / 1000).toFixed(1)}M` : `${s.net_down_kbps.toFixed(0)}k`],
  ];
  const acc = getComputedStyle(p.el).getPropertyValue("--a").trim() || "90,216,255";
  cs.forEach((c, i) => {
    const g = c.getContext("2d")!; const [v, label] = vals[i];
    g.clearRect(0, 0, 220, 220); g.lineCap = "round";
    g.lineWidth = 14; g.strokeStyle = `rgba(${acc},.15)`; g.beginPath(); g.arc(110, 110, 84, Math.PI * 0.75, Math.PI * 2.25); g.stroke();
    const col = v > 0.85 ? "255,77,46" : v > 0.65 ? "255,176,64" : acc;
    g.strokeStyle = `rgba(${col},.95)`; g.beginPath(); g.arc(110, 110, 84, Math.PI * 0.75, Math.PI * (0.75 + 1.5 * Math.max(0.01, Math.min(1, v)))); g.stroke();
    g.fillStyle = "#eaf8ff"; g.font = "600 40px Cascadia Mono, Consolas, monospace"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(label, 110, 112);
  });
}

// Apps & everything
const APPS: [string, string][] = [
  ["YouTube", "youtube"], ["Spotify", "spotify"], ["Discord", "discord"], ["WhatsApp", "whatsapp"], ["Gmail", "gmail"], ["ChatGPT", "chatgpt"],
  ["Claude", "claude"], ["GitHub", "github"], ["Netflix", "netflix"], ["Google Maps", "google maps"], ["Calendar", "calendar"], ["Translate", "translate"],
  ["Files", "file explorer"], ["Calculator", "calculator"], ["Notepad", "notepad"], ["Terminal", "terminal"], ["Task Manager", "task manager"], ["Settings", "settings"],
];
function appsPanel(): HTMLElement {
  const status = h("p", { class: "note" }, "");
  const panels = defs.filter((d) => d.id !== "apps");
  return h("div", { class: "everything" },
    h("small", { class: "sec" }, "HOLO PANELS"),
    h("div", { class: "tiles" }, ...panels.map((d) => h("button", { class: "tile", "data-hand": "1", onclick: () => openPanel(d.id) }, h("span", { html: d.icon }), d.title)),
      h("button", { class: "tile", "data-hand": "1", onclick: () => opts.onTab("radar") }, h("span", { html: IC.radar }), "Network radar"),
      h("button", { class: "tile", "data-hand": "1", onclick: () => opts.onTab("face") }, h("span", { html: IC.system }), "Face ID")),
    h("small", { class: "sec" }, "APPS AND WEBSITES"),
    h("div", { class: "tiles apps" }, ...APPS.map(([label, target]) => h("button", { class: "tile", "data-hand": "1", onclick: async () => {
      status.textContent = `Opening ${label}…`;
      try { await call("launch_target", { target }); status.textContent = `Opened ${label}.`; } catch (e) { status.textContent = String(e); }
    } }, h("i", {}, label.slice(0, 2).toUpperCase()), label))),
    status);
}

// Weather (Open-Meteo, free, no key)
const WMO: Record<number, string> = { 0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Cloudy", 45: "Fog", 48: "Fog", 51: "Drizzle", 53: "Drizzle", 55: "Drizzle", 61: "Light rain", 63: "Rain", 65: "Heavy rain", 71: "Snow", 73: "Snow", 75: "Heavy snow", 80: "Showers", 81: "Showers", 82: "Heavy showers", 95: "Thunderstorm", 96: "Thunderstorm", 99: "Thunderstorm" };
function weatherPanel(): HTMLElement {
  const box = h("div", { class: "weather" }, h("p", { class: "note" }, "Loading…"));
  const home = opts.home;
  if (!home) { box.replaceChildren(h("p", { class: "note" }, "I don't know where you are, so there's no forecast.")); return box; }
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${home[0]}&longitude=${home[1]}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m&hourly=temperature_2m,weather_code&forecast_hours=12&timezone=auto`;
  fetch(url).then((r) => r.json()).then((d) => {
    const c = d.current;
    const hours = (d.hourly?.time ?? []).map((t: string, i: number) => [t.slice(11, 16), d.hourly.temperature_2m[i], d.hourly.weather_code[i]] as [string, number, number]).filter((_: unknown, i: number) => i % 2 === 0).slice(0, 6);
    box.replaceChildren(
      h("div", { class: "wnow" }, h("b", {}, `${Math.round(c.temperature_2m)}°`), h("span", {}, h("strong", {}, WMO[c.weather_code] ?? "—"), h("small", {}, `Feels ${Math.round(c.apparent_temperature)}° · wind ${Math.round(c.wind_speed_10m)} km/h · ${c.relative_humidity_2m}% humidity`))),
      h("div", { class: "whours" }, ...hours.map(([t, temp, code]: [string, number, number]) => h("div", {}, h("small", {}, t), h("b", {}, `${Math.round(temp)}°`), h("small", {}, (WMO[code] ?? "").split(" ")[0])))));
  }).catch(() => box.replaceChildren(h("p", { class: "note bad" }, "Couldn't load the forecast.")));
  return box;
}

// Notes
function notesPanel(): HTMLElement {
  let saved = "";
  try { saved = localStorage.getItem("murmur-holo-notes") ?? ""; } catch { /* storage off */ }
  const ta = h("textarea", { class: "hnotes", placeholder: "Type a note… it's kept on this PC.", "aria-label": "Notes" }) as HTMLTextAreaElement;
  ta.value = saved;
  ta.addEventListener("input", () => { try { localStorage.setItem("murmur-holo-notes", ta.value); } catch { /* storage off */ } });
  return ta;
}

// Timer
function timerPanel(): HTMLElement {
  let left = 5 * 60, running = false, last = 0, iv = 0;
  const big = h("div", { class: "tbig" });
  const fmt = () => { const m = Math.floor(left / 60), s = Math.floor(left % 60); big.textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`; };
  const startStop = h("button", { class: "hbtn-wide", "data-hand": "1" }, "START") as HTMLButtonElement;
  const tick = () => {
    const now = performance.now(); left = Math.max(0, left - (now - last) / 1000); last = now; fmt();
    if (left <= 0) { running = false; clearInterval(iv); startStop.textContent = "START"; big.classList.add("done"); opts.announce("Your timer is done."); }
  };
  startStop.onclick = () => {
    if (running) { running = false; clearInterval(iv); startStop.textContent = "START"; return; }
    if (left <= 0) left = 60;
    big.classList.remove("done"); running = true; last = performance.now(); iv = window.setInterval(tick, 250); startStop.textContent = "PAUSE";
  };
  const add = (s: number) => h("button", { class: "hchip", "data-hand": "1", onclick: () => { left = Math.max(0, left + s); fmt(); } }, s > 0 ? `+${s / 60}m` : `${s / 60}m`);
  fmt();
  return h("div", { class: "timer" }, big, h("div", { class: "chiprow" }, add(-60), add(60), add(300), add(600)),
    h("div", { class: "wbtns" }, startStop, h("button", { class: "hbtn-wide ghost", "data-hand": "1", onclick: () => { running = false; clearInterval(iv); left = 5 * 60; startStop.textContent = "START"; big.classList.remove("done"); fmt(); } }, "RESET")));
}

// Gestures
function helpPanel(): HTMLElement {
  const rows: [string, string][] = [
    ["POINT", "Aim with your index finger. The ring snaps to the nearest button and says PINCH"],
    ["PINCH", "Press the button you're aiming at. Nothing happens without a pinch"],
    ["PINCH + DRAG", "Move a window, a part on the bench, the hologram, or slide a slider"],
    ["QUICK PINCH ON A PART", "Flip it to see what it does, how to reuse it and any warning"],
    ["DROP ON SALVAGE", "Add that part to your Workshop inventory"],
    ["TWO-HAND PINCH", "On the hologram: scale and turn it. On a window: resize it"],
    ["PALM SWEEP", "Spin the hologram to inspect it; a fast sweep switches hologram"],
    ["FIST, HOLD", "Reset the hologram's position, size and spin"],
    ["✌ PEACE", "Lay out the parts of your last hardware scan, or gather them away"],
    ["3 FINGERS", "Open your missions"],
    ["👍 THUMBS UP", "Tick off the next objective of your active mission"],
    ["🤙 THUMB + PINKY", "Show your Workshop 3D model as the hologram"],
    ["OPEN PALM, HOLD", "Open the ring menu"],
    ["🙌 BOTH PALMS", "Close every window"],
  ];
  return h("div", { class: "help" }, ...rows.map(([a, b]) => h("div", {}, h("b", {}, a), h("span", {}, b))));
}

// ───────────── dock and ring menu ─────────────

// ───────────── hardware bench: the parts from a hardware scan, floating on the desk ─────────────
// Each part is a chip you can pinch and drag. A quick pinch-and-release flips it to show
// details. Drop chips on the SALVAGE bin to add them to your Workshop inventory.
interface HwPart { name: string; part_number: string; group: string; function: string; confirmed: boolean; reuse: string; how_to_reuse: string; hazard: string }
interface HwScan { identity: { name: string; category: string }; components: HwPart[] }
interface Chip { el: HTMLElement; x: number; y: number; part: HwPart; flipped: boolean; device: string }
const chips: Chip[] = [];
let bench: { name: string; x: number; y: number; el: HTMLElement } | null = null;
let bin: HTMLElement | null = null;
const GROUP_IC: Record<string, string> = { power: "⚡", processing: "▣", memory: "▤", sensors: "◉", input: "◎", output: "◈", display: "▭", connectivity: "⌁", mechanical: "⚙", other: "◇" };
function latestScans(): HwScan[] { try { return (JSON.parse(localStorage.getItem("murmur-hwscans") ?? "[]") as { scan: HwScan }[]).map((x) => x.scan); } catch { return []; } }
function placeChip(c: Chip) {
  const W = opts.stage.clientWidth, H = opts.stage.clientHeight;
  c.x = Math.max(70, Math.min(W - 70, c.x)); c.y = Math.max(40, Math.min(H - 110, c.y));
  c.el.style.transform = `translate(${c.x}px, ${c.y}px) translate(-50%, -50%)`;
}
function chipBody(c: Chip) {
  const p = c.part;
  c.el.replaceChildren(
    ...(c.flipped
      ? [h("b", {}, p.name), p.part_number ? h("code", {}, p.part_number) : null, h("small", {}, p.function), p.how_to_reuse ? h("small", { class: "hint" }, "♻ " + p.how_to_reuse) : null, p.hazard ? h("small", { class: "warn" }, "⚠ " + p.hazard) : null]
      : [h("div", { class: "hpic" }, h("img", { src: partPicture(p.name, p.group), alt: "", draggable: "false" }), h("i", {}, GROUP_IC[p.group] ?? "◇")), h("b", {}, p.name), h("small", {}, `${p.confirmed ? "CONFIRMED" : "LIKELY"} · ${p.reuse === "easy" ? "EASY REUSE" : p.reuse === "possible" ? "REUSE W/ WORK" : "NOT REUSABLE"}`)]).filter((x): x is HTMLElement => !!x));
  c.el.className = `hpart reuse-${p.reuse}${p.confirmed ? " ok" : ""}${c.flipped ? " flipped" : ""}`;
}
/** Lay a scan's parts out around the device, like an exploded view. */
export function explodeParts(scan?: HwScan) {
  const s = scan ?? latestScans()[0];
  if (!s) { opts.announce("Scan something in the Vision tab first."); return false; }
  clearBench();
  const W = opts.stage.clientWidth, H = opts.stage.clientHeight;
  const cx = W / 2, cy = H * 0.44;
  const el = h("div", { class: "hcore", "aria-label": s.identity.name }, h("small", {}, (s.identity.category || "device").toUpperCase()), h("b", {}, s.identity.name));
  layer.append(el);
  bench = { name: s.identity.name, x: cx, y: cy, el };
  el.style.transform = `translate(${cx}px, ${cy}px) translate(-50%, -50%)`;
  const parts = s.components.slice(0, 16);
  const rx = Math.min(W * 0.36, 520), ry = Math.min(H * 0.32, 300);
  parts.forEach((part, i) => {
    const a = -Math.PI / 2 + (i / parts.length) * Math.PI * 2;
    const c: Chip = { el: h("div", { class: "hpart", role: "button", tabindex: "0", "aria-label": part.name }), x: cx, y: cy, part, flipped: false, device: s.identity.name };
    chipBody(c);
    layer.append(c.el);
    chips.push(c);
    placeChip(c);
    // fly out from the device
    setTimeout(() => { c.x = cx + Math.cos(a) * rx; c.y = cy + Math.sin(a) * ry; c.el.classList.add("fly"); placeChip(c); setTimeout(() => c.el.classList.remove("fly"), 700); }, 40 + i * 45);
    c.el.addEventListener("click", () => { c.flipped = !c.flipped; chipBody(c); });
    c.el.addEventListener("pointerdown", (e) => mouseChip(c, e));
  });
  bin = h("div", { class: "hbin", "aria-label": "Salvage bin" }, h("i", {}, "♻"), h("b", {}, "SALVAGE"), h("small", {}, "drop parts here"));
  layer.append(bin);
  return true;
}
export const hasBench = () => chips.length > 0;
export function clearBench() {
  for (const c of chips) c.el.remove();
  chips.length = 0;
  bench?.el.remove(); bench = null;
  bin?.remove(); bin = null;
}
function overBin(x: number, y: number) {
  if (!bin) return false;
  const r = bin.getBoundingClientRect(), sr = opts.stage.getBoundingClientRect();
  return x > r.left - sr.left - 20 && x < r.right - sr.left + 20 && y > r.top - sr.top - 20 && y < r.bottom - sr.top + 20;
}
async function salvage(c: Chip) {
  c.el.classList.add("salvaged");
  bin?.classList.add("gulp"); setTimeout(() => bin?.classList.remove("gulp"), 500);
  const p = c.part;
  try { await call("brain_put", { kind: "item", item: { name: p.part_number ? `${p.name} (${p.part_number})` : p.name, kind: "component", qty: 1, unit: "", location: "", project: `From ${c.device}`, notes: p.how_to_reuse } }); } catch { /* browser preview */ }
  setTimeout(() => { c.el.remove(); chips.splice(chips.indexOf(c), 1); }, 380);
}
function mouseChip(c: Chip, e: PointerEvent) {
  const sx = e.clientX, sy = e.clientY, x0 = c.x, y0 = c.y;
  let moved = false;
  const mv = (ev: PointerEvent) => { const dx = ev.clientX - sx, dy = ev.clientY - sy; if (Math.hypot(dx, dy) > 4) moved = true; c.x = x0 + dx; c.y = y0 + dy; placeChip(c); };
  const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); if (moved) { c.el.addEventListener("click", stop, { capture: true, once: true }); if (overBin(c.x, c.y)) void salvage(c); } };
  const stop = (ev: Event) => ev.stopPropagation();
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
}
function chipAt(x: number, y: number): Chip | null {
  let best: Chip | null = null, bd = 60 * (opts.stage.clientWidth / 1400 + 0.5);
  for (const c of chips) { const d = Math.hypot(c.x - x, c.y - y); if (d < bd) { bd = d; best = c; } }
  return best;
}
/** Thin glowing lines from the device to each of its parts. */
export function drawBench(g: CanvasRenderingContext2D, accent: string, ui: number, now: number) {
  if (!bench || !chips.length) return;
  g.save();
  g.globalCompositeOperation = "lighter";
  for (const c of chips) {
    const col = c.part.reuse === "easy" ? "64,255,160" : c.part.reuse === "possible" ? accent : "150,170,190";
    const mx = (bench.x + c.x) / 2, my = (bench.y + c.y) / 2 - 30 * ui;
    g.beginPath(); g.moveTo(bench.x, bench.y); g.quadraticCurveTo(mx, my, c.x, c.y);
    g.strokeStyle = `rgba(${col},.35)`; g.lineWidth = 1.2 * ui; g.setLineDash([6 * ui, 6 * ui]); g.lineDashOffset = -now / 40; g.stroke();
    // a pulse travelling along each link
    const t = ((now / 1600) + chips.indexOf(c) * 0.13) % 1;
    const px = (1 - t) * (1 - t) * bench.x + 2 * (1 - t) * t * mx + t * t * c.x, py = (1 - t) * (1 - t) * bench.y + 2 * (1 - t) * t * my + t * t * c.y;
    g.setLineDash([]); g.beginPath(); g.arc(px, py, 2.4 * ui, 0, Math.PI * 2); g.fillStyle = `rgba(${col},.9)`; g.fill();
  }
  g.restore();
}

// ───────────── more desk windows ─────────────
function hardwarePanel(): HTMLElement {
  const box = h("div", { class: "hp-list" });
  const paint = () => {
    const scans = latestScans().slice(0, 6);
    box.replaceChildren(
      ...(scans.length ? scans.map((sc) => h("button", { class: "hp-row", "data-hand": "1", onclick: () => explodeParts(sc) }, h("b", {}, sc.identity.name), h("small", {}, `${sc.components.length} parts · lay them out`))) : [h("p", { class: "hp-muted" }, "No scans yet. Scan a device in the Vision tab, then lay its parts out here.")]),
      h("div", { class: "hp-btns" },
        h("button", { class: "hp-b", "data-hand": "1", onclick: () => { const ok = [...chips].filter((c) => c.part.reuse !== "no"); ok.forEach((c, i) => setTimeout(() => void salvage(c), i * 120)); } }, "SALVAGE REUSABLE"),
        h("button", { class: "hp-b", "data-hand": "1", onclick: clearBench }, "CLEAR BENCH"),
        h("button", { class: "hp-b", "data-hand": "1", onclick: () => opts.onTab("vision") }, "NEW SCAN")));
  };
  paint();
  window.addEventListener("storage", paint);
  return box;
}
function modelPanel(): HTMLElement {
  let name = "";
  try { name = JSON.parse(localStorage.getItem("murmur-workshop-model") ?? "null")?.name ?? ""; } catch { name = ""; }
  return h("div", { class: "hp-list" },
    h("p", { class: "hp-muted" }, name ? `Your latest Workshop model: ${name}. Pinch it to move, pinch with both hands to turn and resize, swipe to switch holograms.` : "No Workshop model yet."),
    h("div", { class: "hp-btns" },
      h("button", { class: "hp-b", "data-hand": "1", onclick: () => opts.showModel() }, "SHOW MY MODEL"),
      h("button", { class: "hp-b", "data-hand": "1", onclick: () => opts.onTab("workshop") }, "OPEN WORKSHOP")));
}
interface Mission { id: string; title: string; objectives: { text: string; done: boolean }[]; status: string }
function missionsPanel(): HTMLElement {
  const box = h("div", { class: "hp-list" });
  const paint = async () => {
    let ms: Mission[] = [];
    try { ms = (await call<{ missions: Mission[] }>("brain_get")).missions.filter((m) => m.status === "active").slice(0, 3); } catch { ms = []; }
    box.replaceChildren(...(ms.length ? ms.map((m) => {
      const done = m.objectives.filter((o) => o.done).length;
      return h("div", { class: "hp-mission" }, h("b", {}, m.title), h("div", { class: "hp-meter" }, h("i", { style: `width:${m.objectives.length ? (done / m.objectives.length) * 100 : 0}%` })),
        ...m.objectives.slice(0, 6).map((o, i) => h("button", { class: "hp-obj" + (o.done ? " done" : ""), "data-hand": "1", onclick: async () => { const objectives = m.objectives.map((x, k) => (k === i ? { ...x, done: !x.done } : x)); await call("brain_put", { kind: "mission", item: { ...m, objectives } }).catch(() => {}); void paint(); } }, (o.done ? "☑ " : "☐ ") + o.text)));
    }) : [h("p", { class: "hp-muted" }, "No active missions. Say \"new mission …\".")]));
  };
  void paint();
  void on("brain-changed", () => void paint());
  return box;
}
interface Proto { id: string; name: string; steps: unknown[] }
function protocolsPanel(): HTMLElement {
  const box = h("div", { class: "hp-grid" });
  void call<{ protocols: Proto[] }>("brain_get").then((b) => box.replaceChildren(...b.protocols.map((p) => h("button", { class: "hp-proto", "data-hand": "1", onclick: () => { void call("protocol_run", { id: p.id }).catch(() => {}); opts.announce(`${p.name} engaged.`); } }, h("b", {}, p.name), h("small", {}, `${p.steps.length} steps`))))).catch(() => {});
  return box;
}
interface Agent { id: string; name: string; kind: string; progress: number; status: string }
function agentsPanel(): HTMLElement {
  const box = h("div", { class: "hp-list" });
  const paint = (list: Agent[]) => box.replaceChildren(...(list.length ? list.slice(-6).reverse().map((a) => h("div", { class: `hp-agent st-${a.status}` }, h("b", {}, a.name), h("div", { class: "hp-meter" }, h("i", { style: `width:${(a.status === "running" ? a.progress : 1) * 100}%` })), h("small", {}, `${a.kind.toUpperCase()} · ${a.status}`))) : [h("p", { class: "hp-muted" }, "Nothing running.")]));
  void call<Agent[]>("agents_list").then(paint).catch(() => paint([]));
  void on<Agent[]>("agents", paint);
  return box;
}

function paintDock() {
  if (!dock) return;
  dock.replaceChildren(
    h("button", { class: "dk all", "data-hand": "1", "aria-label": "Everything", title: "Everything", html: IC.all, onclick: () => openPanel("apps") }),
    ...defs.filter((d) => d.id !== "apps").map((d) => h("button", { class: "dk" + (open.has(d.id) ? " on" : ""), "data-hand": "1", "aria-label": d.title, title: d.title, html: d.icon, onclick: () => (open.has(d.id) ? closePanel(d.id) : openPanel(d.id)) })),
    h("button", { class: "dk x", "data-hand": "1", "aria-label": "Close all panels", title: "Close all panels", html: IC.close, onclick: closeAllPanels }));
}
let ringOpenAt = 0;
function showRing(x: number, y: number) {
  const items = ["hardware", "model", "missions", "protocols", "system", "notes", "timer", "apps"];
  const R = 104;
  ring.replaceChildren(...items.map((id, i) => {
    const d = defs.find((x) => x.id === id)!;
    const a = -Math.PI / 2 + (i / items.length) * Math.PI * 2;
    return h("button", { class: "rg", "data-hand": "1", "aria-label": d.title, style: `left:${Math.cos(a) * R}px;top:${Math.sin(a) * R}px`, html: d.icon, onclick: () => { openPanel(id); hideRing(); } });
  }), h("span", { class: "rg-c" }, "MENU"));
  const W = opts.stage.clientWidth, H = opts.stage.clientHeight;
  ring.style.left = `${Math.max(130, Math.min(W - 130, x))}px`;
  ring.style.top = `${Math.max(130, Math.min(H - 150, y))}px`;
  ring.classList.add("on");
  ringOpenAt = performance.now();
}
function hideRing() { ring.classList.remove("on"); }

// ───────────── hand interaction ─────────────
// Pointing only aims (the button lights up); a pinch is what presses, so nothing opens by
// accident. The cursor snaps to a nearby button, so you don't need to be pixel-perfect.
interface HandMem { chip?: { c: Chip; dx: number; dy: number; sx: number; sy: number; t0: number; moved: boolean } | null; hover: HTMLElement | null; drag: { p: Panel; dx: number; dy: number } | null; slide: HTMLElement | null; wasPinch: boolean; stillSince: number; stillAt: [number, number] }
const mem = new WeakMap<object, HandMem>();
let twoHand: { p: Panel; d0: number; w0: number; h0: number } | null = null;
let cursors: { x: number; y: number; hot: boolean; pinch: boolean }[] = [];
const SNAP = 38;

function targetAt(x: number, y: number): HTMLElement | null {
  const r = opts.stage.getBoundingClientRect();
  const el = document.elementFromPoint(r.left + x, r.top + y) as HTMLElement | null;
  const direct = el && layer.parentElement?.contains(el) ? el.closest<HTMLElement>("[data-hand],[data-slider],.hp,.dock,.ring") : null;
  if (direct?.matches("[data-hand],[data-slider]")) return direct;
  // magnetic aim: the nearest button within a short reach
  let best: HTMLElement | null = null, bd = SNAP * (opts.stage.clientWidth / 1200 + 0.4);
  for (const b of opts.stage.querySelectorAll<HTMLElement>("[data-hand],[data-slider]")) {
    if (!b.offsetParent) continue;
    const q = b.getBoundingClientRect();
    const dx = Math.max(q.left - r.left - x, 0, x - (q.right - r.left)), dy = Math.max(q.top - r.top - y, 0, y - (q.bottom - r.top));
    const d = Math.hypot(dx, dy);
    if (d < bd) { bd = d; best = b; }
  }
  return best ?? direct;
}
function slideTo(el: HTMLElement, clientX: number, final: boolean) {
  const q = el.getBoundingClientRect();
  const f = Math.max(0, Math.min(1, (clientX - q.left) / q.width));
  el.dispatchEvent(new CustomEvent("hand-slide", { detail: { f, final } }));
}

/** Runs every frame in Holo Desk. Returns the hands that are busy with panels, so they don't grab holograms. */
export function handStep(hands: HandIn[], now: number): Set<object> {
  const busy = new Set<object>();
  cursors = [];
  const sr = opts.stage.getBoundingClientRect();
  const pinchedPanels: { hand: HandIn; p: Panel }[] = [];
  for (const hd of hands) {
    let m = mem.get(hd.key);
    if (!m) { m = { hover: null, drag: null, slide: null, wasPinch: false, stillSince: now, stillAt: hd.palm }; mem.set(hd.key, m); }
    const [x, y] = hd.tip;
    const pinchStart = hd.pinch && !m.wasPinch;
    // while pinching, keep the thing you were aiming at (the fingertip moves as you pinch)
    const t = hd.pinch && !pinchStart ? m.hover : targetAt(x, y);
    const btn = t?.matches("[data-hand],[data-slider]") ? t : null;
    const panelEl = (t?.closest(".hp") ?? (document.elementFromPoint(sr.left + x, sr.top + y) as HTMLElement | null)?.closest(".hp")) as HTMLElement | null;
    const panel = panelEl ? [...open.values()].find((p) => p.el === panelEl) ?? null : null;

    if (m.chip) {
      const c = m.chip;
      if (hd.pinch) {
        c.c.x = hd.pinchAt[0] + c.dx; c.c.y = hd.pinchAt[1] + c.dy; placeChip(c.c); busy.add(hd.key);
        if (Math.hypot(hd.pinchAt[0] - c.sx, hd.pinchAt[1] - c.sy) > 12) c.moved = true;
        bin?.classList.toggle("hot", overBin(c.c.x, c.c.y));
      } else {
        c.c.el.classList.remove("held");
        if (!c.moved && now - c.t0 < 450) { c.c.flipped = !c.c.flipped; chipBody(c.c); }
        else if (overBin(c.c.x, c.c.y)) void salvage(c.c);
        bin?.classList.remove("hot");
        m.chip = null;
      }
      m.wasPinch = hd.pinch;
      cursors.push({ x: hd.pinchAt[0], y: hd.pinchAt[1], hot: true, pinch: hd.pinch });
      continue;
    }
    const chipHit = pinchStart && !btn ? chipAt(hd.pinchAt[0], hd.pinchAt[1]) : null;
    if (chipHit) {
      m.chip = { c: chipHit, dx: chipHit.x - hd.pinchAt[0], dy: chipHit.y - hd.pinchAt[1], sx: hd.pinchAt[0], sy: hd.pinchAt[1], t0: now, moved: false };
      chipHit.el.classList.add("held"); chipHit.el.style.zIndex = String(++z); busy.add(hd.key);
      m.wasPinch = hd.pinch;
      continue;
    }
    if (!hd.pinch && chipAt(x, y)) { busy.add(hd.key); }
    if (m.slide) {
      if (hd.pinch) { slideTo(m.slide, sr.left + hd.pinchAt[0], false); busy.add(hd.key); }
      else { slideTo(m.slide, sr.left + hd.pinchAt[0], true); m.slide = null; }
    } else if (m.drag) {
      if (hd.pinch) { m.drag.p.x = hd.pinchAt[0] + m.drag.dx; m.drag.p.y = hd.pinchAt[1] + m.drag.dy; place(m.drag.p); busy.add(hd.key); }
      else { m.drag.p.el.classList.remove("dragging"); m.drag = null; }
    } else if (pinchStart && btn?.matches("[data-slider]")) {
      m.slide = btn; slideTo(btn, sr.left + hd.pinchAt[0], false); busy.add(hd.key);
    } else if (pinchStart && btn) {
      btn.classList.add("hand-press"); setTimeout(() => btn.classList.remove("hand-press"), 220);
      btn.click(); busy.add(hd.key);
    } else if (pinchStart && panel) {
      focusPanel(panel); m.drag = { p: panel, dx: panel.x - hd.pinchAt[0], dy: panel.y - hd.pinchAt[1] }; panel.el.classList.add("dragging"); busy.add(hd.key);
    }
    if (hd.pinch && panel) { pinchedPanels.push({ hand: hd, p: panel }); busy.add(hd.key); }
    if (t || panel) busy.add(hd.key);

    if (!hd.pinch || pinchStart) {
      if (m.hover !== btn) { m.hover?.classList.remove("hand-hover"); m.hover = btn; btn?.classList.add("hand-hover"); }
    }
    // the cursor jumps to the button it's aiming at, so you can see what a pinch will press
    let cx = x, cy = y;
    if (btn && !m.slide) { const q = btn.getBoundingClientRect(); cx = q.left - sr.left + q.width / 2; cy = q.top - sr.top + q.height / 2; }
    cursors.push({ x: cx, y: cy, hot: !!btn, pinch: hd.pinch });

    // open palm held still → ring menu (its buttons still need a pinch)
    const moved = Math.hypot(hd.palm[0] - m.stillAt[0], hd.palm[1] - m.stillAt[1]);
    if (!hd.open || moved > opts.stage.clientWidth * 0.03 || t || panel) { m.stillSince = now; m.stillAt = hd.palm; }
    else if (now - m.stillSince > 1200 && !ring.classList.contains("on")) { showRing(hd.palm[0], hd.palm[1] - 40); m.stillSince = now + 1e9; }
    m.wasPinch = hd.pinch;
  }
  // two hands pinching the same panel → resize
  if (pinchedPanels.length === 2 && pinchedPanels[0].p === pinchedPanels[1].p) {
    const p = pinchedPanels[0].p;
    const d = Math.hypot(pinchedPanels[0].hand.pinchAt[0] - pinchedPanels[1].hand.pinchAt[0], pinchedPanels[0].hand.pinchAt[1] - pinchedPanels[1].hand.pinchAt[1]);
    if (!twoHand || twoHand.p !== p) twoHand = { p, d0: d, w0: p.w, h0: p.h };
    const k = d / Math.max(20, twoHand.d0);
    p.w = twoHand.w0 * k; p.h = twoHand.h0 * k; place(p);
    for (const ph of pinchedPanels) { const mm = mem.get(ph.hand.key); if (mm) mm.drag = null; }
  } else twoHand = null;
  if (ring.classList.contains("on") && now - ringOpenAt > 6000 && !ring.querySelector(".hand-hover")) hideRing();
  return busy;
}

/** Fingertip cursors: a ring that snaps onto the button a pinch would press. */
export function drawCursors(g: CanvasRenderingContext2D, accent: string, ui: number) {
  for (const c of cursors) {
    const col = c.pinch ? "255,176,64" : accent;
    g.beginPath(); g.arc(c.x, c.y, (c.hot ? 16 : 10) * ui, 0, Math.PI * 2);
    g.strokeStyle = "rgba(0,0,0,.55)"; g.lineWidth = 5 * ui; g.stroke();
    g.strokeStyle = `rgba(${col},1)`; g.lineWidth = 2.5 * ui; g.stroke();
    g.beginPath(); g.arc(c.x, c.y, 3 * ui, 0, Math.PI * 2); g.fillStyle = `rgba(${col},1)`; g.fill();
    if (c.hot && !c.pinch) {
      g.font = `700 ${10 * ui}px Cascadia Mono, Consolas, monospace`; g.fillStyle = `rgba(${col},1)`;
      g.fillText("PINCH", c.x + 20 * ui, c.y + 4 * ui);
    }
  }
}

export function tick(now: number) { for (const p of open.values()) p.def.tick?.(p, now); }

export function initPanels(o: Opts) {
  opts = o;
  layer = h("div", { class: "hp-layer" });
  dock = h("nav", { class: "dock", "aria-label": "Holo Desk apps" });
  ring = h("div", { class: "ring", "aria-label": "Menu" });
  o.stage.append(layer, ring, dock);
  defs = [
    { id: "apps", title: "Everything", icon: IC.all, w: 470, h: 470, build: appsPanel },
    { id: "youtube", title: "YouTube", icon: IC.youtube, w: 460, h: 500, build: youtubePanel, onClose: () => { ytSearch = null; } },
    { id: "music", title: "Music", icon: IC.music, w: 300, h: 260, build: musicPanel },
    { id: "system", title: "System", icon: IC.system, w: 340, h: 340, build: (p) => { const el = systemPanel(p); setTimeout(() => systemTick(p), 0); return el; } },
    { id: "weather", title: "Weather", icon: IC.weather, w: 360, h: 230, build: weatherPanel },
    { id: "notes", title: "Notes", icon: IC.notes, w: 320, h: 280, build: notesPanel },
    { id: "timer", title: "Timer", icon: IC.timer, w: 300, h: 270, build: timerPanel },
    { id: "hardware", title: "Hardware bench", icon: IC.parts, w: 340, h: 360, build: hardwarePanel },
    { id: "model", title: "3D model", icon: IC.model, w: 320, h: 220, build: modelPanel },
    { id: "missions", title: "Missions", icon: IC.missions, w: 340, h: 380, build: missionsPanel },
    { id: "protocols", title: "Protocols", icon: IC.protocols, w: 340, h: 260, build: protocolsPanel },
    { id: "agents", title: "Running now", icon: IC.agents, w: 320, h: 300, build: agentsPanel },
    { id: "help", title: "Gestures", icon: IC.help, w: 420, h: 500, build: helpPanel },
  ];
  // the system panel redraws twice a second
  setInterval(() => { const p = open.get("system"); if (p) systemTick(p); }, 1000);
  paintDock();
  new ResizeObserver(() => { for (const p of open.values()) place(p); }).observe(o.stage);
}
