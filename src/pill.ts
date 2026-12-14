import "./pill.css";
import { call, inTauri, mockEmit, on, type Settings } from "./api";
import { morphing, notchAccent } from "./notch";

type State = "listening" | "latched" | "thinking" | "done" | "action" | "error" | "empty" | "hide";
const pill = document.getElementById("pill")!;
const label = document.getElementById("label")!;
const detail = document.getElementById("detail")!;
const icon = document.getElementById("icon")!;
const canvas = document.getElementById("wave") as HTMLCanvasElement;
const notch = morphing(pill, document.getElementById("inner")!);
const ctx = canvas.getContext("2d")!;

const ICONS = {
  done: '<svg viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.6l3 3L12.8 4.8"/></svg>',
  action: '<svg viewBox="0 0 16 16" fill="#fff"><path d="M9 1L3 9h4l-1 6 7-9H9l0-5z"/></svg>',
  error: '<svg viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"><path d="M8 3.5v5M8 12v.2"/></svg>',
  empty: '<svg viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M3.5 8h9"/></svg>',
  thinking: "",
};
const LABELS: Record<State, string> = {
  listening: "Listening", latched: "Listening", thinking: "Thinking…", done: "Inserted",
  action: "Done", error: "Couldn't do that", empty: "Didn't catch that", hide: "",
};

const dpr = Math.min(devicePixelRatio || 1, 2);
let accent = notchAccent(undefined);
void call<Settings>("get_settings").then((s) => { accent = notchAccent(s.theme); }).catch(() => {});
void on<Settings>("settings-changed", (s) => { accent = notchAccent(s.theme); });
let level = 0;       // smoothed
let target = 0;      // latest from backend
let state: State = "listening";
const BARS = 11;
const phase = Array.from({ length: BARS }, (_, i) => i * 0.7);

function setState(s: State, text?: string | null) {
  if (s === "hide") { notch.hide(); return; }
  const wasHidden = pill.classList.contains("out");
  state = s;
  pill.dataset.state = s;
  label.textContent = s === "action" || s === "error" || s === "empty" ? (text ?? LABELS[s]) : LABELS[s];
  detail.textContent =
    s === "latched" ? "Tap the shortcut to stop" :
    s === "done" ? (text ?? "") :
    s === "action" || s === "empty" ? "" :
    s === "error" ? "" : "";
  if (s === "error" && text) { label.textContent = "Couldn't do that"; detail.textContent = text; }
  icon.innerHTML = ICONS[s as keyof typeof ICONS] ?? "";
  if (s === "listening" || wasHidden) notch.show();
}

function draw(t: number) {
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  level += (target - level) * 0.28;
  target *= 0.9;
  const active = state === "listening" || state === "latched";
  const gap = w / BARS;
  for (let i = 0; i < BARS; i++) {
    const centre = 1 - Math.abs(i - (BARS - 1) / 2) / (BARS / 2);          // taller in the middle
    const wob = (Math.sin(t / 220 + phase[i]) * 0.5 + 0.5) * 0.35 + 0.25;  // idle shimmer
    const amp = active ? Math.min(1, 0.12 + (wob * 0.35 + level * 1.15) * (0.45 + centre * 0.75)) : 0.1;
    const bh = Math.max(4, amp * h);
    const x = i * gap + gap / 2;
    const grd = ctx.createLinearGradient(0, h / 2 - bh / 2, 0, h / 2 + bh / 2);
    grd.addColorStop(0, `rgba(${accent},1)`); grd.addColorStop(1, `rgba(${accent},.55)`);
    ctx.strokeStyle = grd; ctx.lineWidth = 4 * dpr; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(x, h / 2 - bh / 2); ctx.lineTo(x, h / 2 + bh / 2); ctx.stroke();
  }
  requestAnimationFrame(draw);
}

// retina-sharp canvas
canvas.width = 120 * dpr; canvas.height = 48 * dpr;
requestAnimationFrame(draw);

void on<number>("level", (v) => { target = Math.max(target, v); });
void on<{ state: State; detail: string | null }>("pill-state", (p) => setState(p.state, p.detail));

// Browser preview: ?state=thinking, or a looping demo.
if (!inTauri) {
  document.body.style.background = "linear-gradient(180deg,#9fb8d8,#dfe8f5)";
  const q = new URLSearchParams(location.search).get("state") as State | null;
  if (q) {
    setState(q, q === "done" ? "14 words" : q === "action" ? "Opening Spotify" : q === "error" ? "No microphone found. Plug one in." : null);
    setInterval(() => mockEmit("level", 0.2 + Math.random() * 0.6), 60);
  } else {
    const seq: [State, string | null, number][] = [["listening", null, 3200], ["thinking", null, 1400], ["done", "14 words", 1600], ["latched", null, 2200], ["action", "Opening Spotify", 1800]];
    let i = 0;
    const next = () => { const [s, d, ms] = seq[i++ % seq.length]; setState(s, d); setTimeout(next, ms); };
    next();
    setInterval(() => mockEmit("level", 0.15 + Math.random() * 0.7), 55);
  }
}
