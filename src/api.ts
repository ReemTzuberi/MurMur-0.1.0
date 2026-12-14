// Thin wrapper over Tauri. Outside Tauri (plain browser, used for design previews)
// every call is served by a small in-memory mock so the UI can be developed and screenshotted.

export interface DictEntry { from: string; to: string }
export interface FaceEntry { name: string; embedding: number[] }
export interface Settings {
  hotkey: string; model: string; cleanup: "off" | "rules" | "ollama"; ollama_model: string;
  spoken_layout: boolean; voice_commands: boolean; keep_history: boolean; restore_clipboard: boolean;
  onboarded: boolean; dictionary: DictEntry[];
  assistant_enabled: boolean; assistant_name: string; address: string; wake_enabled: boolean; wake_phrase: string;
  assistant_hotkey: string; chat_model: string; vision_model: string; voice: string; voice_rate: number; follow_up: boolean;
  theme: string; profile_name: string; profile_avatar: string; profile_color: string; profile_about: string; profile_created: number; faces: FaceEntry[];
}
export interface Entry { id: number; text: string; raw: string; words: number; audio_ms: number; took_ms: number; kind: "dictation" | "command" | "assistant" }
export interface ModelInfo { name: string; label: string; size_mb: number; blurb: string; downloaded: boolean }
export interface Progress { name: string; received: number; total: number }
export interface OllamaStatus { running: boolean; models: string[] }
export interface PullProgress { name: string; status: string; completed: number; total: number }
export interface WakeInfo { running: boolean; model_ready: boolean }

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (inTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>(cmd, args);
  }
  return mock(cmd, args) as Promise<T>;
}

type Handler<T> = (payload: T) => void;
const mockBus = new EventTarget();

export async function on<T>(event: string, cb: Handler<T>): Promise<() => void> {
  if (inTauri) {
    const { listen } = await import("@tauri-apps/api/event");
    return listen<T>(event, (e) => cb(e.payload));
  }
  const fn = (e: Event) => cb((e as CustomEvent).detail as T);
  mockBus.addEventListener(event, fn);
  return () => mockBus.removeEventListener(event, fn);
}
/** Sends an event to one window (the HUD tells the main window when each word is spoken). */
export async function emitTo(target: string, event: string, payload?: unknown) {
  if (inTauri) {
    const ev = await import("@tauri-apps/api/event");
    return ev.emitTo(target, event, payload);
  }
  mockEmit(event, payload);
}
export function mockEmit(event: string, detail?: unknown) {
  mockBus.dispatchEvent(new CustomEvent(event, { detail }));
}

export async function windowAction(action: "minimize" | "hide") {
  if (!inTauri) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const w = getCurrentWindow();
  if (action === "minimize") await w.minimize();
  else await w.hide();
}

// ───────────────────────── mock backend ─────────────────────────

const H = 3600_000;
const now = Date.now();
const seed = (id: number, text: string, words: number, audio_ms: number, kind: Entry["kind"] = "dictation"): Entry =>
  ({ id, text, raw: text, words, audio_ms, took_ms: 900, kind });

