// The MINDS tab: Jarvis's thinking modes. Each streams a structured answer from the local
// model, using your saved projects and decisions as context. Research mode pulls sources
// from Wikipedia and the news first. Results can be saved to memory or turned into a mission.
import { call, on } from "./api";
import { h, md, uid, ago, card, fill } from "./xui";

interface Source { title: string; url: string; text: string }
interface MindEvent { id: string; delta: string; done: boolean; error: string; sources: Source[]; status: string }
interface Run { id: string; mode: string; prompt: string; context: string; text: string; sources: Source[]; status: string; error: string; done: boolean; t: number }

export const MODES: { id: string; name: string; blurb: string; hint: string; icon: string }[] = [
  { id: "genius", name: "GENIUS MODE", blurb: "Break down a hard problem and solve it step by step.", hint: "How do I make my robot arm hold a cup without crushing it?", icon: "✦" },
  { id: "research", name: "RESEARCH", blurb: "Investigate a topic and write a technical report with sources.", hint: "Solid-state batteries in 2026", icon: "⌕" },
  { id: "debate", name: "DEBATE", blurb: "Challenge your idea and find its flaws.", hint: "I'll sell Murmur as a one-time $29 app instead of a subscription", icon: "⚔" },
  { id: "decide", name: "DECISION ENGINE", blurb: "Compare options, score them and recommend one.", hint: "Rust vs Go vs Node for the Splitfolk backend", icon: "⚖" },
  { id: "architect", name: "CODE ARCHITECT", blurb: "Design a whole software system.", hint: "A running-partner app with chat, route matching and race events", icon: "⌘" },
  { id: "planner", name: "PROTOTYPE PLANNER", blurb: "Turn an idea into milestones and objectives.", hint: "A smart plant pot that waters itself and reports to my phone", icon: "⇶" },
  { id: "engineer", name: "AI ENGINEER", blurb: "Design mechanical and electronic projects.", hint: "A 4-wheel ESP32 rover with a camera and obstacle avoidance", icon: "⚙" },
  { id: "materials", name: "MATERIAL RESEARCH", blurb: "Compare materials and their properties.", hint: "A lightweight drone arm that survives crashes", icon: "◈" },
  { id: "analyzer", name: "DESIGN ANALYZER", blurb: "Find weaknesses in a design.", hint: "A 3D-printed PLA wall shelf bracket, 4 mm thick, holding 10 kg", icon: "⌖" },
  { id: "simulation", name: "SIMULATION", blurb: "Explain simulation or test results.", hint: "Paste your simulation output or measurements…", icon: "∿" },
  { id: "troubleshoot", name: "TROUBLESHOOT", blurb: "Work out what's wrong with the PC.", hint: "My PC freezes when I open Chrome and Blender together", icon: "⚕" },
];
const STORE = "murmur-minds-runs";

interface Opts { root: HTMLElement; log: (m: string) => void }

