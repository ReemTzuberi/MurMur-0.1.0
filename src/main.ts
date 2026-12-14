import "./styles.css";
import { call, on, windowAction, inTauri, type Entry, type ModelInfo, type OllamaStatus, type Progress, type PullProgress, type Settings, type WakeInfo } from "./api";

// ───────────────────────── error capture ─────────────────────────
function reportError(what: string) {
  void call("log_js", { msg: what }).catch(() => {});
  let bar = document.getElementById("fatal");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "fatal";
    bar.style.cssText = "position:fixed;left:12px;right:12px;bottom:12px;z-index:999;padding:12px 16px;border-radius:12px;background:#b4233f;color:#fff;font:13px/1.4 ui-monospace,monospace;white-space:pre-wrap;user-select:text";
    document.body.append(bar);
  }
  bar.textContent = "Something went wrong (saved to murmur.log):\n" + what;
}
window.addEventListener("error", (e) => reportError(`${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener("unhandledrejection", (e) => reportError(`unhandled: ${String((e as PromiseRejectionEvent).reason)}`));
void call("log_js", { msg: "main window loaded" }).catch(() => {});

// ───────────────────────── tiny DOM helpers ─────────────────────────
type Kid = Node | string | null | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids) if (kid !== null && kid !== false && kid !== undefined) el.append(kid);
  return el;
}
const svg = (d: string, extra = "") => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
const I = {
  home: svg('<path d="M3.5 10.8 12 4l8.5 6.8V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19z"/><path d="M9.5 20.5v-6h5v6"/>'),
  history: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  book: svg('<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 14.5a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h0a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5h0a1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v0a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
  copy: svg('<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>'),
  trash: svg('<path d="M4.5 7h15M10 7V4.5h4V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/>'),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  min: svg('<path d="M6 12h12"/>', 'width="14" height="14"'),
  x: svg('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>', 'width="14" height="14"'),
  spark: svg('<path d="M12 3.5l1.7 4.6 4.8 1.9-4.8 1.9L12 16.5l-1.7-4.6L5.5 10l4.8-1.9z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>'),
  holo: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/><circle cx="12" cy="12" r="7.5" stroke-dasharray="3 3"/>'),
  camera: svg('<path d="M4 8.5A2 2 0 0 1 6 6.5h2l1.5-2h5l1.5 2h2a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.5"/>'),
  lock: svg('<rect x="5" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>'),
  send: svg('<path d="M4 12l15.5-7.5L15 20l-3-6.5z"/><path d="M12 13.5l7.5-9"/>'),
  bolt: svg('<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>'),
};

// ───────────────────────── state ─────────────────────────
type View = "home" | "assistant" | "jarvis" | "history" | "dictionary" | "settings" | "profile";
let view: View = "home";
let settings: Settings;
let history: Entry[] = [];
let models: ModelInfo[] = [];
const progress = new Map<string, Progress>();
const downloading = new Set<string>();
let query = "";
let recording = false; // hotkey capture

const root = document.getElementById("app")!;
const main = h("main", { class: "main", id: "main" });
const sideStatus = h("div", { class: "side-foot" });
const navEls = new Map<View, HTMLElement>();

// ───────────────────────── formatting ─────────────────────────
const KEYNAME: Record<string, string> = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", super: "Win", meta: "Win", cmd: "Win" };
function keyLabel(k: string) {
  if (KEYNAME[k.toLowerCase()]) return KEYNAME[k.toLowerCase()];
  return k.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Arrow/, "");
}
function keycaps(hotkey: string, lg = false) {
  const wrap = h("span", { class: "keys" + (lg ? " lg" : "") });
  hotkey.split("+").forEach((k, i) => {
    if (i) wrap.append(h("span", { class: "plus" }, "+"));
    wrap.append(h("span", { class: "key" }, keyLabel(k)));
  });
  return wrap;
}
const dayKey = (t: number) => new Date(t).toDateString();
function dayLabel(t: number) {
  const d = new Date(t), today = new Date();
  if (d.toDateString() === today.toDateString()) return "Today";
  const y = new Date(today.getTime() - 86400000);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}
const timeLabel = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
function toast(msg: string, err = false) {
  const t = h("div", { class: "toast" + (err ? " err" : "") }, msg);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add("show"));
  setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 500); }, err ? 4200 : 2000);
}
function fmtMin(m: number) {
  if (m < 1) return "0m";
  const hh = Math.floor(m / 60), mm = Math.round(m % 60);
  return hh ? `${hh}h ${mm}m` : `${mm}m`;
}
async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Couldn't copy", true); }
}
async function persist(patch: Partial<Settings>) {
  try { settings = await call<Settings>("save_settings", { settings: { ...settings, ...patch } }); }
  catch (e) { toast(String(e), true); throw e; }
}

// ───────────────────────── orb ─────────────────────────
const live = new Set<() => boolean>();
function orb(extra = ""): HTMLElement {
  const wrap = h("div", { class: "orb-wrap " + extra, "aria-hidden": "true" });
  const cv = h("canvas");
  const o = h("div", { class: "orb" });
  wrap.append(cv, o);
  const ctx = cv.getContext("2d")!;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  let t = 0;
  const tick = () => {
    if (!wrap.isConnected) return false;
    const r = wrap.getBoundingClientRect();
    if (cv.width !== Math.round(r.width * dpr)) { cv.width = r.width * dpr; cv.height = r.height * dpr; }
    const w = cv.width, c = w / 2, base = w * 0.385; t += 0.012;
    ctx.clearRect(0, 0, w, w);
    const lvl = parseFloat(wrap.style.getPropertyValue("--lvl") || "0");
    for (let k = 0; k < 3; k++) {
      ctx.beginPath();
      for (let i = 0; i <= 160; i++) {
        const a = (i / 160) * Math.PI * 2;
        const n = Math.sin(a * 3 + t * (1.4 + k * 0.4) + k) * 0.5 + Math.sin(a * 5 - t * 1.1 + k * 2) * 0.35 + Math.sin(a * 8 + t * 2) * 0.15;
        const rr = base + w * (0.022 + lvl * 0.03) * (k + 1) * n + k * w * 0.012;
        const x = c + Math.cos(a) * rr, y = c + Math.sin(a) * rr;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = ["rgba(255,255,255,.95)", "rgba(124,92,255,.55)", "rgba(92,176,255,.55)"][k];
      ctx.lineWidth = w * 0.0045; ctx.stroke();
    }
    return true;
  };
  live.add(tick);
  return wrap;
}
(function loop() { for (const f of [...live]) if (!f()) live.delete(f); requestAnimationFrame(loop); })();

// ───────────────────────── shell ─────────────────────────
const NAV: [View, string, string][] = [["home", "Home", I.home], ["assistant", "Assistant", I.spark], ["jarvis", "Jarvis", I.holo], ["history", "History", I.history], ["dictionary", "Dictionary", I.book], ["settings", "Settings", I.gear]];

function buildShell() {
  const logoOrb = h("i", { style: "width:20px;height:20px;border-radius:50%;background:radial-gradient(circle at 30% 25%,#fff 0 12%,#5cb0ff 40%,#0a74ff 75%);box-shadow:0 0 0 1px rgba(10,116,255,.25),0 3px 10px rgba(10,116,255,.4)" });
  const titlebar = h("header", { class: "titlebar", "data-tauri-drag-region": "" },
    h("div", { class: "brand" }, logoOrb, "Murmur"),
    h("div", { class: "tb-btns" },
      h("button", { class: "tb-btn", "aria-label": "Minimize", html: I.min, onclick: () => windowAction("minimize") }),
      h("button", { class: "tb-btn close", "aria-label": "Close to tray", html: I.x, onclick: () => windowAction("hide") })));
  const side = h("nav", { class: "side", "aria-label": "Main" }, navInd);
  for (const [v, label, icon] of NAV) {
    const b = h("button", { class: "nav", onclick: () => go(v), html: icon + `<span>${label}</span>` + (v === "jarvis" ? `<small class="nav-new">NEW</small>` : "") });
    navEls.set(v, b); side.append(b);
  }
  side.append(meBtn, sideStatus);
  renderMe();
  requestAnimationFrame(moveIndicator);
  root.replaceChildren(h("div", { class: "shell" }, titlebar, bodyEl));
  bodyEl.replaceChildren(side, main);
}

function renderStatus() {
  const m = models.find((x) => x.name === settings.model);
  const ready = !!m?.downloaded;
  sideStatus.replaceChildren(
    h("b", {}, h("i", { class: "dot" + (ready ? "" : " warn") }), ready ? "Ready" : "Needs a model"),
    h("span", {}, ready ? `${m!.label} · on this PC` : "Open Settings to download one"));
}

const navInd = h("i", { class: "nav-ind", "aria-hidden": "true" });
const meBtn = h("button", { class: "me", onclick: () => go("profile") });
function renderMe() {
  const named = !!settings.profile_name.trim();
  meBtn.replaceChildren(avatar(), h("span", {}, h("b", {}, named ? settings.profile_name : "Create your profile"), h("small", {}, named ? "Your profile" : "Make Murmur yours")));
  meBtn.setAttribute("aria-label", named ? `Your profile, ${settings.profile_name}` : "Create your profile");
}
function moveIndicator() {
  const el = navEls.get(view);
  navInd.style.opacity = el ? "1" : "0";
  if (el) navInd.style.transform = `translateY(${el.offsetTop}px)`;
  meBtn.classList.toggle("on", view === "profile");
}

const bodyEl = h("div", { class: "body" });
// The Jarvis view (3D, camera vision) is a big bundle, so it loads the first time you open it.
type HoloMod = typeof import("./holo");
let holoMod: Promise<HoloMod> | null = null;
function loadHolo(): Promise<HoloMod> {
  if (!holoMod) holoMod = import("./holo").then((m) => { bodyEl.append(m.holoRoot); return m; });
  return holoMod;
}
/** Opens the Jarvis view on a given tab (jarvis, desk, face, radar, face-enroll). */
function openJarvis(tab = "jarvis") {
  if (view === "jarvis") void loadHolo().then((m) => m.showHolo(tab));
  else { holoTab = tab; go("jarvis"); }
}
let holoTab = "jarvis";

function go(v: View) {
  if (v === "assistant" || v === "settings") void refreshAssistant().then(() => { if (view === v) render(); });
  const swap = () => {
    if (v === "jarvis") { bodyEl.classList.add("jarvis"); const tab = holoTab; void loadHolo().then((m) => { if (view === "jarvis") m.showHolo(tab); }); holoTab = "jarvis"; }
    else if (view === "jarvis") { bodyEl.classList.remove("jarvis"); void loadHolo().then((m) => m.hideHolo()); }
    view = v;
    query = "";
    for (const [k, el] of navEls) el.classList.toggle("on", k === v);
    renderMe();
    moveIndicator();
    render();
    main.scrollTop = 0;
  };
  const vt = (document as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (vt && !reduce && main.childElementCount) vt.call(document, swap);
  else swap();
}

/// Re-draws the current page in place, keeping typed text, focus and scroll position.
function render() {
  const keep = [".try", ".ask-input", ".search input"].flatMap((sel) => {
    const el = main.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel);
    return el ? [{ sel, value: el.value, focused: document.activeElement === el, a: el.selectionStart, b: el.selectionEnd }] : [];
  });
  if (view === "jarvis") return;
  const top = main.scrollTop;
  const v = { home: viewHome, assistant: viewAssistant, history: viewHistory, dictionary: viewDictionary, settings: viewSettings, profile: viewProfile }[view]();
  main.replaceChildren(v);
  for (const k of keep) {
    const el = main.querySelector<HTMLInputElement | HTMLTextAreaElement>(k.sel);
    if (!el) continue;
    if (k.sel !== ".search input") el.value = k.value;
    if (k.focused) { el.focus(); if (k.a !== null && k.b !== null) el.setSelectionRange(k.a, k.b); }
  }
  main.scrollTop = top;
}

// ───────────────────────── Home ─────────────────────────
function stats() {
  const dict = history.filter((e) => e.kind === "dictation");
  const today = dayKey(Date.now());
  const words = dict.reduce((a, e) => a + e.words, 0);
  const wToday = dict.filter((e) => dayKey(e.id) === today).reduce((a, e) => a + e.words, 0);
  const audioMin = dict.reduce((a, e) => a + e.audio_ms, 0) / 60000;
  const wpm = audioMin > 0.05 ? Math.round(words / audioMin) : 0;
  const saved = Math.max(0, words / 40 - audioMin);
  return { words, wToday, wpm, saved };
}
function countUp(el: HTMLElement, to: number, fmt: (n: number) => string = (n) => Math.round(n).toLocaleString()) {
  const s = performance.now();
  const f = (n: number) => { const p = Math.min((n - s) / 900, 1); el.textContent = fmt(to * (1 - Math.pow(1 - p, 4))); if (p < 1) requestAnimationFrame(f); };
  requestAnimationFrame(f);
}

function viewHome(): HTMLElement {
  const hr = new Date().getHours();
  const greet = hr < 5 ? "Still up?" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
  const s = stats();
  const mk = (label: string, to: number, sub: string, fmt?: (n: number) => string) => {
    const b = h("b", {}, "0"); countUp(b, to, fmt);
    return h("div", { class: "card stat" }, h("small", {}, label), b, h("span", {}, sub));
  };
  const recent = history.slice(0, 3);
  return h("div", { class: "view" },
    h("div", { class: "head" }, h("h1", {}, settings.profile_name.trim() ? `${greet}, ${settings.profile_name.trim().split(/\s+/)[0]}` : greet), h("p", { class: "lede" }, "Murmur lives in your tray. Use it in any app.")),
    h("section", { class: "hero" },
      h("div", {},
        h("h2", {}, "Hold to talk.", h("br"), "Release to type."),
        keycaps(settings.hotkey, true),
        h("p", {}, "Tap once to keep listening, tap again to finish. Say “open YouTube” or “open Discord” to launch things."),
        settings.assistant_enabled ? h("p", { class: "hero-assist" }, h("span", { html: I.spark }), `Say “${cap(settings.wake_phrase)}” or hold `, keycaps(settings.assistant_hotkey), ` to talk to ${settings.assistant_name}.`) : null),
      orb()),
    h("div", { class: "stats" },
      mk("Words today", s.wToday, "dictated"),
      mk("All time", s.words, "words"),
      mk("Speaking pace", s.wpm, "words per minute"),
      mk("Time saved", s.saved, "vs. typing at 40 wpm", fmtMin)),
    h("div", { class: "sec" }, "Try it here"),
    h("textarea", { class: "try", rows: "3", placeholder: "Click here, then hold your shortcut and say something…", "aria-label": "Try dictation here" }),
    recent.length ? h("div", { class: "sec" }, "Recent") : null,
    recent.length ? h("div", { class: "list" }, ...recent.map((e) => entryRow(e, false))) : null);
}

function entryRow(e: Entry, withDel: boolean): HTMLElement {
  const row = h("div", { class: "row", tabindex: "0" });
  if (e.kind === "assistant") return assistantRow(e, withDel);
  const p = h("p", {}, e.kind === "command" ? `⚡ ${e.text}` : e.text);
  row.append(
    h("div", { class: "t", onclick: () => row.classList.toggle("open") }, p,
      h("div", { class: "meta" },
        h("span", {}, timeLabel(e.id)),
        e.kind === "command" ? h("span", { class: "tag cmd" }, "Command") : h("span", { class: "tag" }, `${e.words} words`),
        e.took_ms ? h("span", {}, `${(e.took_ms / 1000).toFixed(1)}s`) : null)),
    h("div", { class: "acts" },
      e.kind === "dictation" ? h("button", { class: "icon-btn", "aria-label": "Copy", title: "Copy", html: I.copy, onclick: () => copy(e.text) }) : null,
      withDel ? h("button", { class: "icon-btn del", "aria-label": "Delete", title: "Delete", html: I.trash, onclick: async () => {
        await call("delete_entry", { id: e.id }); history = history.filter((x) => x.id !== e.id); render();
      } }) : null));
  return row;
}

// ───────────────────────── History ─────────────────────────
function viewHistory(): HTMLElement {
  const wrap = h("div", { class: "view" });
  wrap.append(h("div", { class: "head" }, h("h1", {}, "History"), h("p", { class: "lede" }, "Stored only on this PC. Search anything you've said.")));
  const input = h("input", { placeholder: "Search your dictations", "aria-label": "Search history", value: query }) as HTMLInputElement;
  const listBox = h("div", { class: "list" });
  const paint = () => {
    const q = query.trim().toLowerCase();
    const items = history.filter((e) => !q || e.text.toLowerCase().includes(q));
    listBox.replaceChildren();
    if (!items.length) {
      listBox.append(h("div", { class: "empty" }, orb(), h("h3", {}, q ? "Nothing matches" : "No dictations yet"),
        h("p", {}, q ? "Try a different word." : "Hold your shortcut and say something. It will show up here.")));
      return;
    }
    let last = "";
    for (const e of items) {
      const k = dayKey(e.id);
      if (k !== last) { listBox.append(h("div", { class: "day" }, dayLabel(e.id))); last = k; }
      listBox.append(entryRow(e, true));
    }
  };
  input.addEventListener("input", () => { query = input.value; paint(); });
  const clear = h("button", { class: "btn danger sm", onclick: async () => {
    if (clear.dataset.sure !== "1") { clear.dataset.sure = "1"; clear.textContent = "Click again to delete all"; setTimeout(() => { clear.dataset.sure = ""; clear.textContent = "Clear all"; }, 3000); return; }
    await call("clear_history"); history = []; render();
  } }, "Clear all");
  wrap.append(h("div", { style: "display:flex;gap:12px;align-items:center" }, h("label", { class: "search", style: "flex:1;margin:0" }, h("span", { html: I.search }), input), history.length ? clear : null), listBox);
  paint();
  return wrap;
}

// ───────────────────────── Dictionary ─────────────────────────
function viewDictionary(): HTMLElement {
  const from = h("input", { class: "field", placeholder: "When I say…", "aria-label": "When I say" }) as HTMLInputElement;
  const to = h("input", { class: "field", placeholder: "Write…", "aria-label": "Write" }) as HTMLInputElement;
  const listBox = h("div");
  const paint = () => {
    listBox.replaceChildren();
    if (!settings.dictionary.length) {
      listBox.append(h("div", { class: "empty", style: "padding:34px 20px" }, h("h3", {}, "Teach Murmur your words"),
        h("p", {}, "Names, products and jargon it should always spell your way."),
        h("div", { class: "chips" }, ...[["tauri", "Tauri"], ["g p t", "GPT"], ["open ai", "OpenAI"]].map(([a, b]) =>
          h("button", { class: "chip", onclick: () => { from.value = a; to.value = b; to.focus(); } }, `${a} → ${b}`)))));
      return;
    }
    settings.dictionary.forEach((d, i) => listBox.append(h("div", { class: "item" },
      h("div", { style: "display:flex;gap:14px;align-items:center;min-width:0" }, h("strong", {}, d.from), h("span", { class: "arrow" }, "→"), h("strong", { style: "color:var(--blue-ink, var(--blue))" }, d.to)),
      h("button", { class: "icon-btn del", "aria-label": `Remove ${d.from}`, html: I.trash, onclick: async () => { await persist({ dictionary: settings.dictionary.filter((_, j) => j !== i) }); paint(); } }))));
  };
  const add = async () => {
    const a = from.value.trim(), b = to.value.trim();
    if (!a || !b) { toast("Fill in both fields", true); return; }
    await persist({ dictionary: [...settings.dictionary, { from: a, to: b }] });
    from.value = to.value = ""; from.focus(); paint();
  };
  to.addEventListener("keydown", (e) => { if (e.key === "Enter") void add(); });
  from.addEventListener("keydown", (e) => { if (e.key === "Enter") to.focus(); });
  const v = h("div", { class: "view" },
    h("div", { class: "head" }, h("h1", {}, "Dictionary"), h("p", { class: "lede" }, "Replacements applied to everything you dictate.")),
    h("div", { class: "group" }, h("div", { class: "dict-add" }, from, h("span", { class: "arrow" }, "→"), to, h("button", { class: "btn blue sm", onclick: add }, "Add")), listBox));
  paint();
  return v;
}

// ───────────────────────── Settings ─────────────────────────
function toggle(label: string, sub: string, key: keyof Settings): HTMLElement {
  const b = h("button", { class: "item", role: "switch", "aria-checked": String(!!settings[key]), style: "width:100%;text-align:left" },
    h("span", {}, h("strong", {}, label), h("small", {}, sub)), h("i", { class: "sw" }));
  b.addEventListener("click", async () => {
    const next = b.getAttribute("aria-checked") !== "true";
    b.setAttribute("aria-checked", String(next));
    try { await persist({ [key]: next } as Partial<Settings>); } catch { b.setAttribute("aria-checked", String(!next)); }
  });
  return b;
}

function modelRow(m: ModelInfo): HTMLElement {
  const on = settings.model === m.name;
  const pct = () => { const p = progress.get(m.name); return p && p.total ? Math.round((p.received / p.total) * 100) : 0; };
  const right = h("div", { style: "display:flex;gap:12px;align-items:center" });
  if (downloading.has(m.name)) {
    right.append(h("div", { class: "bar" }, h("i", { "data-bar": m.name, style: `width:${pct()}%` })), h("small", { "data-pct": m.name, style: "width:34px;text-align:right" }, `${pct()}%`));
  } else if (m.downloaded) {
    right.append(on ? h("span", { class: "ok", html: I.check + "In use" }) : h("small", {}, `${m.size_mb} MB`));
  } else {
    right.append(h("small", {}, `${m.size_mb} MB`), h("span", { class: "btn soft sm", "aria-hidden": "true" }, "Download"));
  }
  // The whole row is the control (a radio); "Download" inside it is only a visual cue,
  // since a button inside a radio can't be reached properly by screen readers.
  const row = h("div", { class: "model" + (on ? " on" : ""), role: "radio", "aria-checked": String(on), tabindex: "0", "aria-label": m.downloaded ? m.label : `${m.label}, ${m.size_mb} MB, not downloaded. Press to download.` },
    h("i", { class: "radio" }), h("span", {}, h("strong", {}, m.label), h("small", {}, m.blurb)), right);
  const choose = async () => {
    if (!m.downloaded) { void getModel(m.name, true); return; }
    if (on) return;
    await persist({ model: m.name }); void call("warm_up").catch(() => {}); renderStatus(); render();
  };
  row.addEventListener("click", choose);
  row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); void choose(); } });
  return row;
}

async function getModel(name: string, select: boolean) {
  if (downloading.has(name)) return;
  void call("log_js", { msg: `download clicked: ${name}` }).catch(() => {});
  downloading.add(name); progress.set(name, { name, received: 0, total: 0 });
  if (view === "settings") render();
  onbRender?.();
  try {
    await call("download_model", { name });
    models = await call<ModelInfo[]>("model_list");
    if (select) { await persist({ model: name }); void call("warm_up").catch(() => {}); }
    toast("Model ready");
  } catch (e) { toast(String(e), true); }
  downloading.delete(name);
  renderStatus();
  if (view === "settings") render();
  onbRender?.();
}

function hotkeyRow(key: "hotkey" | "assistant_hotkey" = "hotkey", title = "Hold to talk", sub = "Works in every app. Tap quickly to latch on."): HTMLElement {
  const holder = h("span");
  let mine = false;
  const paint = () => holder.replaceChildren(recording && mine ? h("span", { class: "key rec", style: "padding:0 16px" }, "Press new shortcut…") : keycaps(settings[key]));
  paint();
  const btn = h("button", { class: "btn soft sm" }, "Change");
  const stop = async (apply?: string) => {
    window.removeEventListener("keydown", onKey, true);
    recording = false; mine = false; btn.textContent = "Change";
    if (apply) {
      const other = key === "hotkey" ? settings.assistant_hotkey : settings.hotkey;
      if (apply === other) { toast("That shortcut is already used for the other action", true); await call("set_hotkey_paused", { paused: false }).catch(() => {}); paint(); return; }
      try { await persist({ [key]: apply } as Partial<Settings>); toast("Shortcut updated"); } catch { await call("set_hotkey_paused", { paused: false }).catch(() => {}); }
    } else await call("set_hotkey_paused", { paused: false }).catch(() => {});
    paint();
  };
  const onKey = (e: KeyboardEvent) => {
    e.preventDefault(); e.stopPropagation();
    if (e.key === "Escape") { void stop(); return; }
    if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;
    const mods = [e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", e.metaKey && "super"].filter(Boolean) as string[];
    const isF = /^F\d{1,2}$/.test(e.code);
    if (!mods.length && !isF) { toast("Include Ctrl, Alt, Shift or Win", true); return; }
    void stop([...mods, e.code].join("+"));
  };
  btn.addEventListener("click", async () => {
    if (recording) { if (mine) void stop(); return; }
    recording = true; mine = true; btn.textContent = "Cancel"; paint();
    await call("set_hotkey_paused", { paused: true }).catch(() => {});
    window.addEventListener("keydown", onKey, true);
  });
  return h("div", { class: "item" }, h("span", {}, h("strong", {}, title), h("small", {}, sub)), h("div", { style: "display:flex;gap:14px;align-items:center" }, holder, btn));
}

function viewSettings(): HTMLElement {
  const seg = h("div", { class: "seg", role: "radiogroup", "aria-label": "Cleanup" });
  const modes: [Settings["cleanup"], string][] = [["off", "Off"], ["rules", "Smart"], ["ollama", "Ollama"]];
  const ollamaBox = h("div");
  const paintOllama = async () => {
    ollamaBox.replaceChildren();
    if (settings.cleanup !== "ollama") return;
    try {
      const list = await call<string[]>("ollama_models");
      const sel = h("select", { "aria-label": "Ollama model" }, ...(list.length ? list : [settings.ollama_model]).map((n) => h("option", { value: n, selected: n === settings.ollama_model }, n))) as HTMLSelectElement;
      sel.addEventListener("change", () => persist({ ollama_model: sel.value }));
      ollamaBox.append(h("div", { class: "item" }, h("span", {}, h("strong", {}, "Ollama model"), h("small", {}, "Polishes grammar locally. Falls back to Smart if it's slow.")), sel));
    } catch (e) {
      ollamaBox.append(h("div", { class: "item" }, h("span", {}, h("strong", {}, "Ollama isn't running"), h("small", {}, String(e) + " Start it, then reopen this page."))));
    }
  };
  const paintSeg = () => {
    seg.replaceChildren(...modes.map(([k, label]) => h("button", { class: settings.cleanup === k ? "on" : "", role: "radio", "aria-checked": String(settings.cleanup === k), onclick: async () => { await persist({ cleanup: k }); paintSeg(); void paintOllama(); } }, label)));
  };
  paintSeg(); void paintOllama();

  return h("div", { class: "view" },
    h("div", { class: "head" }, h("h1", {}, "Settings")),
    h("div", { class: "sec", style: "margin-top:0" }, "Appearance"),
    h("div", { class: "group" }, themePicker()),
    h("div", { class: "sec" }, "Shortcut"),
    h("div", { class: "group" }, hotkeyRow()),
    h("div", { class: "sec" }, "Speech model"),
    h("div", { class: "group models", role: "radiogroup", "aria-label": "Speech model" }, ...models.map(modelRow)),
    h("div", { class: "sec" }, "Writing"),
    h("div", { class: "group" },
      h("div", { class: "item" }, h("span", {}, h("strong", {}, "Cleanup"), h("small", {}, "Removes ums and repeats, fixes capitals and spacing.")), seg),
      ollamaBox,
      toggle("Spoken layout", "Say “new line” or “new paragraph” to format.", "spoken_layout"),
      toggle("Voice commands", "Say just “open YouTube”, “open Discord”, “go to github.com” or “search for…”. Longer sentences stay dictation unless you start with “Murmur”.", "voice_commands"),
      toggle("Restore my clipboard", "Puts back what you had copied after typing.", "restore_clipboard")),
    h("div", { class: "sec" }, "Assistant"),
    assistantSettings(),
    h("div", { class: "sec" }, "Privacy"),
    h("div", { class: "group" },
      toggle("Keep history on this PC", "Turn off and nothing is saved after typing.", "keep_history"),
      h("div", { class: "item" }, h("span", {}, h("strong", {}, "Audio never leaves this PC"), h("small", {}, "Recordings live in memory only and are dropped right after transcription.")),
        h("button", { class: "btn soft sm", onclick: () => call("open_data_dir") }, "Open data folder"))),
    h("div", { style: "margin-top:26px;display:flex;justify-content:space-between;align-items:center;color:var(--ink-3);font-size:12.5px" },
      h("span", {}, "Murmur 0.1.0"), h("button", { class: "btn danger sm", onclick: () => call("quit_app") }, "Quit Murmur")));
}

// ───────────────────────── Assistant ─────────────────────────
const cap = (t: string) => t.replace(/\b\w/g, (c) => c.toUpperCase());
let ollama: OllamaStatus = { running: false, models: [] };
let wakeInfo: WakeInfo = { running: false, model_ready: false };
const pulling = new Map<string, PullProgress>();
const hasModel = (name: string) => ollama.models.some((m) => m === name || m === `${name}:latest` || m.split(":")[0] === name && !name.includes(":"));

async function refreshAssistant() {
  [ollama, wakeInfo] = await Promise.all([call<OllamaStatus>("ollama_status"), call<WakeInfo>("wake_info")]);
}

function assistantRow(e: Entry, withDel: boolean): HTMLElement {
  return h("div", { class: "row convo" },
    h("div", { class: "t" },
      h("div", { class: "you" }, e.raw),
      h("p", { class: "them" }, e.text),
      h("div", { class: "meta" }, h("span", {}, timeLabel(e.id)), h("span", { class: "tag ai" }, settings.assistant_name || "Assistant"))),
    h("div", { class: "acts" },
      h("button", { class: "icon-btn", "aria-label": "Copy reply", title: "Copy", html: I.copy, onclick: () => copy(e.text) }),
      withDel ? h("button", { class: "icon-btn del", "aria-label": "Delete", title: "Delete", html: I.trash, onclick: async () => {
        await call("delete_entry", { id: e.id }); history = history.filter((x) => x.id !== e.id); render();
      } }) : null));
}

function pullButton(name: string, label: string): HTMLElement {
  const p = pulling.get(name);
  if (p) {
    const pct = p.total ? Math.round((p.completed / p.total) * 100) : 0;
    return h("div", { style: "display:flex;gap:10px;align-items:center" }, h("div", { class: "bar" }, h("i", { "data-pull": name, style: `width:${pct}%` })), h("small", { "data-pullpct": name, style: "width:34px;text-align:right" }, `${pct}%`));
  }
  return h("button", { class: "btn soft sm", onclick: () => void pullModel(name) }, label);
}

async function pullModel(name: string) {
  if (!ollama.running) { toast("Start Ollama first", true); return; }
  pulling.set(name, { name, status: "starting", completed: 0, total: 0 });
  render();
  try { await call("ollama_pull", { name }); toast(`${name} is ready`); }
  catch (e) { toast(String(e), true); }
  pulling.delete(name);
  await refreshAssistant(); render();
}

function check(ok: boolean, title: string, sub: string, action?: HTMLElement | null): HTMLElement {
  return h("div", { class: "item check" + (ok ? " is-ok" : "") },
    h("span", { class: "check-l" }, h("i", { class: "check-dot", html: ok ? I.check : "" }), h("span", {}, h("strong", {}, title), h("small", {}, sub))),
    action ?? null);
}

function viewAssistant(): HTMLElement {
  const wrap = h("div", { class: "view" });
  const name = settings.assistant_name || "Jarvis";
  const ready = ollama.running && hasModel(settings.chat_model);

  // hero
  const ring = orb("assist-orb");
  wrap.append(h("section", { class: "hero assist-hero" },
    h("div", {},
      h("h2", {}, name),
      h("p", { class: "assist-sub" }, ready ? `At your service. Say “${cap(settings.wake_phrase)}”, or hold the key below.` : "A few things to set up, then you can talk to it."),
      h("div", { style: "display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px" }, keycaps(settings.assistant_hotkey, true),
        settings.wake_enabled ? h("span", { class: "pill-tag" + (wakeInfo.running ? " live" : "") }, h("i"), wakeInfo.running ? "Listening for wake phrase" : "Wake phrase off") : null)),
    ring));

  // setup checklist
  const dlWake = () => {
    if (downloading.has("tiny.en")) {
      const p = progress.get("tiny.en"); const pct = p && p.total ? Math.round((p.received / p.total) * 100) : 0;
      return h("div", { style: "display:flex;gap:10px;align-items:center" }, h("div", { class: "bar" }, h("i", { "data-bar": "tiny.en", style: `width:${pct}%` })), h("small", { "data-pct": "tiny.en" }, `${pct}%`));
    }
    return h("button", { class: "btn soft sm", onclick: async () => { await getModel("tiny.en", false); await refreshAssistant(); render(); } }, "Download · 75 MB");
  };
  wrap.append(h("div", { class: "sec" }, "Setup"), h("div", { class: "group" },
    check(ollama.running, "Ollama is running", ollama.running ? "The AI runs on this PC through Ollama." : "Install Ollama from ollama.com and start it.",
      ollama.running ? null : h("button", { class: "btn soft sm", onclick: async () => { await refreshAssistant(); render(); } }, "Check again")),
    check(hasModel(settings.chat_model), `Chat model · ${settings.chat_model}`, "Answers questions and chats. About 2 GB.", hasModel(settings.chat_model) ? null : pullButton(settings.chat_model, "Download")),
    check(hasModel(settings.vision_model), `Vision model · ${settings.vision_model}`, "Lets it look at your screen. About 3 GB. Optional.", hasModel(settings.vision_model) ? null : pullButton(settings.vision_model, "Download")),
    check(wakeInfo.model_ready, `Wake phrase · “${cap(settings.wake_phrase)}”`, wakeInfo.model_ready ? (wakeInfo.running ? "Listening in the background. Audio is never stored." : "Turn it on in Settings.") : "A small speech model that listens for the phrase.", wakeInfo.model_ready ? null : dlWake())));

  // try it
  const input = h("input", { class: "ask-input", placeholder: `Ask ${name} anything…`, "aria-label": `Ask ${name}` }) as HTMLInputElement;
  const send = async () => {
    const t = input.value.trim(); if (!t) return;
    input.value = "";
    await call("assistant_ask", { text: t });
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") void send(); });
  wrap.append(h("div", { class: "sec" }, "Talk or type"),
    h("label", { class: "ask" }, input, h("button", { class: "icon-btn send", "aria-label": "Send", html: I.send, onclick: send })),
    h("div", { class: "chips" }, ...["What can you do?", "Scan my network", "Who am I?", "System status", "Change my wallpaper to a beach", "Remind me in 10 minutes to stretch", "Open the holo desk"].map((q) =>
      h("button", { class: "chip", onclick: () => void call("assistant_ask", { text: q }) }, q))));

  const convo = history.filter((e) => e.kind === "assistant").slice(0, 12);
  wrap.append(h("div", { class: "sec", style: "display:flex;justify-content:space-between;align-items:center" }, "Recent",
    convo.length ? h("button", { class: "btn soft sm", style: "text-transform:none;letter-spacing:0", onclick: async () => { await call("assistant_reset"); toast("Started a new conversation"); } }, "New conversation") : null));
  wrap.append(convo.length ? h("div", { class: "list" }, ...convo.map((e) => assistantRow(e, false)))
    : h("div", { class: "empty", style: "padding:30px" }, h("h3", {}, "Nothing yet"), h("p", {}, `Say “${cap(settings.wake_phrase)}, what's the time?” to begin.`)));
  return wrap;
}

function textSetting(label: string, sub: string, key: "assistant_name" | "wake_phrase" | "address", placeholder: string): HTMLElement {
  const inp = h("input", { class: "field", value: settings[key], placeholder, "aria-label": label, style: "width:200px" }) as HTMLInputElement;
  const save = async () => { const v = inp.value.trim(); if (v === settings[key]) return; if (key !== "address" && !v) { inp.value = settings[key]; return; } await persist({ [key]: v } as Partial<Settings>); toast("Saved"); };
  inp.addEventListener("change", save);
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") inp.blur(); });
  return h("div", { class: "item" }, h("span", {}, h("strong", {}, label), h("small", {}, sub)), inp);
}

function modelSelect(label: string, sub: string, key: "chat_model" | "vision_model", suggestions: string[]): HTMLElement {
  const names = [...new Set([settings[key], ...ollama.models, ...suggestions])];
  const sel = h("select", { "aria-label": label }, ...names.map((n) => h("option", { value: n, selected: n === settings[key] }, n + (hasModel(n) ? "" : "  (not downloaded)")))) as HTMLSelectElement;
  sel.addEventListener("change", async () => { await persist({ [key]: sel.value } as Partial<Settings>); render(); });
  return h("div", { class: "item" }, h("span", {}, h("strong", {}, label), h("small", {}, sub)), sel);
}

function voiceRow(): HTMLElement {
  const synth = window.speechSynthesis;
  const sel = h("select", { "aria-label": "Voice", style: "max-width:240px" }) as HTMLSelectElement;
  const fill = () => {
    const voices = synth?.getVoices() ?? [];
    const list = voices.filter((v) => v.lang.startsWith("en"));
    sel.replaceChildren(h("option", { value: "", selected: !settings.voice }, "Automatic (British)"), ...list.map((v) => h("option", { value: v.name, selected: v.name === settings.voice }, `${v.name.replace(/^Microsoft /, "")} · ${v.lang}`)));
  };
  fill();
  synth?.addEventListener?.("voiceschanged", fill);
  sel.addEventListener("change", () => persist({ voice: sel.value }));
  const preview = h("button", { class: "btn soft sm", onclick: () => {
    if (!synth) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(`Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 18 ? "afternoon" : "evening"}${settings.address ? ", " + settings.address : ""}. All systems are running smoothly.`);
    const voices = synth.getVoices();
    const v = voices.find((x) => x.name === settings.voice) ?? voices.filter((x) => /en[-_]GB/i.test(x.lang)).find((x) => /george|ryan|thomas|male/i.test(x.name)) ?? voices.find((x) => /en[-_]GB/i.test(x.lang));
    if (v) u.voice = v;
    u.rate = settings.voice_rate; u.pitch = 0.95;
    synth.speak(u);
  } }, "Preview");
  return h("div", { class: "item" }, h("span", {}, h("strong", {}, "Voice"), h("small", {}, "Windows voices. Install more under Settings › Time & language › Speech.")), h("div", { style: "display:flex;gap:10px;align-items:center" }, sel, preview));
}

function rateRow(): HTMLElement {
  const out = h("small", { style: "width:36px;text-align:right" }, `${settings.voice_rate.toFixed(1)}×`);
  const r = h("input", { type: "range", min: "0.7", max: "1.5", step: "0.1", value: String(settings.voice_rate), "aria-label": "Speaking speed", style: "width:160px" }) as HTMLInputElement;
  r.addEventListener("input", () => { out.textContent = `${Number(r.value).toFixed(1)}×`; });
  r.addEventListener("change", () => persist({ voice_rate: Number(r.value) }));
  return h("div", { class: "item" }, h("span", {}, h("strong", {}, "Speaking speed"), h("small", {}, "How fast it talks.")), h("div", { style: "display:flex;gap:10px;align-items:center" }, r, out));
}

function assistantSettings(): HTMLElement {
  return h("div", { class: "group" },
    toggle("Assistant", "A voice assistant that answers, opens things, sets timers and can look at your screen.", "assistant_enabled"),
    textSetting("Name", "What it calls itself.", "assistant_name", "Jarvis"),
    textSetting("Wake phrase", "Say this to start talking. Any short phrase works.", "wake_phrase", "hey jarvis"),
    toggle("Listen for the wake phrase", "Always-on, processed on this PC. Nothing is recorded or kept.", "wake_enabled"),
    toggle("Conversation mode", "Keeps listening for a few seconds after it answers, so you can follow up.", "follow_up"),
    hotkeyRow("assistant_hotkey", "Hold to ask", "Press and hold to talk to the assistant instead of dictating."),
    textSetting("Address me as", "Sir, ma'am, your name, or leave empty.", "address", "sir"),
    modelSelect("Chat model", "Runs in Ollama. Smaller is faster.", "chat_model", ["llama3.2:3b", "qwen2.5:3b", "qwen2.5:7b", "llama3.1:8b"]),
    modelSelect("Vision model", "Used for questions about your screen.", "vision_model", ["qwen2.5vl:3b", "qwen2.5vl:7b", "llama3.2-vision", "moondream"]),
    voiceRow(),
    rateRow());
}

// ───────────────────────── themes ─────────────────────────
const THEMES: { id: string; label: string; side: string; bg: string; ink: string; accent: string }[] = [
  { id: "auto", label: "Automatic", side: "linear-gradient(135deg,#e4edf9 50%,#0b101a 50%)", bg: "linear-gradient(135deg,#ffffff 50%,#0d121d 50%)", ink: "#8a94a8", accent: "#0a74ff" },
  { id: "light", label: "Light", side: "#e6eef9", bg: "#ffffff", ink: "#0b1220", accent: "#0a74ff" },
  { id: "dark", label: "Dark", side: "#0b101a", bg: "#0d121d", ink: "#eef3fb", accent: "#5cb0ff" },
  { id: "midnight", label: "Midnight", side: "#090a1a", bg: "#0a0b1c", ink: "#eceeff", accent: "#a4aeff" },
  { id: "forest", label: "Forest", side: "#e2eee7", bg: "#ffffff", ink: "#0b1220", accent: "#12996a" },
  { id: "sunset", label: "Sunset", side: "#f7e7e0", bg: "#ffffff", ink: "#0b1220", accent: "#f0592b" },
  { id: "mono", label: "Graphite", side: "#f1f1f2", bg: "#ffffff", ink: "#111418", accent: "#111418" },
];
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
function applyTheme(t = settings?.theme ?? "auto") {
  const resolved = t === "auto" ? (darkQuery.matches ? "dark" : "light") : t;
  document.documentElement.dataset.theme = resolved;
}
darkQuery.addEventListener("change", () => applyTheme());

function themePicker(): HTMLElement {
  const wrap = h("div", { class: "themes", role: "radiogroup", "aria-label": "Theme" });
  const paint = () => wrap.replaceChildren(...THEMES.map((t) => {
    const on = settings.theme === t.id;
    const b = h("button", { class: "theme" + (on ? " on" : ""), role: "radio", "aria-checked": String(on), onclick: async () => {
      if (settings.theme === t.id) return;
      settings.theme = t.id; applyTheme(t.id); paint();
      await persist({ theme: t.id });
    } },
      h("span", { class: "swatch" }, h("i", { style: `background:${t.side}` }), h("span", { style: `background:${t.bg}` }, h("b", { style: `background:${t.ink}` }), h("b", { style: `background:${t.ink}` }), h("b", { style: `background:${t.accent}` }))),
      h("small", { html: (on ? I.check : "") + t.label }));
    return b;
  }));
  paint();
  return wrap;
}

// ───────────────────────── profile ─────────────────────────
const COLORS = ["#0a74ff", "#7c5cff", "#e0457b", "#f0592b", "#f5a524", "#12996a", "#0ea5b7", "#111418"];
function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
function avatar(size = ""): HTMLElement {
  const el = h("span", { class: "avatar" + (size ? " " + size : ""), "aria-hidden": "true" });
  if (settings.profile_avatar) el.style.backgroundImage = `url("${settings.profile_avatar}")`;
  else {
    el.style.background = `linear-gradient(135deg, ${settings.profile_color}, color-mix(in srgb, ${settings.profile_color} 60%, #000))`;
    el.textContent = initials(settings.profile_name) || "🙂";
  }
  return el;
}

/** Shrinks a picked photo to a 256 px square JPEG data URL. */
function photoToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const S = 256, c = document.createElement("canvas");
      c.width = c.height = S;
      const g = c.getContext("2d")!;
      const side = Math.min(img.width, img.height);
      g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, S, S);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL("image/jpeg", 0.86));
    };
    img.onerror = () => reject(new Error("That file isn't an image Murmur can read."));
    img.src = URL.createObjectURL(file);
  });
}