let mockSettings: Settings = {
  hotkey: "shift+F4", model: "base.en", cleanup: "rules", ollama_model: "llama3.2:3b",
  spoken_layout: true, voice_commands: true, keep_history: true, restore_clipboard: true,
  onboarded: !new URLSearchParams(location.search).has("onboarding"),
  dictionary: [{ from: "tauri", to: "Tauri" }, { from: "murmur app", to: "Murmur" }],
  assistant_enabled: true, assistant_name: "Jarvis", address: "sir", wake_enabled: true, wake_phrase: "hey jarvis",
  assistant_hotkey: "shift+F5", chat_model: "llama3.2:3b", vision_model: "qwen2.5vl:3b", voice: "", voice_rate: 1, follow_up: true,
  theme: new URLSearchParams(location.search).get("theme") ?? "light",
  profile_name: new URLSearchParams(location.search).has("noprofile") ? "" : "Demo User", profile_avatar: "", profile_color: "#7c5cff",
  profile_about: "I build apps and websites, run four times a week, and like short, direct answers.", profile_created: Date.now() - 86400000 * 3,
  faces: [],
};
let mockHistory: Entry[] = [
  { id: now - 0.05 * H, text: "Roughly an hour and a quarter at this time of day, sir, assuming the coastal road behaves itself.", raw: "How long is the drive to Haifa right now?", words: 18, audio_ms: 0, took_ms: 0, kind: "assistant" },
  { id: now - 0.1 * H, text: "Very good, sir. I'll remind you to call the bank in 20 minutes.", raw: "Remind me in 20 minutes to call the bank", words: 13, audio_ms: 0, took_ms: 0, kind: "assistant" },
  seed(now - 0.2 * H, "Hi Maya, thanks for the great session. Could we move Friday's walkthrough to 3 p.m.? I'll send the updated deck beforehand.", 22, 7400),
  seed(now - 0.9 * H, "Opening Spotify", 0, 2100, "command"),
  seed(now - 2.4 * H, "The new onboarding flow is live for everyone on the beta channel. Please flag anything that feels slow or confusing.", 21, 6900),
  seed(now - 5 * H, "Remind me to review the invoice questions before lunch and book the flights for the offsite.", 16, 5200),
  seed(now - 27 * H, "Quick update: the export bug is reproducible on Safari only. I'll write it up with steps and screenshots.", 18, 6100),
  seed(now - 29 * H, "Searching for lofi beats", 0, 1800, "command"),
  seed(now - 52 * H, "Let's keep the launch checklist short. Three owners, one date, and a single place where everything lives.", 18, 5900),
];
let mockModels: ModelInfo[] = [
  { name: "tiny.en", label: "Tiny", size_mb: 75, blurb: "Fastest. Fine for short, clear speech.", downloaded: true },
  { name: "base.en", label: "Base", size_mb: 142, blurb: "Balanced. The best place to start.", downloaded: !new URLSearchParams(location.search).has("onboarding") },
  { name: "small.en", label: "Small", size_mb: 466, blurb: "Most accurate English. Wants a stronger PC.", downloaded: false },
  { name: "small", label: "Multilingual", size_mb: 466, blurb: "Detects and transcribes 99 languages.", downloaded: false },
];
let micTimer: number | undefined;
const mockOllama: string[] = new URLSearchParams(location.search).has("fresh") ? [] : ["llama3.2:3b"];