export function createMinds(o: Opts) {
  const root = h("div", { class: "xview xminds", "data-x": "minds" });
  o.root.append(root);
  let mode = "genius";
  let runs: Run[] = [];
  try { runs = JSON.parse(localStorage.getItem(STORE) ?? "[]"); } catch { runs = []; }
  let current: Run | null = runs[0] ?? null;
  let active = false;
  let saveMsg = "";

  const prompt = h("textarea", { class: "hinput", rows: "4", "aria-label": "What should Jarvis think about?" }) as HTMLTextAreaElement;
  const context = h("textarea", { class: "hinput mono", rows: "3", placeholder: "Optional: paste notes, code, data or a design description", "aria-label": "Extra context" }) as HTMLTextAreaElement;
  const out = h("article", { class: "xreport", "aria-live": "polite" });
  const modesEl = h("div", { class: "xmodes", role: "radiogroup", "aria-label": "Thinking mode" });
  const side = h("div", { class: "xcol" });
  const main = h("div", { class: "xcol wide2" });
  root.append(h("div", { class: "xgrid minds" }, side, main));
  prompt.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) start(); });

  function persist() { try { localStorage.setItem(STORE, JSON.stringify(runs.slice(0, 20))); } catch { /* full */ } }

  function start(p?: string, m?: string, ctx?: string) {
    const text = (p ?? prompt.value).trim();
    if (!text) { prompt.focus(); return; }
    if (m) mode = m;
    if (current && !current.done) void call("mind_stop", { id: current.id });
    current = { id: uid(), mode, prompt: text, context: ctx ?? context.value, text: "", sources: [], status: "Starting…", error: "", done: false, t: Date.now() };
    runs.unshift(current); runs = runs.slice(0, 20);
    prompt.value = text;
    saveMsg = "";
    render();
    void call("mind_start", { id: current.id, mode, prompt: text, context: current.context || null }).catch((e) => { if (current) { current.error = String(e); current.done = true; paintOut(); } });
  }

  function paintOut() {
    const r = current;
    if (!r) { out.replaceChildren(h("div", { class: "xempty" }, h("b", {}, "Pick a mode, ask anything."), h("p", {}, "Answers stream here. Ctrl+Enter runs."))); return; }
    const M = MODES.find((x) => x.id === r.mode);
    const body = h("div", { class: "md", html: md(r.text) });
    body.querySelectorAll("a[data-ext]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); void call("launch_target", { target: (a as HTMLAnchorElement).href }); }));
fill(    out, 
      h("header", {}, h("span", { class: "xbadge" }, M?.name ?? r.mode), h("h2", {}, r.prompt), h("small", {}, ago(r.t))),
      !r.done ? h("p", { class: "xstatus" }, h("i", { class: "xspin", "aria-hidden": "true" }), r.status || "Thinking…") : null,
      r.error ? h("p", { class: "xwarn" }, r.error) : null,
      body,
      r.sources.length ? h("div", { class: "xsources" }, h("h4", {}, "SOURCES"), h("ol", {}, r.sources.map((s) => h("li", {}, h("a", { href: s.url, onclick: (e: Event) => { e.preventDefault(); if (s.url) void call("launch_target", { target: s.url }); } }, s.title))))) : null,
      r.done && r.text ? h("div", { class: "xrow" },
        h("button", { class: "hbtn-wide ghost sm", onclick: () => void navigator.clipboard.writeText(r.text).then(() => { saveMsg = "Copied."; paintOut(); }) }, "COPY"),
        h("button", { class: "hbtn-wide ghost sm", onclick: () => void call("brain_put", { kind: "note", item: { kind: r.mode === "decide" ? "decision" : r.mode === "planner" || r.mode === "engineer" ? "invention" : "note", text: `${M?.name ?? r.mode}: ${r.prompt} — ${r.text.replace(/\s+/g, " ").slice(0, 600)}`, project: "" } }).then(() => { saveMsg = "Saved to memory."; paintOut(); }) }, "SAVE TO MEMORY"),
        h("button", { class: "hbtn-wide ghost sm", onclick: () => void call("mind_json", { kind: "steps", prompt: `${r.prompt}\n\n${r.text.slice(0, 6000)}` }).then((v: any) => call("brain_put", { kind: "mission", item: { title: v.title || r.prompt.slice(0, 40), goal: v.goal || r.prompt, objectives: (v.objectives ?? []).map((t: string) => ({ text: t, done: false })), status: "active" } })).then(() => { saveMsg = "Mission created in Mission Control."; paintOut(); }).catch((e) => { saveMsg = String(e); paintOut(); }) }, "MAKE IT A MISSION"),
        h("button", { class: "hbtn-wide ghost sm", onclick: () => start(r.prompt, "debate", r.text.slice(0, 8000)) }, "CHALLENGE THIS"),
        saveMsg ? h("span", { class: "xmuted", role: "status" }, saveMsg) : null) : null,
      !r.done ? h("button", { class: "hbtn-wide ghost sm", onclick: () => { void call("mind_stop", { id: r.id }); } }, "STOP") : null);
  }

  function render() {
    const M = MODES.find((x) => x.id === mode)!;
    prompt.placeholder = M.hint;
    modesEl.replaceChildren(...MODES.map((x) => h("button", { class: "xmode" + (x.id === mode ? " on" : ""), role: "radio", "aria-checked": String(x.id === mode), onclick: () => { mode = x.id; render(); } }, h("i", { "aria-hidden": "true" }, x.icon), h("b", {}, x.name), h("small", {}, x.blurb))));
    side.replaceChildren(card("MODE", modesEl));
fill(    main, 
      card(M.name, prompt, h("details", {}, h("summary", {}, "Add context"), context),
        h("div", { class: "xrow" }, h("button", { class: "hbtn-wide", onclick: () => start() }, "THINK"), h("small", { class: "xmuted" }, "Runs on your PC with Ollama. Uses what you've saved in Mission Control."))),
      out,
      runs.length > 1 ? card("EARLIER", h("div", { class: "xlist" }, runs.slice(0, 12).map((r) => h("button", { class: "xitem btn" + (r === current ? " sel" : ""), onclick: () => { current = r; mode = r.mode; render(); } }, h("b", {}, r.prompt.slice(0, 70)), h("small", {}, `${MODES.find((x) => x.id === r.mode)?.name ?? r.mode} · ${ago(r.t)}${r.done ? "" : " · running"}`))))) : null);
    paintOut();
  }

  let paintQueued = false;
  void on<MindEvent>("mind", (e) => {
    const r = runs.find((x) => x.id === e.id);
    if (!r) return;
    r.text += e.delta;
    if (e.sources?.length) r.sources = e.sources;
    if (e.status) r.status = e.status;
    if (e.error) r.error = e.error;
    if (e.done) { r.done = true; persist(); }
    if (active && r === current && !paintQueued) { paintQueued = true; requestAnimationFrame(() => { paintQueued = false; paintOut(); if (r.done) render(); }); }
  });
  void on<{ mode: string; prompt: string }>("mind-open", (m) => start(m.prompt, m.mode));

  render();
  return {
    show() { active = true; render(); },
    hide() { active = false; },
    run(m: string, p: string, ctx?: string) { mode = m; if (ctx) context.value = ctx; start(p, m, ctx); },
  };
}