function viewProfile(): HTMLElement {
  const wrap = h("div", { class: "view" });
  const file = h("input", { type: "file", accept: "image/*", class: "sr", "aria-label": "Choose a photo" }) as HTMLInputElement;
  file.addEventListener("change", async () => {
    const f = file.files?.[0]; if (!f) return;
    try { await persist({ profile_avatar: await photoToDataUrl(f) }); renderMe(); render(); toast("Photo updated"); }
    catch (e) { toast(String((e as Error).message ?? e), true); }
  });
  const name = h("input", { class: "name-input", value: settings.profile_name, placeholder: "Your name", "aria-label": "Your name", maxlength: "60" }) as HTMLInputElement;
  const saveName = async () => {
    const v = name.value.trim();
    if (v === settings.profile_name) return;
    await persist({ profile_name: v, profile_created: settings.profile_created || Date.now() });
    renderMe(); toast(v ? `Nice to meet you, ${v.split(/\s+/)[0]}` : "Name removed");
  };
  name.addEventListener("change", saveName);
  name.addEventListener("keydown", (e) => { if (e.key === "Enter") name.blur(); });

  const colors = h("div", { class: "colors", role: "radiogroup", "aria-label": "Avatar colour" }, ...COLORS.map((c) =>
    h("button", { class: "color" + (settings.profile_color === c && !settings.profile_avatar ? " on" : ""), style: `background:${c}`, role: "radio", "aria-label": `Colour ${c}`, "aria-checked": String(settings.profile_color === c), onclick: async () => {
      await persist({ profile_color: c, profile_avatar: "" }); renderMe(); render();
    } })));

  wrap.append(
    h("div", { class: "head" }, h("h1", {}, "Your profile"), h("p", { class: "lede" }, "Make Murmur yours. Your name and details help the assistant talk to you.")),
    h("section", { class: "card profile-head" },
      h("button", { class: "avatar-btn", "aria-label": "Change photo", onclick: () => file.click() }, avatar("xl"), h("span", { class: "cam", html: I.camera })),
      h("div", { style: "flex:1;min-width:0" }, name,
        h("small", { style: "color:var(--ink-3)" }, settings.profile_created ? `Member since ${new Date(settings.profile_created).toLocaleDateString(undefined, { month: "long", year: "numeric" })}` : "Add your name to get started"),
        colors,
        settings.profile_avatar ? h("button", { class: "btn soft sm", style: "margin-top:12px", onclick: async () => { await persist({ profile_avatar: "" }); renderMe(); render(); } }, "Remove photo") : null),
      file));

  // stats
  const st = stats();
  const convos = history.filter((e) => e.kind === "assistant").length;
  const cmds = history.filter((e) => e.kind === "command").length;
  const mk = (label: string, to: number, sub: string, fmt?: (n: number) => string) => {
    const b = h("b", {}, "0"); countUp(b, to, fmt);
    return h("div", { class: "card stat" }, h("small", {}, label), b, h("span", {}, sub));
  };
  wrap.append(h("div", { class: "stats" }, mk("Words dictated", st.words, "all time"), mk("Time saved", st.saved, "vs. typing", fmtMin), mk("Conversations", convos, `with ${settings.assistant_name || "Jarvis"}`), mk("Commands", cmds, "apps and searches")));

  // about
  const about = h("textarea", { class: "about", placeholder: "For example: I'm a developer in Tel Aviv. I run four times a week and I'm learning Spanish. Keep answers short.", "aria-label": "About you", maxlength: "600" }) as HTMLTextAreaElement;
  about.value = settings.profile_about;
  const count = h("small", { style: "color:var(--ink-3)" }, `${about.value.length}/600`);
  about.addEventListener("input", () => { count.textContent = `${about.value.length}/600`; });
  about.addEventListener("change", async () => { await persist({ profile_about: about.value.trim() }); toast("Saved"); });
  wrap.append(h("div", { class: "sec" }, `What ${settings.assistant_name || "Jarvis"} should know about you`), about,
    h("div", { style: "display:flex;justify-content:space-between;margin-top:6px" }, h("span"), count),
    h("div", { class: "sec" }, "Face ID"),
    h("div", { class: "group" }, h("div", { class: "item" },
      h("span", {}, h("strong", {}, settings.faces.length ? `${settings.faces.length} face${settings.faces.length === 1 ? "" : "s"} saved` : "Not set up"),
        h("small", {}, `Lets ${settings.assistant_name || "Jarvis"} recognise you on camera and greet you. Photos are rejected.`)),
      h("button", { class: "btn soft sm", onclick: () => openJarvis("face-enroll") }, settings.faces.length ? "Add another face" : "Set up Face ID"))),
    h("div", { class: "group", style: "margin-top:14px" }, textSetting("Address me as", "How the assistant addresses you: sir, ma'am, your first name, or nothing.", "address", "sir")),
    h("p", { class: "local-note", html: I.lock + "Your profile is stored only on this PC. There is no online account and nothing is uploaded." }));
  return wrap;
}