// ── Command center / minds / workshop / vision mocks ──
const D = 86400000;
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
let mockBrain: any = {
  projects: [
    { id: "p1", name: "Murmur", kind: "software", status: "active", summary: "Voice assistant and dictation app for Windows (Tauri + Rust).", tags: [], created: now - 20 * D, updated: now - 3600_000, log: [{ t: now - 3600_000, text: "Added the Command center and Workshop" }] },
    { id: "p2", name: "Robot arm", kind: "hardware", status: "idea", summary: "6-axis desk arm, ESP32 + MG996R servos, 3D printed in PETG.", tags: [], created: now - 9 * D, updated: now - 2 * D, log: [] },
  ],
  notes: [
    { id: "n1", kind: "decision", text: "Decided to use PETG for the robot arm links", project: "Robot arm", t: now - 2 * D },
    { id: "n2", kind: "idea", text: "Idea: a plant pot that waters itself and texts me", project: "", t: now - 5 * D },
    { id: "n3", kind: "fact", text: "My 3D printer is a Bambu Lab P1S", project: "", t: now - 7 * D },
  ],
  missions: [
    { id: "m1", title: "Ship Murmur 1.0", goal: "Public release with installer and website", objectives: [{ text: "Finish Command center", done: true }, { text: "Test on a clean Windows PC", done: false }, { text: "Record a demo video", done: false }, { text: "Publish on GitHub", done: false }], status: "active", project: "Murmur", created: now - 4 * D, due: now + 20 * 3600_000 },
  ],
  protocols: [
    { id: "pr1", name: "Stark Protocol", phrases: ["suit up", "lab mode"], steps: [{ kind: "command", value: "open the command center" }, { kind: "open", value: "code" }, { kind: "wait", value: "2" }, { kind: "command", value: "snap code left" }, { kind: "open", value: "https://github.com" }, { kind: "command", value: "system status" }], last_run: now - D },
    { id: "pr2", name: "Focus Protocol", phrases: ["focus mode"], steps: [{ kind: "keys", value: "win+d" }, { kind: "open", value: "code" }], last_run: 0 },
    { id: "pr3", name: "Night Protocol", phrases: ["good night"], steps: [{ kind: "command", value: "pause" }], last_run: 0 },
  ],
  schedule: [{ id: "j1", name: "Run focus protocol", command: "run focus protocol", at: "07:30", days: [1, 2, 3, 4, 5], once: false, enabled: true, last_run: now - D }],
  inventory: [
    { id: "i1", name: "MG996R servo", kind: "component", qty: 6, unit: "", location: "Drawer A", project: "Robot arm", notes: "" },
    { id: "i2", name: "ESP32 DevKit", kind: "component", qty: 0, unit: "", location: "Drawer B", project: "", notes: "" },
    { id: "i3", name: "Soldering iron", kind: "tool", qty: 1, unit: "", location: "Bench", project: "", notes: "" },
  ],
  home: { ha_url: "", ha_token: "", devices: [{ id: "d1", name: "Bedroom AC", kind: "webhook", entity: "", on_url: "http://192.168.1.50/on", off_url: "http://192.168.1.50/off", method: "post", room: "" }] },
  privacy: { track_activity: true, predictions: true, emergency_alerts: true, camera_vision: true, screen_vision: true, voice_lock: false },
  activity: { [today]: { Code: 7400, chrome: 5100, Spotify: 2100, Murmur: 900 } },
  kinds: {}, voiceprint: [], voice_threshold: 0,
};
const mockWins = [
  { id: 1, title: "murmur - Visual Studio Code", pid: 1, app: "Code", x: 0, y: 0, w: 1720, h: 1392, monitor: 0, focused: true, minimized: false, maximized: false },
  { id: 2, title: "GitHub - Google Chrome", pid: 2, app: "chrome", x: 1720, y: 0, w: 1720, h: 1392, monitor: 0, focused: false, minimized: false, maximized: false },
  { id: 3, title: "Spotify Premium", pid: 3, app: "Spotify", x: 3600, y: 200, w: 1200, h: 800, monitor: 1, focused: false, minimized: false, maximized: false },
];
const mockScreens = [
  { index: 0, x: 0, y: 0, w: 3440, h: 1440, wx: 0, wy: 0, ww: 3440, wh: 1392, primary: true },
  { index: 1, x: 3440, y: 180, w: 1920, h: 1080, wx: 3440, wy: 180, ww: 1920, wh: 1040, primary: false },
];
let mockId = 100;
function mockMind(id: string, text: string, sources: unknown[] = []) {
  if (sources.length) setTimeout(() => mockEmit("mind", { id, delta: "", done: false, error: "", sources, status: "Writing the report…" }), 40);
  const parts = text.match(/[\s\S]{1,60}/g) ?? [];
  parts.forEach((p, i) => setTimeout(() => mockEmit("mind", { id, delta: p, done: false, error: "", sources: [], status: "" }), 80 + i * 12));
  setTimeout(() => mockEmit("mind", { id, delta: "", done: true, error: "", sources: [], status: "" }), 120 + parts.length * 12);
}
const MOCK_REPORT = "## Summary\nSolid-state batteries replace the liquid electrolyte with a solid one [1], promising **higher energy density** and better safety.\n\n## Key findings\n- Energy density could reach 400–500 Wh/kg\n- Manufacturing cost is still the main barrier [2]\n\n| Option | Energy | Cost | Score |\n|---|---|---|---|\n| Li-ion | 250 | Low | 7 |\n| Solid-state | 450 | High | 8 |\n\n## Open questions\n1. Dendrite growth at high charge rates\n2. Scaling ceramic separators\n";
function mockCommand(cmd: string, args: any): unknown {
  switch (cmd) {
    case "brain_get": return structuredClone(mockBrain);
    case "brain_put": {
      const key: Record<string, string> = { project: "projects", note: "notes", mission: "missions", protocol: "protocols", job: "schedule", item: "inventory" };
      if (args.kind === "privacy") { mockBrain.privacy = args.item; return args.item; }
      if (args.kind === "dev") { mockBrain.dev_auto_build = args.item.dev_auto_build; mockBrain.dev_folder = args.item.dev_folder; return args.item; }
      if (args.kind === "home") { mockBrain.home = { ...mockBrain.home, ha_url: args.item.ha_url, ha_token: args.item.ha_token }; return mockBrain.home; }
      const list = args.kind === "device" ? mockBrain.home.devices : mockBrain[key[args.kind]];
      const it = { ...args.item, id: args.item.id || `x${mockId++}` };
      if (args.kind === "project") { it.created ||= Date.now(); it.updated = Date.now(); it.log ||= []; it.tags ||= []; it.summary ||= ""; it.kind ||= "other"; }
      if (args.kind === "note") it.t ||= Date.now();
      if (args.kind === "mission") { it.created ||= Date.now(); it.objectives ||= []; it.due ||= 0; it.project ||= ""; }
      const i = list.findIndex((x: any) => x.id === it.id);
      if (i >= 0) list[i] = it; else list.push(it);
      setTimeout(() => mockEmit("brain-changed"), 10);
      return it;
    }
    case "brain_delete": {
      for (const k of ["projects", "notes", "missions", "protocols", "schedule", "inventory"]) mockBrain[k] = mockBrain[k].filter((x: any) => x.id !== args.id);
      mockBrain.home.devices = mockBrain.home.devices.filter((x: any) => x.id !== args.id);
      return true;
    }
    case "brain_recall": return ["Decision: Decided to use PETG for the robot arm links"];
    case "mind_start": {
      const src = args.mode === "research" ? [{ title: "Wikipedia: Solid-state battery", url: "https://en.wikipedia.org/wiki/Solid-state_battery", text: "" }, { title: "Toyota delays solid-state cells (Reuters)", url: "https://example.com/news", text: "" }] : [];
      mockMind(args.id, args.mode === "research" ? MOCK_REPORT : `## ${String(args.mode).toUpperCase()}\nHere's the breakdown for **${args.prompt}**.\n\n1. First, define the goal.\n2. Then test the riskiest part.\n\n- Recommendation: start small.\n`, src);
      return null;
    }
    case "mind_stop": return null;
    case "mind_json":
      if (args.kind === "steps") return { title: "Plant pot prototype", goal: String(args.prompt).slice(0, 60), objectives: ["List the parts", "Wire the soil sensor", "Print the pot", "Write the firmware", "Test for a week"] };
      if (args.kind === "diagram") return { title: "Plant watering system", kind: "block", nodes: [{ id: "bat", label: "Li-ion 18650", type: "power" }, { id: "esp", label: "ESP32", type: "controller", detail: "Wi-Fi" }, { id: "soil", label: "Soil sensor", type: "sensor" }, { id: "pump", label: "Water pump", type: "actuator" }, { id: "app", label: "Phone app", type: "user" }], edges: [{ from: "bat", to: "esp", label: "3.3 V" }, { from: "soil", to: "esp", label: "ADC" }, { from: "esp", to: "pump", label: "MOSFET" }, { from: "esp", to: "app", label: "MQTT" }], notes: "Add a flyback diode across the pump." };
      return { name: "Phone stand", parts: [{ name: "base", shape: "box", size: [90, 8, 70], pos: [0, 4, 0], rot: [0, 0, 0], color: "#4fc3f7" }, { name: "back", shape: "box", size: [90, 110, 6], pos: [0, 58, -20], rot: [-15, 0, 0], color: "#4fc3f7" }, { name: "lip", shape: "box", size: [90, 14, 6], pos: [0, 15, 22], rot: [0, 0, 0], color: "#81d4fa" }, { name: "cable hole", shape: "cylinder", size: [14, 10, 14], pos: [0, 4, 10], rot: [0, 0, 0], color: "#ffb040" }], notes: "PLA works; 3 walls." };
    case "agents_list": return [{ id: "a1", name: "Research: solid-state batteries", kind: "mind", detail: "Writing", progress: 0.4, status: "running", started: Date.now() - 20000, ended: 0 }, { id: "a2", name: "Health check", kind: "diagnostics", detail: "1 problem(s)", progress: 1, status: "done", started: Date.now() - 90000, ended: Date.now() - 80000 }];
    case "predictions_now": return [{ text: "Open spotify", why: "You usually do this around 14:00", command: "open spotify" }, { text: "Snap your editor and browser side by side", why: "You're coding", command: "tile code and chrome" }];
    case "context_get": return { app: "Code", title: "command.ts - murmur - Visual Studio Code", kind: "coding", idle_s: 3 };
    case "pc_windows": return structuredClone(mockWins);
    case "pc_screens": return structuredClone(mockScreens);
    case "pc_place": case "pc_tile": case "pc_input": return null;
    case "pc_shell_risk": return /remove-item|rm |del |format/i.test(args.cmd) ? "danger" : /stop-process|kill/i.test(args.cmd) ? "caution" : "safe";
    case "pc_shell": return { code: 0, stdout: "Handles  NPM(K)    PM(K)      WS(K)     CPU(s)     Id ProcessName\n-------  ------    -----      -----     ------     -- -----------\n   1520      95   412000     389000     812.33  10432 chrome", stderr: "", ms: 640, timed_out: false };
    case "pc_processes": return [{ pid: 1, name: "chrome", cpu: 12.4, mem_mb: 3120 }, { pid: 2, name: "Code", cpu: 4.1, mem_mb: 1480 }, { pid: 3, name: "ollama", cpu: 2.2, mem_mb: 2900 }, { pid: 4, name: "Spotify", cpu: 0.8, mem_mb: 410 }];
    case "pc_kill": return 3;
    case "pc_health": return [
      { level: "bad", area: "Graphics", title: "No graphics driver installed", detail: "Windows is drawing everything with the processor.", fix: { label: "Get the AMD driver", action: "open:https://www.amd.com/en/support/download/drivers.html", confirm: false } },
      { level: "warn", area: "Disk", title: "Temporary files take 3.4 GB", detail: "Old files in your Temp folder are safe to remove.", fix: { label: "Clean temp files", action: "clean_temp", confirm: true } },
      { level: "ok", area: "CPU", title: "Processor at 18%", detail: "", fix: null },
      { level: "ok", area: "Network", title: "Internet is working", detail: "", fix: null },
    ];
    case "pc_fix": return "Removed 812 old files, 3.1 GB freed.";
    case "pc_twin": return { host: "DESKTOP-DEMO", os: "Windows 11 Pro 26300", cpu: "AMD Ryzen 7 6800H with Radeon Graphics", cores: [12, 40, 8, 22, 5, 61, 9, 14, 30, 7, 11, 18, 4, 9, 26, 3], mem_used_gb: 18.2, mem_total_gb: 31.3, swap_used_gb: 0.4, gpus: ["Microsoft Basic Render Driver"], disks: [{ name: "Samsung SSD", mount: "C:\\", total_gb: 1000, free_gb: 412, kind: "SSD" }], nets: [{ name: "Wi-Fi", rx_mb: 8400, tx_mb: 920 }], screens: structuredClone(mockScreens), temps: [["CPU", 58]], top: [], windows: 3, uptime_s: 3 * 86400 + 7200 };
    case "fs_roots": return [{ name: "Desktop", path: "C:\\Users\\you\\Desktop", dir: true, size: 0, modified: now, ext: "" }, { name: "Documents", path: "C:\\Users\\you\\Documents", dir: true, size: 0, modified: now, ext: "" }, { name: "dev", path: "C:\\Users\\you\\dev", dir: true, size: 0, modified: now, ext: "" }, { name: "C:\\", path: "C:\\", dir: true, size: 0, modified: now, ext: "" }];
    case "fs_list": case "fs_search": return [{ name: "murmur", path: `${args.path ?? args.root}\\murmur`, dir: true, size: 0, modified: now - D, ext: "" }, { name: "robot-arm.stl", path: `${args.path ?? args.root}\\robot-arm.stl`, dir: false, size: 2_400_000, modified: now - 3600_000, ext: "stl" }, { name: "notes.md", path: `${args.path ?? args.root}\\notes.md`, dir: false, size: 4200, modified: now - 7200_000, ext: "md" }];
    case "protocol_run": setTimeout(() => mockEmit("notify", { title: "Stark Protocol", body: "Engaged", level: "good", t: Date.now() }), 50); return null;
    case "command_run": return "Done.";
    case "home_states": return [{ id: "d1", name: "Bedroom AC", domain: "switch", state: "unknown", level: null, source: "webhook" }, { id: "light.desk", name: "Desk lamp", domain: "light", state: "on", level: 70, source: "ha" }];
    case "home_set": return "Done.";
    case "voice_sample": return { ok: true, embedding: [0.1, 0.2, 0.3], score: mockBrain.voiceprint.length ? 0.91 : 0, matched: mockBrain.voiceprint.length > 0, message: "" };
    case "voice_save": mockBrain.voiceprint = [1]; return 0.82;
    case "voice_clear": mockBrain.voiceprint = []; return null;
    case "vision_ask": mockMind(args.id, "I can see a **desk** with a laptop, an ESP32 board and a soldering iron.\n\n- Laptop (left)\n- ESP32 DevKit (centre)\n"); return null;
    case "launch_target": return "Opened";
    case "dev_build_status": return { folder: "C:\\Users\\you\\dev\\murmur", found: true, auto: !!mockBrain.dev_auto_build, result: "", log_tail: ["    Finished `release` profile [optimized] target(s) in 4m 12s", "       Built application at: C:\\Users\\you\\dev\\murmur\\src-tauri\\target\\release\\murmur.exe", "        Finished 1 bundle at:", "        C:\\Users\\you\\dev\\murmur\\src-tauri\\target\\release\\bundle\\nsis\\Murmur_0.1.0_x64-setup.exe"], log_modified: Date.now() - 3600_000, setup_modified: Date.now() - 3600_000 };
    case "dev_build_start": return null;
    case "hardware_scan": {
      const id = args.id;
      const identity = { name: "Meta Quest 2 Touch controller (right)", brand: "Meta", model: "Quest 2", category: "controller", confidence: 0.86, markings: ["Oculus", "FCC ID 2AGOZ-KW49CM"], visible: ["thumbstick", "A and B buttons", "trigger", "grip button", "tracking ring"], notes: "Ring shape and A/B buttons match a right Quest 2 controller." };
      const base = { identity, guides: [], components: [], teardown: { difficulty: "", tools: [], warnings: [], steps: [] }, ideas: [], grounded: false };
      const guides = [{ title: "Oculus Quest 2 Controller Disassembly", url: "https://www.ifixit.com/Guide/Oculus+Quest+2+Controller+Disassembly/147947", kind: "disassembly", difficulty: "Moderate", tools: ["T5 Torx Screwdriver", "T4 Torx Screwdriver", "Spudger"], parts: [] }];
      const full = { ...base, grounded: true, guides,
        components: [
          { name: "2-axis analog thumbstick", part_number: "", group: "input", function: "Reads stick position with two potentiometers and a click switch.", confirmed: true, reuse: "easy", how_to_reuse: "Wire X/Y to two ESP32 ADC pins and the click to a GPIO.", hazard: "" },
          { name: "Haptic motor", part_number: "", group: "output", function: "Vibrates for feedback.", confirmed: true, reuse: "easy", how_to_reuse: "Drive with a DRV2605 board.", hazard: "" },
          { name: "Trigger and grip buttons", part_number: "", group: "input", function: "Analog trigger and grip switch.", confirmed: true, reuse: "possible", how_to_reuse: "Solder leads to the switch pads.", hazard: "" },
          { name: "Infrared tracking LEDs", part_number: "", group: "sensors", function: "Let the headset cameras track the controller.", confirmed: false, reuse: "no", how_to_reuse: "", hazard: "" },
          { name: "Bluetooth microcontroller", part_number: "", group: "connectivity", function: "Talks to the headset.", confirmed: false, reuse: "no", how_to_reuse: "", hazard: "" },
          { name: "AA battery holder", part_number: "", group: "power", function: "Takes one AA cell.", confirmed: true, reuse: "easy", how_to_reuse: "Use as a 1.5 V holder.", hazard: "" },
        ],
        teardown: { difficulty: "Moderate", tools: ["T5 Torx Screwdriver", "T4 Torx Screwdriver", "Spudger"], warnings: ["Thin ribbon cables join the halves."], steps: ["Remove the AA battery.", "Peel the three stickers and undo the T5 screws.", "Pry off the faceplate.", "Undo the inner T5 and T4 screws and open the shell."] },
        ideas: ["ESP32 Bluetooth joystick for a robot", "Haptic notifier for Murmur alerts", "Camera pan-tilt remote"] };
      setTimeout(() => mockEmit("hwscan", { id, stage: "lookup", message: "Looking up teardowns…", scan: base }), 60);
      setTimeout(() => mockEmit("hwscan", { id, stage: "internals", message: "Reading the teardown…", scan: { ...base, guides, grounded: true } }), 140);
      setTimeout(() => mockEmit("hwscan", { id, stage: "done", message: "6 parts, 4 confirmed by a teardown.", scan: full }), 260);
      return null;
    }
  }
  return undefined;
}

