// The COMMAND tab: Jarvis's command center. Overview (core, live waveform, system health,
// what you're doing, suggestions, running agents, notifications, command history), Mission
// Control (missions, projects, memory), PC (digital twin with monitors and windows, programs,
// health check and fixes, terminal, remote mouse and keyboard), Files, Protocols & schedule,
// Smart home, and Privacy & Voice ID.
import { call, on, inTauri } from "./api";
import { h, ago, dur, gb, bytes, card, toggle, subtabs, field, sparkline, esc, fill } from "./xui";

interface LogLine { t: number; text: string }
export interface Project { id: string; name: string; kind: string; status: string; summary: string; tags: string[]; created: number; updated: number; log: LogLine[] }
export interface Note { id: string; kind: string; text: string; project: string; t: number }
export interface Objective { text: string; done: boolean }
export interface Mission { id: string; title: string; goal: string; objectives: Objective[]; status: string; project: string; created: number; due: number }
export interface Step { kind: string; value: string }
export interface Protocol { id: string; name: string; phrases: string[]; steps: Step[]; last_run: number }
export interface Job { id: string; name: string; command: string; at: string; days: number[]; once: boolean; enabled: boolean; last_run: number }
export interface InvItem { id: string; name: string; kind: string; qty: number; unit: string; location: string; project: string; notes: string }
export interface Device { id: string; name: string; kind: string; entity: string; on_url: string; off_url: string; method: string; room: string }
export interface Privacy { track_activity: boolean; predictions: boolean; emergency_alerts: boolean; camera_vision: boolean; screen_vision: boolean; voice_lock: boolean }
export interface Brain {
  projects: Project[]; notes: Note[]; missions: Mission[]; protocols: Protocol[]; schedule: Job[]; inventory: InvItem[];
  home: { ha_url: string; ha_token: string; devices: Device[] }; privacy: Privacy;
  activity: Record<string, Record<string, number>>; kinds: Record<string, Record<string, number>>; voiceprint: number[]; voice_threshold: number;
}
interface Agent { id: string; name: string; kind: string; detail: string; progress: number; status: string; started: number; ended: number }
interface Suggestion { text: string; why: string; command: string }
interface Ctx { app: string; title: string; kind: string; idle_s: number }
interface Notice { title: string; body: string; level: string; t: number }
interface Stats { cpu: number; cores: number; mem_used_gb: number; mem_total_gb: number; disk_used_gb: number; disk_total_gb: number; net_down_kbps: number; net_up_kbps: number; uptime_s: number; host: string; os: string }
interface Win { id: number; title: string; pid: number; app: string; x: number; y: number; w: number; h: number; monitor: number; focused: boolean; minimized: boolean; maximized: boolean }
interface Screen { index: number; x: number; y: number; w: number; h: number; wx: number; wy: number; ww: number; wh: number; primary: boolean }
interface Proc { pid: number; name: string; cpu: number; mem_mb: number }
interface Finding { level: string; area: string; title: string; detail: string; fix: { label: string; action: string; confirm: boolean } | null }
interface Twin { host: string; os: string; cpu: string; cores: number[]; mem_used_gb: number; mem_total_gb: number; swap_used_gb: number; gpus: string[]; disks: { name: string; mount: string; total_gb: number; free_gb: number; kind: string }[]; nets: { name: string; rx_mb: number; tx_mb: number }[]; screens: Screen[]; temps: [string, number][]; top: Proc[]; windows: number; uptime_s: number }
interface ShellOut { code: number; stdout: string; stderr: string; ms: number; timed_out: boolean }
interface FileEntry { name: string; path: string; dir: boolean; size: number; modified: number; ext: string }
interface Entity { id: string; name: string; domain: string; state: string; level: number | null; source: string }
interface HistEntry { id: number; text: string; raw: string; kind: string }
interface Confirm { kind: string; value: string; risk: string; label: string }

interface Opts { root: HTMLElement; log: (m: string) => void; openMinds: (mode: string, prompt: string, context?: string) => void; toast: (n: Notice) => void }

type Sub = "overview" | "missions" | "pc" | "files" | "protocols" | "home" | "privacy";
const SUBS: [Sub, string][] = [["overview", "OVERVIEW"], ["missions", "MISSION CONTROL"], ["pc", "DIGITAL TWIN"], ["files", "FILES"], ["protocols", "PROTOCOLS"], ["home", "SMART HOME"], ["privacy", "PRIVACY & VOICE"]];
const KIND_LABEL: Record<string, string> = { coding: "CODING", browsing: "BROWSING", gaming: "GAMING", media: "WATCHING / LISTENING", meeting: "IN A MEETING", writing: "WRITING", design: "DESIGNING", chat: "CHATTING", files: "FILES", other: "WORKING" };
const STEP_KINDS: [string, string][] = [["command", "Say"], ["open", "Open"], ["wait", "Wait (s)"], ["keys", "Keys"], ["shell", "PowerShell (asks)"]];
const DAY = ["S", "M", "T", "W", "T", "F", "S"];