// ───────────────────────── onboarding ─────────────────────────
let onbStep = 0;
let onbRender: (() => void) | null = null;
function startOnboarding(): Promise<void> {
  return new Promise((resolve) => {
    onbStep = 1;
    const layer = h("div", { class: "onb" });
    document.body.append(layer);
    let heard = false, off: (() => void) | undefined;

    const finish = async () => {
      off?.(); await call("mic_test_stop").catch(() => {});
      await persist({ onboarded: true }); layer.remove(); onbStep = 0; onbRender = null; resolve();
    };
    const dots = () => h("div", { class: "dots" }, ...[1, 2, 3, 4, 5].map((n) => h("i", { class: n === onbStep ? "on" : "" })));
    const card = (...k: Kid[]) => h("div", { class: "onb-card" }, h("div", { class: "step" }, ...k));
    const next = async () => { onbStep++; if (onbStep !== 3) { off?.(); await call("mic_test_stop").catch(() => {}); } paint(); };

    const paint = () => {
      layer.replaceChildren();
      if (onbStep === 1) {
        layer.append(card(orb("big"), h("h1", {}, "Meet Murmur"), h("p", { class: "lede" }, "Dictate in any app. Everything is processed on this PC. Nothing is uploaded."), h("button", { class: "btn blue", onclick: next, style: "margin-top:12px;padding:13px 30px;font-size:15px" }, "Get started")), dots());
      } else if (onbStep === 2) {
        const inp = h("input", { class: "field", placeholder: "Your first name", "aria-label": "Your name", style: "font-size:18px;padding:13px 16px;width:300px;text-align:center", value: settings.profile_name }) as HTMLInputElement;
        const go2 = async () => { const v = inp.value.trim(); if (v) await persist({ profile_name: v, profile_created: settings.profile_created || Date.now() }); renderMe(); void next(); };
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") void go2(); });
        layer.append(card(h("h1", {}, "What should we call you?"), h("p", { class: "lede" }, "Used for greetings and by the assistant. It stays on this PC."), inp,
          h("div", { style: "display:flex;gap:14px;align-items:center;margin-top:6px" }, h("button", { class: "btn blue", onclick: go2 }, "Continue"), h("button", { class: "skip", onclick: next }, "Skip"))), dots());
        setTimeout(() => inp.focus(), 350);
      } else if (onbStep === 3) {
        const o = orb("big");
        const bars = Array.from({ length: 24 }, () => h("i"));
        const meter = h("div", { class: "meter", "aria-hidden": "true" }, ...bars);
        const status = h("p", { class: "lede" }, "Say anything. You should see the orb move.");
        const cont = h("button", { class: "btn blue", disabled: "", onclick: next }, "Continue") as HTMLButtonElement;
        layer.append(card(o, h("h1", {}, "Check your microphone"), status, meter, h("div", { style: "display:flex;gap:14px;align-items:center" }, cont, h("button", { class: "skip", onclick: next }, "Skip")), ), dots());
        let smooth = 0;
        void on<number>("mic-level", (v) => {
          smooth += (v - smooth) * 0.4;
          o.style.setProperty("--lvl", String(smooth));
          bars.forEach((b, i) => { const wobble = 0.55 + 0.45 * Math.sin(Date.now() / 120 + i); const hh = 8 + smooth * 40 * wobble * (1 - Math.abs(i - 11.5) / 14); b.style.height = hh + "px"; b.classList.toggle("hot", hh > 14); });
          if (!heard && smooth > 0.22) { heard = true; status.textContent = "Loud and clear."; cont.removeAttribute("disabled"); }
        }).then((u) => (off = u));
        call("mic_test_start").catch((e) => { status.textContent = String(e); cont.removeAttribute("disabled"); });
      } else if (onbStep === 4) {
        const m = models.find((x) => x.name === "base.en")!;
        const cont = h("button", { class: "btn blue", onclick: next, ...(m.downloaded ? {} : { disabled: "" }) }, "Continue");
        const pctOf = () => { const p = progress.get(m.name); return p && p.total ? Math.round((p.received / p.total) * 100) : 0; };
        const action = m.downloaded
          ? h("span", { class: "ok", html: I.check + "Downloaded" })
          : downloading.has(m.name)
            ? h("div", { style: "display:flex;gap:12px;align-items:center" }, h("div", { class: "bar", style: "width:220px" }, h("i", { "data-bar": m.name, style: `width:${pctOf()}%` })), h("small", { "data-pct": m.name }, `${pctOf()}%`))
            : h("button", { class: "btn primary", onclick: () => void getModel(m.name, true) }, `Download · ${m.size_mb} MB`);
        layer.append(card(h("h1", {}, "Get the speech model"), h("p", { class: "lede" }, "A one-time download. After this, Murmur works fully offline."), action, h("div", { style: "margin-top:10px" }, cont), h("button", { class: "skip", onclick: next }, "I'll do this later")), dots());
      } else {
        const ta = h("textarea", { class: "try", rows: "3", placeholder: "Click here, hold the shortcut, and say hello…", "aria-label": "Practice dictation" });
        layer.append(card(h("h1", {}, "Try it"), h("p", { class: "lede" }, "Click the box, then hold"), keycaps(settings.hotkey, true), ta, h("button", { class: "btn primary", onclick: finish, style: "margin-top:8px" }, "Finish")), dots());
        setTimeout(() => ta.focus(), 400);
      }
    };
    onbRender = () => { if (layer.isConnected && onbStep === 4) paint(); };
    paint();
  });
}

