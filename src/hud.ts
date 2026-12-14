import "./hud.css";
import { call, emitTo, inTauri, mockEmit, on, type Settings } from "./api";
import { morphing, notchAccent } from "./notch";

type State = "listening" | "thinking" | "speaking" | "follow" | "idle" | "error";
interface Hud { state: State; heard: string | null; reply: string | null; epoch: number }

const box = document.getElementById("hud")!;
const nameEl = document.getElementById("name")!;
const stateEl = document.getElementById("state")!;
const heardEl = document.getElementById("heard")!;
const replyEl = document.getElementById("reply")!;
const canvas = document.getElementById("ring") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;
const notch = morphing(box, document.getElementById("inner")!);

const LABEL: Record<State, string> = { listening: "Listening…", thinking: "Thinking…", speaking: "", follow: "Still listening", idle: "", error: "Couldn't do that" };

let settings: Settings | null = null;
let state: State = "idle";
let epoch = 0;
let mic = 0, micTarget = 0, voiceAmp = 0;
let accent = notchAccent(undefined);
function setAccent(theme?: string) {
  accent = notchAccent(theme);
  document.documentElement.style.setProperty("--cyan", `rgb(${accent})`);
}

// ───────── speech ─────────
const synth = window.speechSynthesis;
let queue = 0;       // utterances waiting or playing for the current epoch
let talking = false;

function pickVoice(): SpeechSynthesisVoice | null {
  const voices = synth?.getVoices() ?? [];
  if (!voices.length) return null;
  const want = settings?.voice;
  if (want) { const v = voices.find((x) => x.name === want); if (v) return v; }
  const gb = voices.filter((v) => /en[-_]GB/i.test(v.lang));
  return gb.find((v) => /george|ryan|thomas|male/i.test(v.name)) ?? gb[0] ?? voices.find((v) => v.lang.startsWith("en")) ?? voices[0];
}

function setTalking(on: boolean) {
  if (talking === on) return;
  talking = on;
  void call("assistant_speaking", { speaking: on }).catch(() => {});
}

function speak(text: string, forEpoch: number) {
  if (forEpoch !== epoch || !synth) return;
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = settings?.voice_rate ?? 1;
  u.pitch = 0.95;
  queue++;
  u.onstart = () => setTalking(true);
  u.onboundary = () => { voiceAmp = 1; void emitTo("main", "voice-word", null).catch(() => {}); };
  const done = () => { queue = Math.max(0, queue - 1); if (queue === 0 && forEpoch === epoch) setTimeout(() => { if (queue === 0) setTalking(false); }, 250); };
  u.onend = done; u.onerror = done;
  synth.speak(u);
}

function stopSpeaking() {
  queue = 0;
  synth?.cancel();
  setTalking(false);
}

function chime() {
  try {
    const ac = new AudioContext();
    const t = ac.currentTime;
    [660, 990].forEach((f, i) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.09);
      g.gain.linearRampToValueAtTime(0.12, t + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.35);
      o.connect(g).connect(ac.destination); o.start(t + i * 0.09); o.stop(t + i * 0.09 + 0.4);
    });
    setTimeout(() => void ac.close(), 800);
  } catch { /* audio not available */ }
}

// ───────── UI ─────────
function apply(h: Hud) {
  if (h.epoch > epoch) { epoch = h.epoch; stopSpeaking(); }
  const wasHidden = state === "idle";
  state = h.state;
  // Drop the notch down when it appears, tuck it up when done; otherwise just resize in place.
  if (state === "idle") { notch.hide(); return; }
  box.dataset.state = state;
  if (wasHidden) notch.show();
  stateEl.textContent = LABEL[state];
  if (h.heard !== null) heardEl.textContent = h.heard ? `“${h.heard}”` : "";
  if (state === "listening") { heardEl.textContent = ""; replyEl.textContent = ""; }
  if (h.reply !== null) replyEl.textContent = h.reply;
}

async function loadSettings() {
  try { settings = await call<Settings>("get_settings"); nameEl.textContent = settings.assistant_name || "Jarvis"; setAccent(settings.theme); } catch { /* keep defaults */ }
}

// ───────── the ring ─────────
const dpr = Math.min(devicePixelRatio || 1, 2);
canvas.width = 76 * dpr * 2; canvas.height = 76 * dpr * 2;
const ARCS = Array.from({ length: 5 }, (_, i) => ({ r: 0.2 + i * 0.055, speed: (i % 2 ? -1 : 1) * (0.25 + i * 0.12), len: 0.6 + (i * 0.37) % 1.1, gap: 3 + (i % 3) }));