async function mock(cmd: string, args: any): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 30));
  const x = mockCommand(cmd, args);
  if (x !== undefined) return x;
  switch (cmd) {
    case "get_settings": return structuredClone(mockSettings);
    case "save_settings": mockSettings = structuredClone(args.settings); return structuredClone(mockSettings);
    case "set_hotkey_paused": return null;
    case "get_history": return structuredClone(mockHistory);
    case "delete_entry": mockHistory = mockHistory.filter((e) => e.id !== args.id); return null;
    case "clear_history": mockHistory = []; return null;
    case "model_list": return structuredClone(mockModels);
    case "download_model": {
      const m = mockModels.find((x) => x.name === args.name)!;
      const total = m.size_mb * 1e6;
      for (let i = 1; i <= 24; i++) {
        await new Promise((r) => setTimeout(r, 90));
        mockEmit("model-progress", { name: m.name, received: (total * i) / 24, total } satisfies Progress);
      }
      m.downloaded = true;
      return null;
    }
    case "warm_up": return null;
    case "mic_test_start":
      micTimer = window.setInterval(() => mockEmit("mic-level", Math.max(0, Math.sin(Date.now() / 140) * 0.5 + 0.35 + Math.random() * 0.2)), 40);
      return null;
    case "mic_test_stop": clearInterval(micTimer); return null;
    case "ollama_models": return ["llama3.2:3b", "qwen2.5:7b"];
    case "ollama_status": return { running: true, models: mockOllama } satisfies OllamaStatus;
    case "wake_info": return { running: mockModels.some((m) => m.name === "tiny.en" && m.downloaded), model_ready: mockModels.some((m) => m.name === "tiny.en" && m.downloaded) } satisfies WakeInfo;
    case "ollama_pull": {
      for (let i = 1; i <= 20; i++) { await new Promise((r) => setTimeout(r, 80)); mockEmit("ollama-pull", { name: args.name, status: "pulling", completed: i * 1e8, total: 2e9 } satisfies PullProgress); }
      mockOllama.push(args.name); return null;
    }
    case "assistant_ask": {
      const ep = Date.now();
      const reply = "Certainly, sir. That would be about forty minutes on foot, or twelve by bicycle.";
      mockEmit("hud", { state: "thinking", heard: args.text, reply: null, epoch: ep });
      setTimeout(() => { mockEmit("hud", { state: "speaking", heard: args.text, reply, epoch: ep }); mockEmit("talking", true); }, 600);
      setTimeout(() => { mockEmit("talking", false); mockEmit("hud", { state: "idle", heard: null, reply: null, epoch: ep }); }, 4600);
      setTimeout(() => {
        mockHistory.unshift({ id: Date.now(), text: "Certainly, sir. That would be about forty minutes on foot, or twelve by bicycle.", raw: args.text, words: 14, audio_ms: 0, took_ms: 0, kind: "assistant" });
        mockEmit("history-updated");
      }, 700);
      return null;
    }
    case "assistant_reset": return null;
    case "wallpaper_set": case "wallpaper_next": {
      await new Promise((r) => setTimeout(r, 1200));
      const q = (args?.query as string) || "landscape nature";
      const c = { query: q, path: "C:/wall.jpg", photo: { title: "Sunset, Kuta, Bali, Indonesia", full: "", page: "https://commons.wikimedia.org/", thumb: "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6a35b"/><stop offset=".55" stop-color="#e2546b"/><stop offset=".56" stop-color="#1d3d6b"/><stop offset="1" stop-color="#0c1e38"/></linearGradient></defs><rect width="16" height="9" fill="url(#g)"/><circle cx="8" cy="4.9" r="1.2" fill="#ffd9a0"/></svg>') } };
      mockEmit("wallpaper", c); return c;
    }
    case "wallpaper_undo": mockEmit("wallpaper", null); return null;
    case "youtube_search": {
      await new Promise((r) => setTimeout(r, 500));
      return [
        { id: "jfKfPfyJRdk", title: "lofi hip hop radio 📚 beats to relax/study to", channel: "Lofi Girl", length: "LIVE" },
        { id: "rUxyKA_-grg", title: "Chill Lofi Mix [chill lo-fi hip hop beats]", channel: "Settle", length: "1:02:03" },
        { id: "lTRiuFIWV54", title: "1 A.M Study Session 📚 [lofi hip hop]", channel: "Lofi Girl", length: "1:00:41" },
      ];
    }
    case "world_feed": return {
      quakes: [
        { lat: 38.3, lon: 142.4, mag: 6.1, depth_km: 30, place: "off the coast of Miyagi, Japan", time: Date.now() - 3600e3, url: "https://earthquake.usgs.gov" },
        { lat: 19.2, lon: -155.3, mag: 2.6, depth_km: 31, place: "10 km E of Pahala, Hawaii", time: Date.now() - 600e3, url: "" },
        { lat: -33.5, lon: -71.8, mag: 4.8, depth_km: 40, place: "Valparaiso, Chile", time: Date.now() - 7200e3, url: "" },
        { lat: 36.2, lon: 28.1, mag: 3.9, depth_km: 10, place: "Dodecanese Islands, Greece", time: Date.now() - 9000e3, url: "" },
      ],
      events: [
        { id: "v1", kind: "volcanoes", title: "Etna Volcano, Italy", lat: 37.75, lon: 14.99, date: "2026-12-11T00:00:00Z", url: "" },
        { id: "v2", kind: "volcanoes", title: "Kilauea Volcano, Hawaii", lat: 19.4, lon: -155.29, date: "2026-12-10T00:00:00Z", url: "" },
        { id: "f1", kind: "wildfires", title: "Wildfire near Perth, Australia", lat: -31.9, lon: 116.1, date: "2026-12-12T00:00:00Z", url: "" },
        { id: "f2", kind: "wildfires", title: "Bush fire, New South Wales", lat: -33.2, lon: 150.1, date: "2026-12-12T00:00:00Z", url: "" },
        { id: "s1", kind: "severeStorms", title: "Tropical Cyclone Uma", lat: -15.2, lon: 88.4, date: "2026-12-12T00:00:00Z", url: "" },
        { id: "i1", kind: "seaLakeIce", title: "Iceberg A85", lat: -76.9, lon: -49.4, date: "2026-12-01T00:00:00Z", url: "" },
      ],
      incidents: [
        { title: "Train derails in central Japan, 3 hurt", source: "NHK", link: "https://example.com/1", published: new Date(Date.now() - 3 * 3600e3).toUTCString() },
        { title: "Gas explosion damages apartment block in Germany", source: "DW", link: "https://example.com/2", published: new Date(Date.now() - 5 * 3600e3).toUTCString() },
        { title: "Bus crash on mountain road in Peru", source: "Reuters", link: "https://example.com/3", published: new Date(Date.now() - 8 * 3600e3).toUTCString() },
        { title: "Factory roof collapse under snow", source: "Local", link: "https://example.com/4", published: new Date().toUTCString() },
      ],
      errors: [],
    };
    case "world_planes": {
      let x = 7; const r = () => ((x = (x * 16807) % 2147483647) / 2147483647);
      return Array.from({ length: args?.global ? 900 : 120 }, (_, i) => ({ id: `a${i}`, call: `FL${100 + i}`, lat: (args?.global ? r() * 140 - 60 : Number(args?.lat) + (r() - 0.5) * 8), lon: (args?.global ? r() * 360 - 180 : Number(args?.lon) + (r() - 0.5) * 8), alt_ft: 30000 + r() * 9000, speed_kt: 420 + r() * 80, heading: r() * 360, model: "A320", origin: "" }));
    }
    case "world_news": return [
      { title: `${args?.query}: parliament passes new budget after long debate`, source: "Reuters", link: "https://example.com/n1", published: new Date(Date.now() - 2 * 3600e3).toUTCString() },
      { title: `Storm warning issued for coastal ${args?.query}`, source: "BBC", link: "https://example.com/n2", published: new Date(Date.now() - 5 * 3600e3).toUTCString() },
      { title: `${args?.query} national team wins friendly`, source: "ESPN", link: "https://example.com/n3", published: new Date(Date.now() - 9 * 3600e3).toUTCString() },
    ];
    case "world_image": return "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4" fill="#3f6b3a"/><rect x="1" y="1" width="2" height="1" fill="#8a7a55"/><circle cx="3" cy="3" r=".6" fill="#2b4f7a"/></svg>');
    case "vr_start": return { running: true, url: "https://192.168.1.23:7443/vr.html#K7P2QX", ip: "192.168.1.23", code: "K7P2QX" };
    case "vr_stop": case "vr_status": return { running: false, url: "", ip: "", code: "" };
    case "pc_control": return "ok";
    case "launch_target": return `Opening ${args?.target}`;
    case "open_holo": case "assistant_announce": return null;
    case "log_js": console.info("[murmur]", args?.msg); return null;
    case "sys_stats": {
      const t = Date.now() / 1000;
      return { cpu: 22 + Math.sin(t / 3) * 12 + Math.random() * 6, cores: 16, mem_used_gb: 11.4 + Math.sin(t / 9), mem_total_gb: 32, disk_used_gb: 612, disk_total_gb: 953, net_down_kbps: 1800 + Math.random() * 2600, net_up_kbps: 240 + Math.random() * 300, uptime_s: 3 * 86400 + 7 * 3600, host: "NUCBOX-M8", os: "Windows 11" };
    }
    case "net_scan": {
      await new Promise((r) => setTimeout(r, 2200));
      const d = (n: number, kind: string, name = "", ports: number[] = [], ms: number | null = 4, extra: Record<string, boolean> = {}) => ({ ip: `192.168.1.${n}`, mac: "a4:2b:b0:11:22:" + n.toString(16).padStart(2, "0"), name, kind, ports, latency_ms: ms, is_gateway: false, is_me: false, private_mac: false, ...extra });
      return { local_ip: "192.168.1.23", gateway: "192.168.1.1", gateway_ms: 3, internet_ms: 18, took_ms: 4100, devices: [
        d(1, "Router", "", [80, 443], 3, { is_gateway: true }), d(12, "iPhone", "Alex-iPhone", [62078], 9), d(17, "Smart TV", "LG-webOS-TV", [8008], 6),
        d(23, "This PC", "NUCBOX-M8", [445], 1, { is_me: true }), d(31, "Phone or tablet", "", [], 22, { private_mac: true }), d(40, "Raspberry Pi", "pihole", [22, 80], 5),
        d(44, "Smart home", "hue-bridge", [80, 443], 7), d(52, "Computer", "LAPTOP-2K9", [445], 8), d(60, "Camera", "", [554], 12) ] };
    }
    default: return null;
  }
}