export function createCommand(o: Opts) {
  const root = h("div", { class: "xview xcmd", "data-x": "command" });
  o.root.append(root);
  let sub: Sub = (localStorage.getItem("murmur-cmd-sub") as Sub) || "overview";
  let brain: Brain | null = null;
  let active = false;
  let agents: Agent[] = [];
  let preds: Suggestion[] = [];
  let ctx: Ctx | null = null;
  const notices: Notice[] = [];
  let history: HistEntry[] = [];
  const cpuHist: number[] = [], memHist: number[] = [], netHist: number[] = [];
  let stats: Stats | null = null;
  let findings: Finding[] | null = null, healthBusy = false;
  let procs: Proc[] = [];
  let twin: Twin | null = null, wins: Win[] = [], screens: Screen[] = [], selWin: number | null = null;
  let shellOut: (ShellOut & { cmd: string }) | null = null, shellBusy = false;
  let cwd = "", files: FileEntry[] = [], roots: FileEntry[] = [], fileErr = "", fileQuery = "";
  let entities: Entity[] = [], homeErr = "", homeBusy = false;
  let voiceClips: number[][] = [], voiceMsg = "", voiceBusy = false;
  let missionBusy = "";
  interface BuildStatus { folder: string; found: boolean; auto: boolean; result: string; log_tail: string[]; log_modified: number; setup_modified: number }
  let build: BuildStatus | null = null, buildWatch = 0;
  async function loadBuild() { try { build = await call<BuildStatus>("dev_build_status", { folder: null }); } catch { build = null; } }
  async function saveDev(folder: string, auto: boolean) { await call("brain_put", { kind: "dev", item: { dev_folder: folder, dev_auto_build: auto } }).catch(() => {}); await loadBuild(); if (sub === "pc") render(); }
  async function startBuild() {
    if (!(await confirmBox("Build and install Murmur from its source folder?", `${build?.folder ?? ""}\n\nA build window opens and takes a few minutes. Then the new version installs, and Murmur closes and reopens.`, "caution", "BUILD"))) return;
    try { await call("dev_build_start", { folder: null }); notify({ title: "Building Murmur", body: "Watch the build window. The installer opens when it's done.", level: "info", t: Date.now() }); }
    catch (e) { notify({ title: "Build", body: String(e), level: "warn", t: Date.now() }); return; }
    clearInterval(buildWatch);
    buildWatch = window.setInterval(() => void loadBuild().then(() => { if (sub === "pc") render(); }), 4000);
    setTimeout(() => clearInterval(buildWatch), 40 * 60_000);
  }
  let noteQuery = "";
  const openProtos = new Set<string>();
  const body = h("div", { class: "xbody" });
  const tabsEl = h("div");
  root.append(tabsEl, body);

  // ── live core + waveform (mic) ──
  const coreCv = h("canvas", { class: "xcore", "aria-hidden": "true" }) as HTMLCanvasElement;
  const waveCv = h("canvas", { class: "xwave", role: "img", "aria-label": "Live microphone waveform" }) as HTMLCanvasElement;
  let mic: { ctx: AudioContext; an: AnalyserNode; stream: MediaStream } | null = null;
  let micWanted = localStorage.getItem("murmur-wave") !== "off";
  let talking = false, voiceAmp = 0, micLevel = 0;
  const waveBuf = new Uint8Array(1024);

  async function startMic() {
    if (mic || !micWanted || !active || sub !== "overview") return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
      if (!active || sub !== "overview" || !micWanted) { stream.getTracks().forEach((t) => t.stop()); return; }
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(an);
      mic = { ctx, an, stream };
    } catch (e) { o.log(`waveform: no microphone (${String(e).slice(0, 60)})`); }
  }
  function stopMic() {
    if (!mic) return;
    mic.stream.getTracks().forEach((t) => t.stop());
    void mic.ctx.close();
    mic = null;
  }

  function drawCore(now: number) {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = coreCv.clientWidth, hh = coreCv.clientHeight;
    if (!w || !hh) return;
    if (coreCv.width !== Math.round(w * dpr)) { coreCv.width = Math.round(w * dpr); coreCv.height = Math.round(hh * dpr); }
    const g = coreCv.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hh);
    const cx = w / 2, cy = hh / 2, R = Math.min(w, hh) * 0.42;
    const amp = Math.max(micLevel * 1.6, voiceAmp, talking ? 0.35 : 0);
    const col = getComputedStyle(root).getPropertyValue("--a").trim() || "90, 216, 255";
    const t = now / 1000;
    for (let i = 0; i < 4; i++) {
      const r = R * (0.45 + i * 0.17) * (1 + amp * 0.08 * (i + 1));
      g.beginPath();
      const start = t * (i % 2 ? -0.6 : 0.4) * (1 + i * 0.3);
      g.arc(cx, cy, r, start, start + Math.PI * (1.2 + i * 0.15));
      g.strokeStyle = `rgba(${col}, ${0.25 + i * 0.12})`; g.lineWidth = 1.5 + (3 - i) * 0.6; g.stroke();
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2 + start * 0.5;
        const len = i === 3 ? 4 + amp * 10 : 2;
        g.beginPath(); g.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); g.lineTo(cx + Math.cos(a) * (r + len), cy + Math.sin(a) * (r + len));
        g.strokeStyle = `rgba(${col}, .35)`; g.lineWidth = 1; g.stroke();
      }
    }
    const core = R * (0.28 + amp * 0.06 + Math.sin(t * 2) * 0.01);
    const grd = g.createRadialGradient(cx, cy, 0, cx, cy, core * 1.8);
    grd.addColorStop(0, `rgba(255,255,255,.95)`); grd.addColorStop(0.25, `rgba(${col}, .9)`); grd.addColorStop(1, `rgba(${col}, 0)`);
    g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, core * 1.8, 0, Math.PI * 2); g.fill();
    g.beginPath();
    for (let k = 0; k <= 6; k++) { const a = (k / 6) * Math.PI * 2 + t * 0.3; const px = cx + Math.cos(a) * core, py = cy + Math.sin(a) * core; if (k) g.lineTo(px, py); else g.moveTo(px, py); }
    g.strokeStyle = `rgba(${col}, .9)`; g.lineWidth = 2; g.stroke();
    g.font = "600 10px ui-monospace, Consolas, monospace"; g.textAlign = "center"; g.fillStyle = `rgba(${col}, .8)`;
    g.fillText(talking ? "SPEAKING" : agents.some((a) => a.status === "running") ? "WORKING" : "ONLINE", cx, cy + R + 4);
  }

  function drawWave() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = waveCv.clientWidth, hh = waveCv.clientHeight;
    if (!w || !hh) return;
    if (waveCv.width !== Math.round(w * dpr)) { waveCv.width = Math.round(w * dpr); waveCv.height = Math.round(hh * dpr); }
    const g = waveCv.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hh);
    const col = getComputedStyle(root).getPropertyValue("--a").trim() || "90, 216, 255";
    g.strokeStyle = `rgba(${col}, .15)`; g.beginPath(); g.moveTo(0, hh / 2); g.lineTo(w, hh / 2); g.stroke();
    if (!mic) {
      g.fillStyle = `rgba(${col}, .5)`; g.font = "11px ui-monospace, Consolas, monospace"; g.textAlign = "center";
      g.fillText(micWanted ? "MICROPHONE STARTING…" : "WAVEFORM OFF", w / 2, hh / 2 - 6);
      return;
    }
    mic.an.getByteTimeDomainData(waveBuf);
    let sum = 0;
    g.beginPath();
    for (let i = 0; i < waveBuf.length; i++) {
      const v = (waveBuf[i] - 128) / 128;
      sum += v * v;
      const x = (i / (waveBuf.length - 1)) * w, y = hh / 2 + v * hh * 0.45;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    }
    micLevel = micLevel * 0.7 + Math.min(1, Math.sqrt(sum / waveBuf.length) * 4) * 0.3;
    g.strokeStyle = `rgba(${col}, .95)`; g.lineWidth = 1.6; g.shadowColor = `rgb(${col})`; g.shadowBlur = 8; g.stroke(); g.shadowBlur = 0;
  }

  // ── data ──
  async function loadBrain() { try { brain = await call<Brain>("brain_get"); } catch (e) { o.log(`brain: ${e}`); } }
  async function loadHistory() { try { history = (await call<HistEntry[]>("get_history")).filter((e) => e.kind === "assistant").slice(0, 14); } catch { history = []; } }
  async function put(kind: string, item: unknown) { await call("brain_put", { kind, item }); await loadBrain(); render(); }
  async function del(kind: string, id: string) { await call("brain_delete", { kind, id }); await loadBrain(); render(); }

  async function poll() {
    if (!active) return;
    try {
      stats = await call<Stats>("sys_stats");
      cpuHist.push(stats.cpu); memHist.push((stats.mem_used_gb / Math.max(1, stats.mem_total_gb)) * 100); netHist.push(stats.net_down_kbps + stats.net_up_kbps);
      for (const a of [cpuHist, memHist, netHist]) if (a.length > 80) a.shift();
      if (sub === "overview") paintHealth();
    } catch { /* not ready */ }
  }

  // ── confirmation dialog ──
  function confirmBox(title: string, detail: string, risk = "caution", okLabel = "RUN"): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (v: boolean) => { dlg.remove(); resolve(v); };
      const okBtn = h("button", { class: `hbtn-wide ${risk === "danger" ? "danger" : ""}`, onclick: () => done(true) }, okLabel);
      const dlg = h("div", { class: "xmodal", role: "dialog", "aria-modal": "true", "aria-label": title },
        h("div", { class: `xmodal-box risk-${risk}` },
          h("h3", {}, risk === "danger" ? "⚠ CAREFUL" : "CONFIRM"),
          h("p", {}, title),
          detail ? h("pre", { class: "xpre" }, detail) : null,
          risk === "danger" ? h("p", { class: "xwarn" }, "This can delete files, change system settings or download and run code. Only run it if you understand it.") : null,
          h("div", { class: "xrow" }, h("button", { class: "hbtn-wide ghost", onclick: () => done(false) }, "CANCEL"), okBtn)));
      dlg.addEventListener("keydown", (e) => { if (e.key === "Escape") done(false); });
      root.append(dlg);
      (dlg.querySelector(".ghost") as HTMLElement).focus();
    });
  }

  async function runShell(cmd: string) {
    const risk = await call<string>("pc_shell_risk", { cmd });
    if (!(await confirmBox("Run this in PowerShell?", cmd, risk))) return;
    if (risk === "danger" && !(await confirmBox("Are you sure? This one is risky.", cmd, "danger", "YES, RUN IT"))) return;
    shellBusy = true; shellOut = null; render();
    try { shellOut = { ...(await call<ShellOut>("pc_shell", { cmd, cwd: cwd || null })), cmd }; }
    catch (e) { shellOut = { cmd, code: -1, stdout: "", stderr: String(e), ms: 0, timed_out: false }; }
    shellBusy = false;
    if (sub !== "pc") setSub("pc"); else render();
  }

  async function onConfirm(c: Confirm) {
    if (c.kind === "shell") { setSub("pc"); await runShell(c.value); }
    else if (c.kind === "kill") {
      if (await confirmBox(c.label, c.value, "caution", "END IT")) {
        try { const n = await call<number>("pc_kill", { name: c.value }); notify({ title: "Ended", body: `${c.value} (${n})`, level: "good", t: Date.now() }); }
        catch (e) { notify({ title: "Couldn't end it", body: String(e), level: "warn", t: Date.now() }); }
        void loadProcs();
      }
    }
  }

  function notify(n: Notice, show = true) { if (show) o.toast(n); notices.unshift(n); if (notices.length > 40) notices.pop(); if (active && sub === "overview") paintNotices(); }

  // ── render ──
  function setSub(s: Sub) {
    sub = s; localStorage.setItem("murmur-cmd-sub", s);
    if (s === "overview") void startMic(); else stopMic();
    if (s === "pc") { void loadPc(); if (!findings && !healthBusy) void runHealth(); }
    if (s === "files" && !roots.length) void loadRoots();
    if (s === "home") void loadHome();
    render();
  }

  function render() {
    tabsEl.replaceChildren(subtabs(SUBS, sub, (id) => setSub(id as Sub), "Command center sections"));
    const views: Record<Sub, () => HTMLElement> = { overview: viewOverview, missions: viewMissions, pc: viewPc, files: viewFiles, protocols: viewProtocols, home: viewHome, privacy: viewPrivacy };
    const scroll = body.scrollTop;
    body.replaceChildren(views[sub]());
    body.scrollTop = scroll;
  }

  // OVERVIEW
  const healthEl = h("div", { class: "xhealth" });
  const noticesEl = h("div", { class: "xlist" });
  const agentsEl = h("div", { class: "xlist" });
  const predEl = h("div", { class: "xchips" });
  const ctxEl = h("div");
  const healthSpark = h("canvas", { class: "xspark", "aria-hidden": "true" }) as HTMLCanvasElement;

  function paintHealth() {
    if (!stats) { healthEl.replaceChildren(h("p", { class: "xmuted" }, "Reading sensors…")); return; }
    const memPct = (stats.mem_used_gb / Math.max(1, stats.mem_total_gb)) * 100;
    const diskPct = (stats.disk_used_gb / Math.max(1, stats.disk_total_gb)) * 100;
    const row = (label: string, pct: number, val: string) => h("div", { class: "xmeter" + (pct > 90 ? " bad" : pct > 75 ? " warn" : "") },
      h("span", {}, label), h("div", { class: "meter" }, h("i", { style: `width:${Math.min(100, pct).toFixed(1)}%` })), h("b", {}, val));
    healthEl.replaceChildren(
      row("CPU", stats.cpu, `${stats.cpu.toFixed(0)}%`),
      row("MEMORY", memPct, `${stats.mem_used_gb.toFixed(1)} / ${stats.mem_total_gb.toFixed(0)} GB`),
      row("DISK", diskPct, `${gb(stats.disk_total_gb - stats.disk_used_gb)} free`),
      h("div", { class: "kv" }, h("span", {}, "NETWORK"), h("span", {}, `↓ ${(stats.net_down_kbps / 1000).toFixed(1)}  ↑ ${(stats.net_up_kbps / 1000).toFixed(1)} Mbps`), h("span", {}, "UPTIME"), h("span", {}, dur(stats.uptime_s)), h("span", {}, "HOST"), h("span", {}, stats.host)),
      healthSpark);
    requestAnimationFrame(() => sparkline(healthSpark, [{ values: cpuHist, color: "rgb(90,216,255)" }, { values: memHist, color: "rgb(255,176,64)" }], 100));
  }
  function paintNotices() {
    noticesEl.replaceChildren(...(notices.length ? notices.slice(0, 8).map((n) => h("div", { class: `xitem lvl-${n.level}` }, h("b", {}, n.title), h("span", {}, n.body), h("small", {}, ago(n.t)))) : [h("p", { class: "xmuted" }, "Nothing yet. Alerts, finished tasks and scheduled runs show up here.")]));
  }
  function paintAgents() {
    const list = agents.slice().reverse().slice(0, 8);
    agentsEl.replaceChildren(...(list.length ? list.map((a) => h("div", { class: `xitem agent st-${a.status}` },
      h("b", {}, a.name), h("span", {}, `${a.kind.toUpperCase()} · ${a.status === "running" ? `${Math.round(a.progress * 100)}%` : a.status}${a.detail ? " · " + a.detail : ""}`),
      h("div", { class: "meter" }, h("i", { style: `width:${Math.round((a.status === "running" ? a.progress : 1) * 100)}%` })))) : [h("p", { class: "xmuted" }, "Idle. Research, protocols, health checks and scheduled tasks appear here while they run.")]));
  }
  function paintPreds() {
    predEl.replaceChildren(...(preds.length ? preds.map((p) => h("button", { class: "xchip", title: p.why, onclick: () => void runCommand(p.command) }, h("b", {}, p.text), h("small", {}, p.why))) : [h("p", { class: "xmuted" }, "Suggestions appear as I learn your routine.")]));
  }
  function paintCtx() {
    const today = new Date().toISOString().slice(0, 10);
    const day = brain?.activity?.[localDay()] ?? brain?.activity?.[today] ?? {};
    const top = Object.entries(day).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const total = top.reduce((s, [, v]) => s + v, 0) || 1;
fill(    ctxEl, 
      ctx && brain?.privacy.track_activity
        ? h("div", { class: "xctx" }, h("span", { class: "xbadge" }, KIND_LABEL[ctx.kind] ?? "WORKING"), h("b", {}, ctx.app || "—"), h("small", {}, ctx.title.slice(0, 80)), ctx.idle_s > 120 ? h("small", { class: "xmuted" }, `Away for ${dur(ctx.idle_s)}`) : null)
        : h("p", { class: "xmuted" }, brain?.privacy.track_activity === false ? "Activity tracking is off (Privacy)." : "Watching for the app in front…"),
      top.length ? h("div", { class: "xbars" }, top.map(([app, s]) => h("div", {}, h("span", {}, app), h("div", { class: "meter" }, h("i", { style: `width:${(s / total) * 100}%` })), h("b", {}, dur(s))))) : null);
  }
  function localDay() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }

  async function runCommand(text: string) {
    if (!text.trim()) return;
    try { const r = await call<string>("command_run", { text }); if (r) notify({ title: text, body: r, level: "info", t: Date.now() }); }
    catch (e) { notify({ title: text, body: String(e), level: "warn", t: Date.now() }); }
    setTimeout(() => void loadHistory().then(() => { if (sub === "overview") render(); }), 1500);
  }

  let paintNotesRef = () => {};
  // Inputs live outside render() so a background refresh never wipes what you are typing.
  const input = h("input", { class: "hinput", placeholder: "Type a command — e.g. snap chrome left, research fusion power, run stark protocol", "aria-label": "Command" }) as HTMLInputElement;
  const send = () => { const t = input.value.trim(); if (!t) return; input.value = ""; void call("assistant_ask", { text: t }); notify({ title: "You", body: t, level: "info", t: Date.now() }); setTimeout(() => void loadHistory().then(render), 4000); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
  const goal = h("input", { class: "hinput", placeholder: "New mission — e.g. ship the Splitfolk beta", "aria-label": "New mission goal" }) as HTMLInputElement;
  const pname = h("input", { class: "hinput", placeholder: "Project name", "aria-label": "Project name" }) as HTMLInputElement;
  const pkind = h("select", { class: "hinput", "aria-label": "Project kind" }, ["software", "hardware", "invention", "research", "other"].map((k) => h("option", { value: k }, k))) as HTMLSelectElement;
  const nq = h("input", { class: "hinput", placeholder: "Search memory", "aria-label": "Search memory", value: noteQuery, oninput: (e: Event) => { noteQuery = (e.target as HTMLInputElement).value; paintNotesRef(); } }) as HTMLInputElement;
  const ntext = h("input", { class: "hinput", placeholder: "Remember… (fact, idea, decision, invention)", "aria-label": "New memory" }) as HTMLInputElement;
  const nkind = h("select", { class: "hinput sm", "aria-label": "Kind" }, ["fact", "idea", "decision", "invention", "note"].map((k) => h("option", { value: k }, k))) as HTMLSelectElement;
  const addNote = () => { const t = ntext.value.trim(); ntext.value = ""; if (t) void put("note", { text: t, kind: nkind.value, project: "" }); };
  ntext.addEventListener("keydown", (e) => { if (e.key === "Enter") addNote(); });
  const shellIn = h("input", { class: "hinput mono", placeholder: "PowerShell — e.g. Get-Process | Sort CPU -desc | Select -First 5", "aria-label": "PowerShell command" }) as HTMLInputElement;
  const riskEl = h("span", { class: "xbadge" }, "—");
  shellIn.addEventListener("input", async () => { const r = shellIn.value.trim() ? await call<string>("pc_shell_risk", { cmd: shellIn.value }) : "—"; riskEl.textContent = r.toUpperCase(); riskEl.className = `xbadge risk-${r}`; });
  shellIn.addEventListener("keydown", (e) => { if (e.key === "Enter" && shellIn.value.trim()) void runShell(shellIn.value.trim()); });
  const pad = h("div", { class: "xpad", role: "application", "aria-label": "Touchpad: drag to move the mouse, tap to click", tabindex: "0" });
  let last: [number, number] | null = null, moved = 0;
  pad.addEventListener("pointerdown", (e) => { last = [e.clientX, e.clientY]; moved = 0; pad.setPointerCapture(e.pointerId); });
  pad.addEventListener("pointermove", (e) => { if (!last) return; const dx = Math.round((e.clientX - last[0]) * 2.2), dy = Math.round((e.clientY - last[1]) * 2.2); if (dx || dy) { moved += Math.abs(dx) + Math.abs(dy); last = [e.clientX, e.clientY]; void call("pc_input", { action: "move", x: dx, y: dy }); } });
  pad.addEventListener("pointerup", () => { if (last && moved < 6) void call("pc_input", { action: "click", button: "left" }); last = null; });
  pad.addEventListener("wheel", (e) => { e.preventDefault(); void call("pc_input", { action: "scroll", y: Math.sign(e.deltaY) * 2 }); }, { passive: false });
  const keysIn = h("input", { class: "hinput sm mono", placeholder: "keys: ctrl+c, alt+tab, win+d", "aria-label": "Shortcut to press" }) as HTMLInputElement;
  const typeIn = h("input", { class: "hinput sm", placeholder: "Text to type", "aria-label": "Text to type into the focused app" }) as HTMLInputElement;

  function viewOverview(): HTMLElement {
    paintHealth(); paintNotices(); paintAgents(); paintPreds(); paintCtx();
    const missions = (brain?.missions ?? []).filter((m) => m.status === "active").slice(0, 4);
    const projects = (brain?.projects ?? []).slice().sort((a, b) => b.updated - a.updated).slice(0, 4);
    return h("div", { class: "xgrid three" },
      h("div", { class: "xcol" },
        h("section", { class: "xcard corecard" }, coreCv, h("div", { class: "xwavebox" }, waveCv, toggle("Live mic waveform", micWanted, (v) => { micWanted = v; localStorage.setItem("murmur-wave", v ? "on" : "off"); if (v) void startMic(); else stopMic(); }))),
        card("SYSTEM HEALTH", healthEl),
      ),
      h("div", { class: "xcol" },
        card("COMMAND", h("div", { class: "xrow" }, input, h("button", { class: "hbtn-wide", onclick: send }, "SEND")),
          h("div", { class: "xlist hist" }, history.length ? history.map((e) => h("div", { class: "xitem" }, h("b", {}, e.raw), h("span", {}, e.text.slice(0, 160)))) : h("p", { class: "xmuted" }, "Your recent commands and Jarvis's replies."))),
        card("ACTIVE AGENTS", agentsEl),
        card("PROJECT ACTIVITY",
          missions.length || projects.length ? h("div", { class: "xlist" },
            missions.map((m) => h("div", { class: "xitem" }, h("b", {}, "◆ " + m.title), h("div", { class: "meter" }, h("i", { style: `width:${progress(m) * 100}%` })), h("small", {}, `${Math.round(progress(m) * 100)}% · ${m.objectives.filter((x) => x.done).length}/${m.objectives.length} objectives`))),
            projects.map((p) => h("div", { class: "xitem" }, h("b", {}, p.name), h("span", {}, `${p.status.toUpperCase()} · ${p.kind}`), h("small", {}, p.log.length ? p.log[p.log.length - 1].text : p.summary)))) : h("p", { class: "xmuted" }, "Say \"new project called …\" or \"new mission …\", or open Mission Control."),
          h("button", { class: "hbtn-wide ghost", onclick: () => setSub("missions") }, "OPEN MISSION CONTROL")),
      ),
      h("div", { class: "xcol" },
        card("RIGHT NOW", ctxEl),
        card("SUGGESTED", predEl),
        card("NOTIFICATIONS", noticesEl),
        card("PROTOCOLS", h("div", { class: "xchips" }, (brain?.protocols ?? []).map((p) => h("button", { class: "xchip proto", onclick: () => void call("protocol_run", { id: p.id }) }, h("b", {}, p.name), h("small", {}, `${p.steps.length} steps`))))),
      ));
  }

  // MISSION CONTROL
  const progress = (m: Mission) => (m.objectives.length ? m.objectives.filter((x) => x.done).length / m.objectives.length : m.status === "done" ? 1 : 0);

  async function planMission(goal: string) {
    missionBusy = goal; render();
    try {
      const v = await call<{ title?: string; goal?: string; objectives?: string[] }>("mind_json", { kind: "steps", prompt: goal });
      const objectives = (v.objectives ?? []).filter((x) => typeof x === "string" && x.trim()).slice(0, 12).map((text) => ({ text, done: false }));
      await put("mission", { title: v.title || goal.slice(0, 40), goal: v.goal || goal, objectives, status: "active" });
      notify({ title: "Mission planned", body: v.title || goal, level: "good", t: Date.now() });
    } catch (e) {
      await put("mission", { title: goal.slice(0, 48), goal, objectives: [], status: "active" });
      notify({ title: "Planned without AI", body: String(e), level: "warn", t: Date.now() });
    }
    missionBusy = ""; render();
  }

  function viewMissions(): HTMLElement {
    const b = brain;
    const missions = (b?.missions ?? []).slice().sort((a, b2) => (a.status === "done" ? 1 : 0) - (b2.status === "done" ? 1 : 0) || b2.created - a.created);
    const missionEl = (m: Mission) => h("div", { class: `xmission st-${m.status}` },
      h("div", { class: "xrow between" }, h("b", {}, m.title), h("span", { class: "xbadge" }, `${Math.round(progress(m) * 100)}%`)),
      m.goal ? h("small", {}, m.goal) : null,
      h("div", { class: "meter" }, h("i", { style: `width:${progress(m) * 100}%` })),
      h("div", { class: "xobjs" }, m.objectives.map((ob, i) => h("label", { class: "xobj" + (ob.done ? " done" : "") },
        h("input", { type: "checkbox", checked: ob.done, onchange: () => { const objectives = m.objectives.map((x, k) => (k === i ? { ...x, done: !x.done } : x)); const done = objectives.every((x) => x.done) && objectives.length > 0; void put("mission", { ...m, objectives, status: done ? "done" : m.status === "done" ? "active" : m.status }); } }),
        h("span", {}, ob.text)))),
      h("div", { class: "xrow" },
        h("input", { class: "hinput sm", placeholder: "Add objective", "aria-label": `Add objective to ${m.title}`, onkeydown: (e: KeyboardEvent) => { const t = (e.target as HTMLInputElement).value.trim(); if (e.key === "Enter" && t) void put("mission", { ...m, objectives: [...m.objectives, { text: t, done: false }] }); } }),
        h("select", { class: "hinput sm", "aria-label": "Status", onchange: (e: Event) => void put("mission", { ...m, status: (e.target as HTMLSelectElement).value }) }, ["active", "paused", "done"].map((s) => h("option", { value: s, selected: s === m.status ? "" : undefined }, s))),
        h("button", { class: "xx", "aria-label": `Delete mission ${m.title}`, onclick: () => void del("mission", m.id) }, "✕")));

    const projEl = (p: Project) => h("details", { class: "xproj" },
      h("summary", {}, h("b", {}, p.name), h("span", { class: "xbadge" }, p.status), h("small", {}, `${p.kind} · updated ${ago(p.updated)}`)),
      h("textarea", { class: "hinput", rows: "2", placeholder: "Summary", "aria-label": `Summary of ${p.name}`, onchange: (e: Event) => void put("project", { ...p, summary: (e.target as HTMLTextAreaElement).value }) }, p.summary),
      h("div", { class: "xrow" },
        h("select", { class: "hinput sm", "aria-label": "Status", onchange: (e: Event) => void put("project", { ...p, status: (e.target as HTMLSelectElement).value }) }, ["idea", "active", "paused", "done"].map((s) => h("option", { value: s, selected: s === p.status ? "" : undefined }, s))),
        h("button", { class: "hbtn-wide ghost sm", onclick: () => o.openMinds("planner", `Plan the next steps for my project "${p.name}": ${p.summary}`) }, "PLAN"),
        h("button", { class: "hbtn-wide ghost sm", onclick: () => o.openMinds("debate", `My project "${p.name}": ${p.summary}`) }, "CHALLENGE"),
        h("button", { class: "xx", "aria-label": `Delete project ${p.name}`, onclick: () => void del("project", p.id) }, "✕")),
      h("div", { class: "xlist" }, p.log.slice().reverse().slice(0, 8).map((l) => h("div", { class: "xitem" }, h("span", {}, l.text), h("small", {}, ago(l.t))))),
      h("input", { class: "hinput sm", placeholder: "Log progress and press Enter", "aria-label": `Log progress on ${p.name}`, onkeydown: (e: KeyboardEvent) => { const t = (e.target as HTMLInputElement).value.trim(); if (e.key === "Enter" && t) void put("project", { ...p, log: [...p.log, { t: Date.now(), text: t }] }); } }));

    const notesEl = h("div", { class: "xlist" });
    const paintNotes = () => {
      const q = noteQuery.toLowerCase();
      const list = (b?.notes ?? []).filter((n) => !q || (n.text + " " + n.project + " " + n.kind).toLowerCase().includes(q)).sort((a, c) => c.t - a.t).slice(0, 40);
      notesEl.replaceChildren(...(list.length ? list.map((n) => h("div", { class: `xitem xnote k-${n.kind}` }, h("span", { class: "xbadge" }, n.kind), h("span", {}, n.text), h("small", {}, `${n.project ? n.project + " · " : ""}${ago(n.t)}`), h("button", { class: "xx", "aria-label": "Forget this", onclick: () => void del("note", n.id) }, "✕"))) : [h("p", { class: "xmuted" }, "Say \"remember that…\" or add one here. Jarvis uses these in every thinking mode.")]));
    };
    paintNotes();
    paintNotesRef = paintNotes;

    return h("div", { class: "xgrid two" },
      h("div", { class: "xcol wide2" },
        card("MISSIONS",
          h("div", { class: "xrow" }, goal,
            h("button", { class: "hbtn-wide", disabled: missionBusy ? "" : undefined, onclick: () => { const g = goal.value.trim(); goal.value = ""; if (g) void planMission(g); } }, missionBusy ? "PLANNING…" : "PLAN WITH AI"),
            h("button", { class: "hbtn-wide ghost", onclick: () => { const g = goal.value.trim(); goal.value = ""; if (g) void put("mission", { title: g, goal: "", objectives: [], status: "active" }); } }, "ADD")),
          missionBusy ? h("p", { class: "xmuted" }, `Breaking "${missionBusy}" into objectives…`) : null,
          h("div", { class: "xmissions" }, missions.length ? missions.map(missionEl) : h("p", { class: "xmuted" }, "No missions yet. Give one a goal and Jarvis will break it into objectives.")))),
      h("div", { class: "xcol" },
        card("PROJECTS", h("div", { class: "xrow" }, pname, pkind, h("button", { class: "hbtn-wide", onclick: () => { const n = pname.value.trim(); pname.value = ""; if (n) void put("project", { name: n, kind: pkind.value, status: "active" }); } }, "ADD")),
          h("div", { class: "xlist" }, (b?.projects ?? []).slice().sort((x, y) => y.updated - x.updated).map(projEl))),
        card("MEMORY", nq, notesEl, h("div", { class: "xrow" }, ntext, nkind, h("button", { class: "hbtn-wide", onclick: addNote }, "SAVE")))));
  }

  // DIGITAL TWIN / PC
  async function loadPc() {
    try { [twin, wins, screens] = await Promise.all([call<Twin>("pc_twin"), call<Win[]>("pc_windows"), call<Screen[]>("pc_screens")]); } catch (e) { o.log(`twin: ${e}`); }
    await loadProcs();
    await loadBuild();
    if (sub === "pc") render();
  }
  async function loadProcs() { try { procs = await call<Proc[]>("pc_processes", { limit: 12 }); } catch { procs = []; } if (sub === "pc") render(); }
  async function runHealth() {
    healthBusy = true; if (sub === "pc") render();
    try { findings = await call<Finding[]>("pc_health"); } catch (e) { o.log(`health: ${e}`); }
    healthBusy = false; if (sub === "pc") render();
  }
  async function applyFix(f: Finding) {
    if (!f.fix) return;
    if (f.fix.confirm && !(await confirmBox(`${f.fix.label}?`, f.title, "caution", "DO IT"))) return;
    try { const r = await call<string>("pc_fix", { action: f.fix.action }); notify({ title: f.fix.label, body: r, level: "good", t: Date.now() }); }
    catch (e) { notify({ title: f.fix.label, body: String(e), level: "warn", t: Date.now() }); }
    void runHealth();
  }
  async function placeWin(id: number, place: string) {
    try { await call("pc_place", { id, place }); } catch (e) { notify({ title: "Window", body: String(e), level: "warn", t: Date.now() }); }
    setTimeout(() => void call<Win[]>("pc_windows").then((w) => { wins = w; if (sub === "pc") render(); }), 350);
  }

  function monitorMap(): HTMLElement {
    const list = screens.length ? screens : twin?.screens ?? [];
    if (!list.length) return h("p", { class: "xmuted" }, "No monitors reported.");
    const minX = Math.min(...list.map((s) => s.x)), minY = Math.min(...list.map((s) => s.y));
    const maxX = Math.max(...list.map((s) => s.x + s.w)), maxY = Math.max(...list.map((s) => s.y + s.h));
    const W = maxX - minX, H = maxY - minY;
    const map = h("div", { class: "xmonmap", style: `aspect-ratio:${W}/${H}` });
    for (const s of list) {
      map.append(h("div", { class: "xmon" + (s.primary ? " primary" : ""), style: `left:${((s.x - minX) / W) * 100}%;top:${((s.y - minY) / H) * 100}%;width:${(s.w / W) * 100}%;height:${(s.h / H) * 100}%` }, h("span", {}, `${s.index + 1}${s.primary ? " · MAIN" : ""} · ${s.w}×${s.h}`)));
    }
    for (const w of wins.filter((w) => !w.minimized).slice().reverse()) {
      map.append(h("button", { class: "xwin" + (w.focused ? " focused" : "") + (selWin === w.id ? " sel" : ""), title: `${w.app}: ${w.title}`, style: `left:${((w.x - minX) / W) * 100}%;top:${((w.y - minY) / H) * 100}%;width:${(w.w / W) * 100}%;height:${(w.h / H) * 100}%`, onclick: () => { selWin = w.id; render(); } }, h("span", {}, w.app || w.title)));
    }
    return map;
  }

  function viewPc(): HTMLElement {
    const t = twin;
    const sel = wins.find((w) => w.id === selWin);
    const lvlRank: Record<string, number> = { bad: 0, warn: 1, ok: 2 };
    return h("div", { class: "xgrid three" },
      h("div", { class: "xcol" },
        card("DIGITAL TWIN", t ? h("div", { class: "xtwin" },
          h("div", { class: "xtwin-host" }, h("b", {}, t.host), h("small", {}, t.os), h("small", {}, `Up ${dur(t.uptime_s)} · ${t.windows} windows`)),
          h("div", { class: "xtwin-part" }, h("span", { class: "xbadge" }, "CPU"), h("small", {}, t.cpu), h("div", { class: "xcores" }, t.cores.map((c) => h("i", { style: `height:${Math.max(4, c)}%`, title: `${c.toFixed(0)}%` })))),
          h("div", { class: "xtwin-part" }, h("span", { class: "xbadge" }, "MEMORY"), h("small", {}, `${t.mem_used_gb.toFixed(1)} of ${t.mem_total_gb.toFixed(0)} GB${t.swap_used_gb > 0.1 ? ` · swap ${t.swap_used_gb.toFixed(1)} GB` : ""}`), h("div", { class: "meter" }, h("i", { style: `width:${(t.mem_used_gb / Math.max(1, t.mem_total_gb)) * 100}%` }))),
          h("div", { class: "xtwin-part" }, h("span", { class: "xbadge" }, "GRAPHICS"), ...t.gpus.map((g) => h("small", { class: /basic render/i.test(g) ? "xwarn" : "" }, g + (/basic render/i.test(g) ? " — no driver" : "")))),
          ...t.disks.map((d) => h("div", { class: "xtwin-part" }, h("span", { class: "xbadge" }, `DISK ${d.mount}`), h("small", {}, `${gb(d.free_gb)} free of ${gb(d.total_gb)} · ${d.kind}`), h("div", { class: "meter" + (d.free_gb / Math.max(1, d.total_gb) < 0.1 ? " bad" : "") }, h("i", { style: `width:${(1 - d.free_gb / Math.max(1, d.total_gb)) * 100}%` })))),
          t.nets.length ? h("div", { class: "xtwin-part" }, h("span", { class: "xbadge" }, "NETWORK"), ...t.nets.map((n) => h("small", {}, `${n.name}: ↓ ${bytes(n.rx_mb * 1e6)} ↑ ${bytes(n.tx_mb * 1e6)}`))) : null,
          t.temps.length ? h("div", { class: "xtwin-part" }, h("span", { class: "xbadge" }, "TEMPERATURES"), ...t.temps.slice(0, 6).map(([l, c]) => h("small", { class: c > 85 ? "xwarn" : "" }, `${l}: ${c.toFixed(0)}°C`))) : null,
        ) : h("p", { class: "xmuted" }, "Building the twin…"), h("button", { class: "hbtn-wide ghost", onclick: () => void loadPc() }, "REFRESH")),
        card("HEALTH CHECK",
          healthBusy ? h("p", { class: "xmuted" }, "Checking processor, memory, disks, heat, graphics, network and Ollama…") : null,
          findings ? h("div", { class: "xlist" }, findings.slice().sort((a, b) => lvlRank[a.level] - lvlRank[b.level]).map((f) => h("div", { class: `xitem finding lvl-${f.level}` },
            h("b", {}, `${f.level === "ok" ? "✓" : f.level === "warn" ? "!" : "✕"} ${f.title}`), f.detail ? h("span", {}, f.detail) : null,
            f.fix ? h("button", { class: "hbtn-wide ghost sm", onclick: () => void applyFix(f) }, f.fix.label.toUpperCase()) : null))) : null,
          h("div", { class: "xrow" }, h("button", { class: "hbtn-wide", disabled: healthBusy ? "" : undefined, onclick: () => void runHealth() }, "RUN HEALTH CHECK"),
            h("button", { class: "hbtn-wide ghost", disabled: findings ? undefined : "", onclick: () => o.openMinds("troubleshoot", "My PC has these health findings. What's wrong and how do I fix it?", (findings ?? []).filter((f) => f.level !== "ok").map((f) => `${f.level.toUpperCase()} ${f.area}: ${f.title}. ${f.detail}`).join("\n") || "Everything was OK.") }, "EXPLAIN WITH AI")))),
      h("div", { class: "xcol" },
        card("MONITORS & WINDOWS", monitorMap(),
          sel ? h("div", { class: "xwinctl" }, h("b", {}, `${sel.app}: ${sel.title.slice(0, 60)}`),
            h("div", { class: "xchips" }, [["left", "◧ LEFT"], ["right", "◨ RIGHT"], ["top", "⬒ TOP"], ["bottom", "⬓ BOTTOM"], ["center", "▣ CENTER"], ["max", "⛶ MAX"], ["min", "▁ MIN"], ["focus", "◉ FOCUS"], ["close", "✕ CLOSE"]].map(([p, l]) => h("button", { class: "xchip sm", onclick: () => void placeWin(sel.id, p) }, l)),
              (screens.length > 1 ? screens : []).map((s) => h("button", { class: "xchip sm", onclick: () => void placeWin(sel.id, `monitor ${s.index + 1}`) }, `→ MONITOR ${s.index + 1}`)))) : h("p", { class: "xmuted" }, "Click a window on the map to move it. Or say \"snap chrome left\", \"move spotify to monitor 2\", \"tile code and chrome\"."),
          h("div", { class: "xlist winlist" }, wins.slice(0, 14).map((w) => h("button", { class: "xitem btn" + (selWin === w.id ? " sel" : ""), onclick: () => { selWin = w.id; render(); } }, h("b", {}, w.app), h("span", {}, w.title.slice(0, 70)), h("small", {}, `monitor ${w.monitor + 1}${w.minimized ? " · minimized" : w.maximized ? " · maximized" : ""}`))))),
        card("REMOTE MOUSE & KEYBOARD", pad,
          h("div", { class: "xrow" }, h("button", { class: "hbtn-wide ghost sm", onclick: () => void call("pc_input", { action: "click", button: "left" }) }, "CLICK"), h("button", { class: "hbtn-wide ghost sm", onclick: () => void call("pc_input", { action: "click", button: "left", double: true }) }, "DOUBLE"), h("button", { class: "hbtn-wide ghost sm", onclick: () => void call("pc_input", { action: "click", button: "right" }) }, "RIGHT")),
          h("div", { class: "xrow" }, keysIn, h("button", { class: "hbtn-wide ghost sm", onclick: () => keysIn.value.trim() && void call("pc_input", { action: "keys", text: keysIn.value.trim() }).catch((e) => notify({ title: "Keys", body: String(e), level: "warn", t: Date.now() })) }, "PRESS")),
          h("div", { class: "xrow" }, typeIn, h("button", { class: "hbtn-wide ghost sm", onclick: () => { const t = typeIn.value; if (t) setTimeout(() => void call("pc_input", { action: "type", text: t }), 1500); notify({ title: "Typing in 1.5 s", body: "Click into the app you want it in.", level: "info", t: Date.now() }); } }, "TYPE")))),
      h("div", { class: "xcol" },
        card("PROGRAMS", h("div", { class: "xtable" },
          h("div", { class: "xtr head" }, h("span", {}, "NAME"), h("span", {}, "CPU"), h("span", {}, "MEMORY"), h("span", {})),
          procs.map((p) => h("div", { class: "xtr" }, h("span", {}, p.name), h("span", {}, `${p.cpu.toFixed(1)}%`), h("span", {}, p.mem_mb >= 1024 ? `${(p.mem_mb / 1024).toFixed(1)} GB` : `${p.mem_mb.toFixed(0)} MB`),
            h("button", { class: "xx", "aria-label": `End ${p.name}`, title: "End task", onclick: () => void onConfirm({ kind: "kill", value: p.name, risk: "caution", label: `End every ${p.name} process? Unsaved work in it will be lost.` }) }, "✕")))),
          h("button", { class: "hbtn-wide ghost", onclick: () => void loadProcs() }, "REFRESH")),
        card("DEVELOPER · REBUILD MURMUR", build?.found ? h("div", { class: "xlist" },
            h("small", { class: "xmuted" }, `Source: ${build.folder}`),
            h("div", { class: "kv" }, h("span", {}, "LAST INSTALLER"), h("span", {}, build.setup_modified ? ago(build.setup_modified) : "never"), h("span", {}, "BUILD LOG"), h("span", {}, build.log_modified ? ago(build.log_modified) : "—")),
            build.result ? h("div", { class: "kv" }, h("span", {}, "LAST AUTO-BUILD"), h("span", { class: build.result === "OK" ? "" : "xwarn" }, build.result === "OK" ? "installed" : "failed — see build.log")) : null,
            build.log_tail.length ? h("pre", { class: "xpre" }, build.log_tail.join("\n")) : null,
            toggle("Let Claude update Murmur", build.auto, (v) => void saveDev(build!.folder, v), "When Claude drops a build request in this folder, Murmur builds, installs and reopens itself. Off by default."),
            h("button", { class: "hbtn-wide", onclick: () => void startBuild() }, "BUILD & INSTALL")) :
          h("div", { class: "xlist" }, h("p", { class: "xmuted" }, "Point this at Murmur's source folder (the one with Build Murmur.bat) to rebuild and update Murmur from here."),
            h("input", { class: "hinput", placeholder: "C:\\Users\\you\\dev\\murmur", "aria-label": "Murmur source folder", onchange: (e: Event) => void saveDev((e.target as HTMLInputElement).value.trim(), false) }))),
        card("TERMINAL", h("div", { class: "xrow" }, shellIn, riskEl, h("button", { class: "hbtn-wide", disabled: shellBusy ? "" : undefined, onclick: () => shellIn.value.trim() && void runShell(shellIn.value.trim()) }, shellBusy ? "RUNNING…" : "RUN")),
          h("small", { class: "xmuted" }, "Every command is shown to you before it runs. Risky ones need a second OK."),
          shellOut ? h("div", { class: "xshell" }, h("small", {}, `> ${shellOut.cmd}  ·  exit ${shellOut.code}${shellOut.timed_out ? " (stopped after 2 min)" : ""} · ${shellOut.ms} ms`), h("pre", { class: "xpre" }, (shellOut.stdout || "") + (shellOut.stderr ? "\n" + shellOut.stderr : "") || "(no output)")) : null)));
  }

  // FILES
  async function loadRoots() { try { roots = await call<FileEntry[]>("fs_roots"); } catch { roots = []; } if (sub === "files") render(); }
  async function openDir(p: string) {
    fileErr = ""; fileQuery = "";
    try { files = await call<FileEntry[]>("fs_list", { path: p }); cwd = p; } catch (e) { fileErr = String(e); }
    render();
  }
  async function searchFiles(q: string) {
    if (!cwd || !q.trim()) return;
    fileErr = "Searching…"; render();
    try { files = await call<FileEntry[]>("fs_search", { root: cwd, query: q }); fileErr = files.length ? "" : "Nothing found."; } catch (e) { fileErr = String(e); }
    render();
  }
  const icon = (f: FileEntry) => (f.dir ? "▣" : /^(png|jpe?g|gif|webp|bmp|svg)$/.test(f.ext) ? "◩" : /^(mp4|mkv|mov|avi|webm)$/.test(f.ext) ? "▶" : /^(mp3|wav|flac|m4a|ogg)$/.test(f.ext) ? "♪" : /^(stl|obj|glb|gltf|step|stp|3mf)$/.test(f.ext) ? "⬡" : /^(zip|rar|7z|tar|gz)$/.test(f.ext) ? "▤" : /^(ts|js|rs|py|html|css|json|c|cpp|cs|java|go|md)$/.test(f.ext) ? "⟨⟩" : "▢");
  function viewFiles(): HTMLElement {
    const parts = cwd ? cwd.split(/[\\/]/).filter(Boolean) : [];
    const sep = cwd.includes("\\") ? "\\" : "/";
    const crumbs = parts.map((p, i) => {
      let path = parts.slice(0, i + 1).join(sep);
      if (/^[A-Za-z]:$/.test(parts[0])) path += i === 0 ? sep : ""; else path = sep + path;
      return h("button", { class: "xcrumb", onclick: () => void openDir(path) }, p);
    });
    const q = h("input", { class: "hinput", placeholder: cwd ? "Search in this folder" : "Open a folder first", "aria-label": "Search files", value: fileQuery }) as HTMLInputElement;
    q.addEventListener("keydown", (e) => { if (e.key === "Enter") { fileQuery = q.value; void searchFiles(q.value); } });
    return h("div", { class: "xgrid files" },
      h("div", { class: "xcol" }, card("PLACES", h("div", { class: "xlist" }, roots.map((r) => h("button", { class: "xitem btn" + (cwd === r.path ? " sel" : ""), onclick: () => void openDir(r.path) }, h("b", {}, `▣ ${r.name}`), h("small", {}, r.path)))))),
      h("div", { class: "xcol" }, card("HOLOGRAPHIC FILE EXPLORER",
        h("div", { class: "xrow" }, h("nav", { class: "xcrumbs", "aria-label": "Folder path" }, crumbs.length ? crumbs : h("span", { class: "xmuted" }, "Pick a place")), q),
        fileErr ? h("p", { class: "xmuted" }, fileErr) : null,
        h("div", { class: "xfiles" }, files.map((f) => h("button", { class: "xfile" + (f.dir ? " dir" : ""), title: f.path, ondblclick: () => (f.dir ? void openDir(f.path) : void call("launch_target", { target: f.path }).catch((e) => notify({ title: "Open", body: String(e), level: "warn", t: Date.now() }))), onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLElement).dispatchEvent(new MouseEvent("dblclick")); } },
          h("i", { "aria-hidden": "true" }, icon(f)), h("b", {}, f.name), h("small", {}, f.dir ? "folder" : `${bytes(f.size)} · ${f.modified ? ago(f.modified) : ""}`)))),
        h("small", { class: "xmuted" }, "Double-click (or Enter) to open. Files open in their usual app."))));
  }

  // PROTOCOLS & SCHEDULE
  function protoEditor(p: Protocol): HTMLElement {
    let steps = p.steps.map((s) => ({ ...s }));
    const name = h("input", { class: "hinput", value: p.name, "aria-label": "Protocol name" }) as HTMLInputElement;
    const phrases = h("input", { class: "hinput", value: p.phrases.join(", "), placeholder: "Also say… (comma separated)", "aria-label": "Trigger phrases" }) as HTMLInputElement;
    const list = h("div", { class: "xsteps" });
    const paint = () => list.replaceChildren(...steps.map((s, i) => h("div", { class: "xrow step" },
      h("span", { class: "xnum" }, String(i + 1)),
      h("select", { class: "hinput sm", "aria-label": `Step ${i + 1} kind`, onchange: (e: Event) => { s.kind = (e.target as HTMLSelectElement).value; } }, STEP_KINDS.map(([k, l]) => h("option", { value: k, selected: k === s.kind ? "" : undefined }, l))),
      h("input", { class: "hinput sm", value: s.value, "aria-label": `Step ${i + 1} value`, oninput: (e: Event) => { s.value = (e.target as HTMLInputElement).value; } }),
      h("button", { class: "xx", "aria-label": `Move step ${i + 1} up`, onclick: () => { if (i) { [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]]; paint(); } } }, "↑"),
      h("button", { class: "xx", "aria-label": `Remove step ${i + 1}`, onclick: () => { steps.splice(i, 1); paint(); } }, "✕"))));
    paint();
    const isOpen = openProtos.has(p.id);
    return h("div", { class: "xproto" + (isOpen ? " open" : "") },
      h("div", { class: "xproto-head" },
        h("button", { class: "xproto-name", "aria-expanded": String(isOpen), onclick: () => { if (isOpen) openProtos.delete(p.id); else openProtos.add(p.id); render(); } }, h("b", {}, p.name), h("small", {}, `${p.steps.length} steps${p.phrases.length ? ` · "${p.phrases[0]}"` : ""}${p.last_run ? ` · ran ${ago(p.last_run)}` : ""}`)),
        h("button", { class: "hbtn-wide sm", "aria-label": `Run ${p.name}`, onclick: () => { void call("protocol_run", { id: p.id }); notify({ title: p.name, body: "Engaging…", level: "info", t: Date.now() }, false); } }, "RUN")),
      isOpen ? h("div", { class: "xproto-body" }, field("Name", name), field("Trigger phrases", phrases), list,
      h("div", { class: "xrow" },
        h("button", { class: "hbtn-wide ghost sm", onclick: () => { steps.push({ kind: "command", value: "" }); paint(); } }, "+ STEP"),
        h("button", { class: "hbtn-wide sm", onclick: () => void put("protocol", { ...p, name: name.value.trim() || p.name, phrases: phrases.value.split(",").map((x) => x.trim()).filter(Boolean), steps: steps.filter((s) => s.value.trim()) }) }, "SAVE"),
        h("button", { class: "xx", "aria-label": `Delete ${p.name}`, onclick: () => void del("protocol", p.id) }, "✕")),
      h("small", { class: "xmuted" }, "Say: anything you'd say to Jarvis (\"snap code left\", \"system status\"). Open: an app, site or file. Keys: a shortcut like win+d. PowerShell steps always ask first.")) : null);
  }
  function viewProtocols(): HTMLElement {
    const b = brain;
    const days: number[] = [];
    const at = h("input", { class: "hinput sm", type: "time", value: "08:00", "aria-label": "Time" }) as HTMLInputElement;
    const cmd = h("input", { class: "hinput", placeholder: "What to do — e.g. run focus protocol", "aria-label": "Scheduled command" }) as HTMLInputElement;
    const once = h("input", { type: "checkbox", "aria-label": "Only once" }) as HTMLInputElement;
    const dayBtns = h("div", { class: "xdays" }, DAY.map((d, i) => h("button", { class: "xday", "aria-pressed": "false", "aria-label": ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][i], onclick: (e: Event) => { const el = e.currentTarget as HTMLElement; const k = days.indexOf(i); if (k >= 0) days.splice(k, 1); else days.push(i); el.setAttribute("aria-pressed", String(k < 0)); } }, d)));
    return h("div", { class: "xgrid two" },
      h("div", { class: "xcol" }, card("PROTOCOLS",
        h("p", { class: "xmuted" }, "One command, many actions. Say \"activate stark protocol\" or a trigger phrase like \"suit up\"."),
        h("div", { class: "xlist" }, (b?.protocols ?? []).map(protoEditor)),
        h("button", { class: "hbtn-wide ghost", onclick: () => void put("protocol", { name: "New Protocol", phrases: [], steps: [{ kind: "command", value: "system status" }] }) }, "+ NEW PROTOCOL"))),
      h("div", { class: "xcol" }, card("AUTONOMOUS SCHEDULER",
        h("p", { class: "xmuted" }, "Only tasks you add here (or ask for by voice, like \"every weekday at 7:30 run focus protocol\") run on their own."),
        h("div", { class: "xlist" }, (b?.schedule ?? []).map((j) => h("div", { class: "xitem job" + (j.enabled ? "" : " off") },
          toggle(`${j.at} · ${j.name}`, j.enabled, (v) => void put("job", { ...j, enabled: v }), `${j.once ? "once" : j.days.length ? j.days.map((d) => DAY[d]).join(" ") : "every day"} · "${j.command}"${j.last_run ? ` · ran ${ago(j.last_run)}` : ""}`),
          h("button", { class: "xx", "aria-label": `Delete ${j.name}`, onclick: () => void del("job", j.id) }, "✕")))),
        h("div", { class: "xform" }, h("div", { class: "xrow" }, at, dayBtns, h("label", { class: "xcheck" }, once, "once")), cmd,
          h("button", { class: "hbtn-wide", onclick: () => { const c = cmd.value.trim(); if (c) void put("job", { name: c.charAt(0).toUpperCase() + c.slice(1), command: c, at: at.value, days: days.slice().sort(), once: once.checked, enabled: true }); } }, "ADD TO SCHEDULE")))));
  }

  // SMART HOME
  async function loadHome() {
    homeBusy = true; homeErr = ""; render();
    try { entities = await call<Entity[]>("home_states"); } catch (e) { homeErr = String(e); entities = []; }
    homeBusy = false; render();
  }
  function viewHome(): HTMLElement {
    const hm = brain?.home;
    const url = h("input", { class: "hinput", placeholder: "http://homeassistant.local:8123", value: hm?.ha_url ?? "", "aria-label": "Home Assistant address" }) as HTMLInputElement;
    const tok = h("input", { class: "hinput", type: "password", placeholder: "Long-lived access token", value: hm?.ha_token ?? "", "aria-label": "Home Assistant token" }) as HTMLInputElement;
    const dn = h("input", { class: "hinput", placeholder: "Name — e.g. Bedroom AC", "aria-label": "Device name" }) as HTMLInputElement;
    const don = h("input", { class: "hinput", placeholder: "ON link — e.g. http://192.168.1.50/on", "aria-label": "On link" }) as HTMLInputElement;
    const doff = h("input", { class: "hinput", placeholder: "OFF link", "aria-label": "Off link" }) as HTMLInputElement;
    const dm = h("select", { class: "hinput sm", "aria-label": "Method" }, h("option", { value: "post" }, "POST"), h("option", { value: "get" }, "GET")) as HTMLSelectElement;
    const ent = (e: Entity) => {
      const on = !["off", "closed", "unavailable", "unknown", "locked", "docked", "idle"].includes(e.state);
      return h("div", { class: "xdev" + (on ? " on" : "") },
        h("i", { "aria-hidden": "true" }, e.domain === "light" ? "✺" : e.domain === "climate" ? "❄" : e.domain === "fan" ? "✣" : e.domain === "cover" ? "▤" : e.domain === "lock" ? "⚿" : "⏻"),
        h("b", {}, e.name), h("small", {}, `${e.state}${e.level != null ? ` · ${e.level}${e.domain === "climate" ? "°" : "%"}` : ""}`),
        h("div", { class: "xrow" },
          h("button", { class: "hbtn-wide sm", onclick: () => void call("home_set", { id: e.id, on: true }).then(loadHome).catch((x) => notify({ title: e.name, body: String(x), level: "warn", t: Date.now() })) }, "ON"),
          h("button", { class: "hbtn-wide ghost sm", onclick: () => void call("home_set", { id: e.id, on: false }).then(loadHome).catch((x) => notify({ title: e.name, body: String(x), level: "warn", t: Date.now() })) }, "OFF")),
        e.domain === "climate" || e.domain === "light" ? h("input", { type: "range", min: e.domain === "climate" ? "16" : "1", max: e.domain === "climate" ? "30" : "100", value: String(e.level ?? (e.domain === "climate" ? 24 : 60)), "aria-label": `${e.name} level`, onchange: (ev: Event) => void call("home_set", { id: e.id, level: Number((ev.target as HTMLInputElement).value) }).then(loadHome) }) : null,
        e.source === "webhook" ? h("button", { class: "xx", "aria-label": `Remove ${e.name}`, onclick: () => void del("device", e.id).then(loadHome) }, "✕") : null);
    };
    return h("div", { class: "xgrid two" },
      h("div", { class: "xcol wide2" }, card("DEVICES",
        homeBusy ? h("p", { class: "xmuted" }, "Connecting…") : null, homeErr ? h("p", { class: "xwarn" }, homeErr) : null,
        entities.length ? h("div", { class: "xdevs" }, entities.map(ent)) : !homeBusy ? h("p", { class: "xmuted" }, "No devices yet. Connect Home Assistant or add a device with its own on/off links. Then say \"turn on the bedroom AC\" or \"set the AC to 23\".") : null,
        h("button", { class: "hbtn-wide ghost", onclick: () => void loadHome() }, "REFRESH"))),
      h("div", { class: "xcol" },
        card("HOME ASSISTANT", h("p", { class: "xmuted" }, "Works with most brands (lights, plugs, air conditioners, fans, blinds). In Home Assistant: Profile → Security → Long-lived access tokens."), field("Address", url), field("Token", tok),
          h("button", { class: "hbtn-wide", onclick: () => void put("home", { ha_url: url.value, ha_token: tok.value, devices: [] }).then(loadHome) }, "SAVE & CONNECT")),
        card("YOUR OWN DEVICE", h("p", { class: "xmuted" }, "For an ESP32, a Shelly plug or an IR blaster that turns on and off when a web link is opened."), dn, don, doff, dm,
          h("button", { class: "hbtn-wide", onclick: () => { if (dn.value.trim() && don.value.trim()) void put("device", { name: dn.value.trim(), kind: "webhook", on_url: don.value.trim(), off_url: doff.value.trim(), method: dm.value }).then(loadHome); } }, "ADD DEVICE"))));
  }

  // PRIVACY & VOICE
  async function recordClip() {
    voiceBusy = true; voiceMsg = `Recording clip ${voiceClips.length + 1} of 3 — read the sentence out loud…`; render();
    try {
      const r = await call<{ ok: boolean; embedding: number[]; message: string }>("voice_sample", { secs: 4 });
      if (r.ok) { voiceClips.push(r.embedding); voiceMsg = voiceClips.length < 3 ? `Got it. ${3 - voiceClips.length} more.` : "Saving your voiceprint…"; }
      else voiceMsg = r.message;
      if (voiceClips.length >= 3) { await call("voice_save", { clips: voiceClips }); voiceClips = []; voiceMsg = "Voiceprint saved. Try TEST MY VOICE."; await loadBrain(); }
    } catch (e) { voiceMsg = String(e); }
    voiceBusy = false; render();
  }
  async function testVoice() {
    voiceBusy = true; voiceMsg = "Listening for 4 seconds — say anything…"; render();
    try { const r = await call<{ ok: boolean; score: number; matched: boolean; message: string }>("voice_sample", { secs: 4 }); voiceMsg = !r.ok ? r.message : r.matched ? `✓ That's you (${Math.round(r.score * 100)}% match).` : `✕ Didn't match (${Math.round(r.score * 100)}%).`; }
    catch (e) { voiceMsg = String(e); }
    voiceBusy = false; render();
  }
  const SENTENCES = ["Jarvis, run the stark protocol and show me the digital twin.", "The quick brown fox jumps over the lazy dog near the river bank.", "Open the workshop, I want to design a new robot arm today."];
  function viewPrivacy(): HTMLElement {
    const p = brain?.privacy;
    const set = (k: keyof Privacy) => (v: boolean) => { if (brain) void put("privacy", { ...brain.privacy, [k]: v }); };
    const hasPrint = (brain?.voiceprint?.length ?? 0) > 0;
    return h("div", { class: "xgrid two" },
      h("div", { class: "xcol" }, card("PRIVACY CONTROLS", !p ? h("p", { class: "xmuted" }, "Loading…") : h("div", { class: "xtoggles" },
        toggle("Situational awareness", p.track_activity, set("track_activity"), "Notice which app is in front, to adapt and suggest. Stays on this PC."),
        toggle("Predictive suggestions", p.predictions, set("predictions"), "Learn your routine from commands you give."),
        toggle("Emergency alerts", p.emergency_alerts, set("emergency_alerts"), "Speak up when the PC overheats, fills up or overloads."),
        toggle("Screen vision", p.screen_vision, set("screen_vision"), "Let the vision model look at your screen when you ask."),
        toggle("Camera vision", p.camera_vision, set("camera_vision"), "Use the webcam in the Vision tab. Only while that tab is open."),
        toggle("Voice lock", p.voice_lock && hasPrint, (v) => { if (v && !hasPrint) { voiceMsg = "Record your voice first."; render(); return; } set("voice_lock")(v); }, "Terminal, protocols, ending programs and typing only run when your voice matches.")),
        h("p", { class: "xmuted" }, "Nothing here leaves your PC. Pictures sent to the vision model go to Ollama on this machine and aren't saved. Research mode looks things up on Wikipedia and Google News."))),
      h("div", { class: "xcol" }, card("VOICE IDENTITY",
        h("p", {}, hasPrint ? "Your voiceprint is saved." : "Teach Jarvis your voice: record three short clips."),
        h("p", { class: "xmuted" }, "This tells your voice from a guest's or a video's. It's a convenience, not a password: a recording of you could fool it."),
        !hasPrint || voiceClips.length ? h("blockquote", { class: "xquote" }, `"${SENTENCES[voiceClips.length % 3]}"`) : null,
        h("div", { class: "xrow" },
          h("button", { class: "hbtn-wide", disabled: voiceBusy ? "" : undefined, onclick: () => void recordClip() }, hasPrint && !voiceClips.length ? "RE-RECORD" : `RECORD CLIP ${voiceClips.length + 1}/3`),
          h("button", { class: "hbtn-wide ghost", disabled: voiceBusy || !hasPrint ? "" : undefined, onclick: () => void testVoice() }, "TEST MY VOICE"),
          hasPrint ? h("button", { class: "hbtn-wide ghost", onclick: () => void call("voice_clear").then(loadBrain).then(render) }, "FORGET") : null),
        voiceMsg ? h("p", { class: "xstatus", role: "status" }, voiceMsg) : null),
        card("PEOPLE RECOGNITION", h("p", { class: "xmuted" }, "Face ID can recognise other people too — but only add someone after they've said yes. Each person is stored as numbers, never as a photo, and you can remove them any time in the FACE ID tab."))));
  }

  // ── events ──
  void on<Agent[]>("agents", (a) => { agents = a; if (active && sub === "overview") paintAgents(); });
  void on<Suggestion[]>("predictions", (p) => { preds = p; if (active && sub === "overview") paintPreds(); });
  void on<Ctx>("context", (c) => { ctx = c; if (active && sub === "overview") paintCtx(); });
  void on<Notice>("notify", (n) => notify(n, false)); // the backend's own notices already pop up
  void on("brain-changed", () => void loadBrain().then(() => { if (active && sub !== "pc" && sub !== "files" && sub !== "home") render(); }));
  void on<Confirm>("confirm", (c) => void onConfirm(c));
  void on<Finding[]>("health", (f) => { findings = f; if (active && sub === "pc") render(); });
  void on("show-processes", () => { if (active) setSub("pc"); });
  void on<string>("mission-plan", (g) => { setSub("missions"); void planMission(g); });
  void on<boolean>("talking", (b) => { talking = b; });
  void on("voice-word", () => { voiceAmp = 1; });

  let timer = 0;
  return {
    async show(section?: string) {
      active = true;
      if (section && SUBS.some(([id]) => id === section)) sub = section as Sub;
      await Promise.all([loadBrain(), loadHistory()]);
      try { agents = await call<Agent[]>("agents_list"); preds = await call<Suggestion[]>("predictions_now"); ctx = await call<Ctx>("context_get"); } catch { /* fine */ }
      setSub(sub);
      void poll();
      clearInterval(timer);
      timer = window.setInterval(() => void poll(), 1500);
    },
    hide() { active = false; clearInterval(timer); stopMic(); },
    step(now: number) {
      if (!active || sub !== "overview") return;
      voiceAmp *= 0.9;
      drawCore(now);
      drawWave();
    },
    isActive: () => active,
    notify,
    confirm: confirmBox,
    escape: esc,
    inTauri,
  };
}