// live progress without re-rendering whole views
function paintProgress(p: Progress) {
  const pct = p.total ? Math.round((p.received / p.total) * 100) : 0;
  progress.set(p.name, p);
  document.querySelectorAll<HTMLElement>(`[data-bar="${p.name}"]`).forEach((el) => (el.style.width = pct + "%"));
  document.querySelectorAll<HTMLElement>(`[data-pct="${p.name}"]`).forEach((el) => (el.textContent = pct + "%"));
}

// ───────────────────────── boot ─────────────────────────
async function refreshHistory() { history = await call<Entry[]>("get_history"); if (view === "home" || view === "history" || view === "assistant") render(); }

async function boot() {
  [settings, history, models] = await Promise.all([call<Settings>("get_settings"), call<Entry[]>("get_history"), call<ModelInfo[]>("model_list")]);
  applyTheme(settings.theme);
  buildShell(); renderStatus();
  await on<Progress>("model-progress", paintProgress);
  await on<Settings>("settings-changed", (s) => { const themeChanged = s.theme !== settings.theme; settings = s; if (themeChanged) applyTheme(); renderMe(); });
  await on<PullProgress>("ollama-pull", (p) => {
    pulling.set(p.name, p);
    const pct = p.total ? Math.round((p.completed / p.total) * 100) : 0;
    document.querySelectorAll<HTMLElement>(`[data-pull="${p.name}"]`).forEach((el) => (el.style.width = pct + "%"));
    document.querySelectorAll<HTMLElement>(`[data-pullpct="${p.name}"]`).forEach((el) => (el.textContent = pct + "%"));
  });
  await on("wake-status", async () => { await refreshAssistant(); if (view === "assistant") render(); });
  void refreshAssistant().then(() => { if (view === "assistant" || view === "settings") render(); });
  await on("history-updated", refreshHistory);
  await on<string>("holo-mode", (m) => { if (m === "close") { if (view === "jarvis") go("assistant"); } else openJarvis(m); });
  if (!settings.onboarded) { go("home"); await startOnboarding(); }
  const v = new URLSearchParams(location.search).get("view") as View | null;
  go(v && (navEls.has(v) || v === "profile") ? v : "home");
  renderStatus();
  if (!inTauri) document.title = "Murmur (preview)";
}
void boot();