function draw(t: number) {
  const W = canvas.width, c = W / 2;
  ctx.clearRect(0, 0, W, W);
  mic += (micTarget - mic) * 0.3; micTarget *= 0.88;
  voiceAmp *= 0.9;
  const speakingNow = talking || state === "speaking";
  const energy = state === "listening" || state === "follow" ? mic : speakingNow ? 0.35 + voiceAmp * 0.4 + Math.sin(t / 90) * 0.08 : state === "thinking" ? 0.2 : 0.08;
  const spin = state === "thinking" ? 3.2 : 1;

  // glow core
  const core = W * (0.13 + energy * 0.05);
  const g = ctx.createRadialGradient(c, c, 0, c, c, core * 2.6);
  const hue = state === "error" ? "255,120,140" : accent;
  g.addColorStop(0, `rgba(255,255,255,${0.95})`);
  g.addColorStop(0.25, `rgba(${hue},0.9)`);
  g.addColorStop(0.6, `rgba(47,139,255,${0.25 + energy * 0.3})`);
  g.addColorStop(1, "rgba(47,139,255,0)");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(c, c, core * 2.6, 0, Math.PI * 2); ctx.fill();

  // rotating segmented arcs
  ARCS.forEach((a, i) => {
    const r = W * (a.r + energy * 0.03 * (i + 1) / 2);
    const segs = a.gap;
    for (let k = 0; k < segs; k++) {
      const start = (t / 1000) * a.speed * spin + (k / segs) * Math.PI * 2 + i;
      ctx.beginPath();
      ctx.arc(c, c, r, start, start + (Math.PI * 2 / segs) * (a.len / 1.8));
      ctx.strokeStyle = i % 2 ? `rgba(139,116,255,${0.45 + energy * 0.4})` : `rgba(${hue},${0.55 + energy * 0.45})`;
      ctx.lineWidth = W * (0.012 + (i === 0 ? 0.01 : 0));
      ctx.lineCap = "round";
      ctx.shadowColor = `rgba(${hue},0.9)`; ctx.shadowBlur = W * 0.04;
      ctx.stroke();
    }
  });
  ctx.shadowBlur = 0;

  // waveform ticks around the edge
  const ticks = 48;
  for (let k = 0; k < ticks; k++) {
    const ang = (k / ticks) * Math.PI * 2;
    const wob = Math.sin(t / 160 + k * 0.9) * 0.5 + 0.5;
    const len = W * (0.015 + energy * 0.06 * wob);
    const r0 = W * 0.47 - len;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(ang) * r0, c + Math.sin(ang) * r0);
    ctx.lineTo(c + Math.cos(ang) * (r0 + len), c + Math.sin(ang) * (r0 + len));
    ctx.strokeStyle = `rgba(${hue},${0.25 + energy * 0.5})`;
    ctx.lineWidth = W * 0.006;
    ctx.stroke();
  }
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);

// ───────── events ─────────
void loadSettings();
synth?.addEventListener?.("voiceschanged", () => {});
void on<Hud>("hud", (h) => { if (h.state === "listening" || h.state === "thinking") void loadSettings(); apply(h); });
void on<{ text: string; epoch: number }>("say", (s) => { if (s.epoch > epoch) { epoch = s.epoch; stopSpeaking(); } speak(s.text, s.epoch); });
void on<number>("level", (v) => { micTarget = Math.max(micTarget, v); });
void on("chime", () => chime());
void on<Settings>("settings-changed", (s) => { settings = s; nameEl.textContent = s.assistant_name || "Jarvis"; setAccent(s.theme); });
void on("stop-speaking", () => stopSpeaking());

// Browser preview: ?state=speaking etc.
if (!inTauri) {
  document.body.style.background = "linear-gradient(180deg,#9fb8d8,#dfe8f5)";
  const q = (new URLSearchParams(location.search).get("state") as State) || "speaking";
  const demo: Record<string, Hud> = {
    listening: { state: "listening", heard: null, reply: null, epoch: 1 },
    thinking: { state: "thinking", heard: "What's on my calendar look like this afternoon?", reply: null, epoch: 1 },
    speaking: { state: "speaking", heard: "Hey Jarvis, how long will it take to drive to Haifa?", reply: "Roughly an hour and a quarter at this time of day, sir, assuming the coastal road behaves itself.", epoch: 1 },
    error: { state: "error", heard: "Explain this error", reply: "I can't reach Ollama. Please make sure it's running.", epoch: 1 },
    follow: { state: "follow", heard: null, reply: "Timer set for 10 minutes, sir.", epoch: 1 },
  };
  apply(demo[q] ?? demo.speaking);
  setInterval(() => mockEmit("level", 0.2 + Math.random() * 0.6), 60);
}
