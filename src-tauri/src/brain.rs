//! Jarvis's long-term side: projects, memories, missions, protocols, the approved schedule,
//! the workshop inventory, smart-home devices, what it has learned about your habits, and the
//! "thinking modes" (genius, research, debate, decide, architect…) that stream from Ollama.
//! Everything lives in one JSON file next to the settings. Nothing leaves the PC except the
//! research lookups (Wikipedia and Google News) when you ask for research.

use crate::{log, now_ms};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const OLLAMA: &str = "http://127.0.0.1:11434";

// ───────────────────────── data ─────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct LogLine {
    pub t: u64,
    pub text: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Project {
    pub id: String,
    pub name: String,
    /// "software" | "hardware" | "invention" | "research" | "other"
    pub kind: String,
    /// "idea" | "active" | "paused" | "done"
    pub status: String,
    pub summary: String,
    pub tags: Vec<String>,
    pub created: u64,
    pub updated: u64,
    pub log: Vec<LogLine>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Note {
    pub id: String,
    /// "fact" | "idea" | "decision" | "invention" | "note"
    pub kind: String,
    pub text: String,
    pub project: String,
    pub t: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Objective {
    pub text: String,
    pub done: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Mission {
    pub id: String,
    pub title: String,
    pub goal: String,
    pub objectives: Vec<Objective>,
    /// "active" | "paused" | "done"
    pub status: String,
    pub project: String,
    pub created: u64,
    pub due: u64,
}

impl Mission {
    pub fn progress(&self) -> f32 {
        if self.objectives.is_empty() {
            return if self.status == "done" { 1.0 } else { 0.0 };
        }
        self.objectives.iter().filter(|o| o.done).count() as f32 / self.objectives.len() as f32
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Step {
    /// "command" (anything you could say to Jarvis) | "open" (app, site or file) | "wait" (seconds)
    /// | "keys" (a shortcut like win+d) | "shell" (a PowerShell line; asks first)
    pub kind: String,
    pub value: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Protocol {
    pub id: String,
    pub name: String,
    /// Extra ways to say it ("work mode", "suit up").
    pub phrases: Vec<String>,
    pub steps: Vec<Step>,
    pub last_run: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Job {
    pub id: String,
    pub name: String,
    /// What to do, as you'd say it to Jarvis ("run focus protocol", "system status").
    pub command: String,
    /// "HH:MM" local time.
    pub at: String,
    /// 0 = Sunday … 6 = Saturday. Empty = every day.
    pub days: Vec<u8>,
    /// Run once and switch off.
    pub once: bool,
    pub enabled: bool,
    pub last_run: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct InvItem {
    pub id: String,
    pub name: String,
    /// "component" | "tool" | "material" | "part"
    pub kind: String,
    pub qty: f64,
    pub unit: String,
    pub location: String,
    pub project: String,
    pub notes: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Device {
    pub id: String,
    pub name: String,
    /// "webhook" (your own URLs) | "ha" (a Home Assistant entity)
    pub kind: String,
    pub entity: String,
    pub on_url: String,
    pub off_url: String,
    pub method: String,
    pub room: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Home {
    pub ha_url: String,
    pub ha_token: String,
    pub devices: Vec<Device>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Privacy {
    /// Watch which app is in front, to adapt the look and make suggestions. Stays on this PC.
    pub track_activity: bool,
    /// Suggest things before you ask.
    pub predictions: bool,
    /// Warn out loud when the PC is in trouble.
    pub emergency_alerts: bool,
    /// Allow the camera in the Vision tab.
    pub camera_vision: bool,
    /// Ask the vision model about your screen.
    pub screen_vision: bool,
    /// Risky voice commands (terminal, protocols with shell steps, ending programs, typing)
    /// only work when your voice matches.
    pub voice_lock: bool,
}

impl Default for Privacy {
    fn default() -> Self {
        Self { track_activity: true, predictions: true, emergency_alerts: true, camera_vision: true, screen_vision: true, voice_lock: false }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Usage {
    pub text: String,
    pub count: u32,
    pub hours: Vec<u32>,
    pub last: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Brain {
    pub projects: Vec<Project>,
    pub notes: Vec<Note>,
    pub missions: Vec<Mission>,
    pub protocols: Vec<Protocol>,
    pub schedule: Vec<Job>,
    pub inventory: Vec<InvItem>,
    pub home: Home,
    pub privacy: Privacy,
    pub usage: Vec<Usage>,
    /// day ("2026-12-13") → app → seconds in front
    pub activity: HashMap<String, HashMap<String, u64>>,
    /// day → kind of work → seconds
    pub kinds: HashMap<String, HashMap<String, u64>>,
    pub voiceprint: Vec<f32>,
    pub voice_threshold: f32,
    pub seeded: bool,
    /// Murmur's own source folder (the one with Build Murmur.bat), for rebuilding Murmur.
    pub dev_folder: String,
    /// Build and install automatically when a build request file appears in that folder.
    pub dev_auto_build: bool,
}

pub fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    format!("{:x}{:x}", now_ms(), N.fetch_add(1, Ordering::SeqCst))
}

fn step(kind: &str, value: &str) -> Step {
    Step { kind: kind.into(), value: value.into() }
}

/// Starting protocols, so "Stark Protocol" works the first time. All editable.
pub fn default_protocols() -> Vec<Protocol> {
    let p = |name: &str, phrases: &[&str], steps: Vec<Step>| Protocol { id: new_id(), name: name.into(), phrases: phrases.iter().map(|s| s.to_string()).collect(), steps, last_run: 0 };
    vec![
        p(
            "Stark Protocol",
            &["suit up", "stark protocol", "wake up daddy's home", "lab mode"],
            vec![
                step("command", "open the command center"),
                step("open", "code"),
                step("wait", "2"),
                step("command", "snap code left"),
                step("open", "https://github.com"),
                step("wait", "2"),
                step("command", "snap chrome right"),
                step("command", "system status"),
            ],
        ),
        p("Focus Protocol", &["focus mode", "deep work"], vec![step("keys", "win+d"), step("open", "code"), step("command", "set a timer for 50 minutes to take a break")]),
        p("Gaming Protocol", &["game mode", "gaming mode"], vec![step("open", "steam"), step("open", "discord"), step("command", "volume up")]),
        p("Night Protocol", &["good night", "night mode", "shut it down"], vec![step("command", "pause"), step("keys", "win+d"), step("command", "what's the time")]),
    ]
}

pub struct Store {
    path: std::path::PathBuf,
    pub data: Mutex<Brain>,
}

impl Store {
    pub fn load(dir: &std::path::Path) -> Store {
        let path = dir.join("brain.json");
        let mut b: Brain = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        if !b.seeded {
            b.protocols = default_protocols();
            b.seeded = true;
        }
        Store { path, data: Mutex::new(b) }
    }

    pub fn get(&self) -> Brain {
        self.data.lock().unwrap().clone()
    }

    pub fn save(&self) {
        let b = self.data.lock().unwrap().clone();
        if let Some(d) = self.path.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        let tmp = self.path.with_extension("json.tmp");
        if let Ok(s) = serde_json::to_string_pretty(&b) {
            if std::fs::write(&tmp, s).is_ok() {
                let _ = std::fs::rename(&tmp, &self.path);
            }
        }
    }

    pub fn update<R>(&self, f: impl FnOnce(&mut Brain) -> R) -> R {
        let r = f(&mut self.data.lock().unwrap());
        self.save();
        r
    }
}

fn upsert<T: Clone + for<'de> Deserialize<'de> + Serialize>(list: &mut Vec<T>, item: Value, id_of: impl Fn(&T) -> String, set_id: impl Fn(&mut T, String)) -> Result<T, String> {
    let mut it: T = serde_json::from_value(item).map_err(|e| format!("Bad item: {e}"))?;
    let mut id = id_of(&it);
    if id.is_empty() {
        id = new_id();
        set_id(&mut it, id.clone());
    }
    match list.iter_mut().find(|x| id_of(x) == id) {
        Some(x) => *x = it.clone(),
        None => list.push(it.clone()),
    }
    Ok(it)
}

/// Add or replace one item of a list ("project", "note", "mission", "protocol", "job", "item", "device").
pub fn put(b: &mut Brain, kind: &str, item: Value) -> Result<Value, String> {
    let now = now_ms();
    let v = match kind {
        "project" => {
            let mut it = item;
            if it.get("created").and_then(|c| c.as_u64()).unwrap_or(0) == 0 {
                it["created"] = json!(now);
            }
            it["updated"] = json!(now);
            serde_json::to_value(upsert(&mut b.projects, it, |p| p.id.clone(), |p, id| p.id = id)?)
        }
        "note" => {
            let mut it = item;
            if it.get("t").and_then(|c| c.as_u64()).unwrap_or(0) == 0 {
                it["t"] = json!(now);
            }
            serde_json::to_value(upsert(&mut b.notes, it, |p| p.id.clone(), |p, id| p.id = id)?)
        }
        "mission" => {
            let mut it = item;
            if it.get("created").and_then(|c| c.as_u64()).unwrap_or(0) == 0 {
                it["created"] = json!(now);
            }
            serde_json::to_value(upsert(&mut b.missions, it, |p| p.id.clone(), |p, id| p.id = id)?)
        }
        "protocol" => serde_json::to_value(upsert(&mut b.protocols, item, |p| p.id.clone(), |p, id| p.id = id)?),
        "job" => serde_json::to_value(upsert(&mut b.schedule, item, |p| p.id.clone(), |p, id| p.id = id)?),
        "item" => serde_json::to_value(upsert(&mut b.inventory, item, |p| p.id.clone(), |p, id| p.id = id)?),
        "device" => serde_json::to_value(upsert(&mut b.home.devices, item, |p| p.id.clone(), |p, id| p.id = id)?),
        "privacy" => {
            b.privacy = serde_json::from_value(item).map_err(|e| e.to_string())?;
            serde_json::to_value(&b.privacy)
        }
        "dev" => {
            b.dev_folder = item["dev_folder"].as_str().unwrap_or("").trim().to_string();
            b.dev_auto_build = item["dev_auto_build"].as_bool().unwrap_or(false);
            Ok(json!({ "dev_folder": b.dev_folder, "dev_auto_build": b.dev_auto_build }))
        }
        "home" => {
            let h: Home = serde_json::from_value(item).map_err(|e| e.to_string())?;
            b.home.ha_url = h.ha_url.trim().trim_end_matches('/').to_string();
            b.home.ha_token = h.ha_token.trim().to_string();
            serde_json::to_value(&b.home)
        }
        _ => return Err(format!("Unknown kind {kind}")),
    };
    v.map_err(|e| e.to_string())
}

pub fn delete(b: &mut Brain, kind: &str, id: &str) -> bool {
    let before = count(b);
    match kind {
        "project" => b.projects.retain(|x| x.id != id),
        "note" => b.notes.retain(|x| x.id != id),
        "mission" => b.missions.retain(|x| x.id != id),
        "protocol" => b.protocols.retain(|x| x.id != id),
        "job" => b.schedule.retain(|x| x.id != id),
        "item" => b.inventory.retain(|x| x.id != id),
        "device" => b.home.devices.retain(|x| x.id != id),
        _ => {}
    }
    count(b) != before
}

fn count(b: &Brain) -> usize {
    b.projects.len() + b.notes.len() + b.missions.len() + b.protocols.len() + b.schedule.len() + b.inventory.len() + b.home.devices.len()
}

// ───────────────────────── memory: remember and recall ─────────────────────────

fn words(s: &str) -> Vec<String> {
    const STOP: &[&str] = &["the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "is", "it", "my", "me", "i", "that", "this", "with", "what", "do", "you", "about", "know", "we", "our", "was", "are", "be"];
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() > 1 && !STOP.contains(w))
        .map(|w| w.trim_end_matches('s').to_string())
        .collect()
}

/// The notes and projects that best match a question (keyword overlap, newer wins ties).
pub fn recall(b: &Brain, query: &str, limit: usize) -> Vec<String> {
    let q = words(query);
    if q.is_empty() {
        return vec![];
    }
    let mut scored: Vec<(f32, u64, String)> = Vec::new();
    let score = |text: &str| -> f32 {
        let w = words(text);
        q.iter().filter(|x| w.contains(x)).count() as f32
    };
    for p in &b.projects {
        let text = format!("{} {} {} {}", p.name, p.summary, p.tags.join(" "), p.log.iter().rev().take(5).map(|l| l.text.as_str()).collect::<Vec<_>>().join(" "));
        let s = score(&text) * 1.5;
        if s > 0.0 {
            let last = p.log.last().map(|l| format!(" Latest: {}", l.text)).unwrap_or_default();
            scored.push((s, p.updated, format!("Project \"{}\" ({}, {}): {}{}", p.name, p.kind, p.status, p.summary, last)));
        }
    }
    for n in &b.notes {
        let s = score(&format!("{} {}", n.text, n.project));
        if s > 0.0 {
            let proj = if n.project.is_empty() { String::new() } else { format!(" [{}]", n.project) };
            scored.push((s, n.t, format!("{}{}: {}", cap(&n.kind), proj, n.text)));
        }
    }
    for m in &b.missions {
        let s = score(&format!("{} {} {}", m.title, m.goal, m.objectives.iter().map(|o| o.text.as_str()).collect::<Vec<_>>().join(" ")));
        if s > 0.0 {
            scored.push((s, m.created, format!("Mission \"{}\": {:.0}% done ({})", m.title, m.progress() * 100.0, m.status)));
        }
    }
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal).then(b.1.cmp(&a.1)));
    scored.into_iter().take(limit).map(|x| x.2).collect()
}

fn cap(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

/// What kind of memory a sentence is: "decided to…" → decision, "idea:" → idea…
pub fn note_kind(text: &str) -> &'static str {
    let t = text.to_lowercase();
    if t.contains("decided") || t.contains("decision") || t.contains("we'll go with") || t.contains("going with") || t.contains("chose ") {
        "decision"
    } else if t.contains("invent") {
        "invention"
    } else if t.starts_with("idea") || t.contains("an idea") || t.contains("what if") || t.contains("could build") {
        "idea"
    } else {
        "fact"
    }
}

/// Which project a sentence mentions, if any.
pub fn project_in(b: &Brain, text: &str) -> Option<String> {
    let t = text.to_lowercase();
    b.projects.iter().filter(|p| !p.name.is_empty() && t.contains(&p.name.to_lowercase())).max_by_key(|p| p.name.len()).map(|p| p.name.clone())
}

// ───────────────────────── learning your habits ─────────────────────────

pub fn norm_cmd(text: &str) -> String {
    text.to_lowercase().chars().map(|c| if c.is_alphanumeric() || c == ' ' { c } else { ' ' }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Count a command you gave, by hour of day. Long chatty questions aren't habits; skip them.
pub fn learn(b: &mut Brain, text: &str, hour: usize, now: u64) {
    let n = norm_cmd(text);
    if n.is_empty() || n.split(' ').count() > 9 {
        return;
    }
    let u = match b.usage.iter_mut().position(|u| u.text == n) {
        Some(i) => &mut b.usage[i],
        None => {
            b.usage.push(Usage { text: n, count: 0, hours: vec![0; 24], last: 0 });
            b.usage.last_mut().unwrap()
        }
    };
    if u.hours.len() != 24 {
        u.hours = vec![0; 24];
    }
    u.count += 1;
    u.hours[hour % 24] += 1;
    u.last = now;
    if b.usage.len() > 400 {
        b.usage.sort_by(|a, b| b.count.cmp(&a.count));
        b.usage.truncate(300);
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Suggestion {
    pub text: String,
    pub why: String,
    /// What to run if you tap it.
    pub command: String,
}

/// Things you'll probably want soon: habits at this hour, the context you're in, missions due.
pub fn predict(b: &Brain, hour: usize, now: u64, kind: &str) -> Vec<Suggestion> {
    let mut out = Vec::new();
    let mut habits: Vec<(u32, &Usage)> = b
        .usage
        .iter()
        .filter(|u| u.hours.len() == 24 && now.saturating_sub(u.last) > 2 * 3_600_000)
        .map(|u| (u.hours[(hour + 23) % 24] + u.hours[hour % 24] * 2 + u.hours[(hour + 1) % 24], u))
        .filter(|(s, _)| *s >= 4)
        .collect();
    habits.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, u) in habits.iter().take(3) {
        out.push(Suggestion { text: cap(&u.text), why: format!("You usually do this around {}:00", hour), command: u.text.clone() });
    }
    let ctx: Option<(&str, &str)> = match kind {
        "coding" => Some(("Snap your editor and browser side by side", "tile code and chrome")),
        "meeting" => Some(("Mute the music", "pause")),
        "gaming" => Some(("Run Gaming Protocol", "run gaming protocol")),
        "design" => Some(("Open the Workshop", "open the workshop")),
        _ => None,
    };
    if let Some((t, c)) = ctx {
        if !out.iter().any(|s| s.command == c) {
            out.push(Suggestion { text: t.into(), why: format!("You're {kind}"), command: c.into() });
        }
    }
    for m in b.missions.iter().filter(|m| m.status == "active" && m.due > 0 && m.due > now && m.due - now < 48 * 3_600_000) {
        out.push(Suggestion { text: format!("Mission \"{}\" is due soon", m.title), why: format!("{:.0}% done", m.progress() * 100.0), command: "open mission control".into() });
    }
    out.truncate(5);
    out
}

pub fn day_key(ms: u64) -> String {
    chrono::DateTime::from_timestamp_millis(ms as i64).map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()).unwrap_or_default()
}

pub fn add_activity(b: &mut Brain, app: &str, kind: &str, secs: u64, now: u64) {
    if app.is_empty() {
        return;
    }
    let d = day_key(now);
    *b.activity.entry(d.clone()).or_default().entry(app.to_string()).or_default() += secs;
    *b.kinds.entry(d).or_default().entry(kind.to_string()).or_default() += secs;
    if b.activity.len() > 30 {
        let mut keys: Vec<String> = b.activity.keys().cloned().collect();
        keys.sort();
        for k in keys.iter().take(keys.len() - 30) {
            b.activity.remove(k);
            b.kinds.remove(k);
        }
    }
}

// ───────────────────────── schedule ─────────────────────────

/// Is a job due at this minute? (`weekday`: 0 = Sunday)
pub fn due(j: &Job, hhmm: &str, weekday: u8, now: u64) -> bool {
    j.enabled && j.at == hhmm && (j.days.is_empty() || j.days.contains(&weekday)) && now.saturating_sub(j.last_run) > 90_000
}

// ───────────────────────── agents (what's running right now) ─────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub detail: String,
    pub progress: f32,
    /// "running" | "done" | "failed"
    pub status: String,
    pub started: u64,
    pub ended: u64,
}

static AGENTS: Mutex<Vec<Agent>> = Mutex::new(Vec::new());

pub fn agent_start(app: &AppHandle, kind: &str, name: &str) -> String {
    let id = new_id();
    {
        let mut a = AGENTS.lock().unwrap();
        a.push(Agent { id: id.clone(), name: name.into(), kind: kind.into(), detail: String::new(), progress: 0.0, status: "running".into(), started: now_ms(), ended: 0 });
        let cut = now_ms().saturating_sub(10 * 60_000);
        a.retain(|x| x.status == "running" || x.ended > cut);
        if a.len() > 30 {
            let excess = a.len() - 30;
            a.drain(..excess);
        }
    }
    emit_agents(app);
    id
}

pub fn agent_update(app: &AppHandle, id: &str, progress: f32, detail: &str) {
    if let Some(a) = AGENTS.lock().unwrap().iter_mut().find(|a| a.id == id) {
        a.progress = progress.clamp(0.0, 1.0);
        a.detail = detail.to_string();
    }
    emit_agents(app);
}

pub fn agent_end(app: &AppHandle, id: &str, ok: bool, detail: &str) {
    if let Some(a) = AGENTS.lock().unwrap().iter_mut().find(|a| a.id == id) {
        a.status = if ok { "done" } else { "failed" }.into();
        a.progress = 1.0;
        a.ended = now_ms();
        if !detail.is_empty() {
            a.detail = detail.to_string();
        }
    }
    emit_agents(app);
}

pub fn agents() -> Vec<Agent> {
    AGENTS.lock().unwrap().clone()
}

fn emit_agents(app: &AppHandle) {
    let _ = app.emit("agents", agents());
}

#[derive(Serialize, Clone, Debug)]
pub struct Notice {
    pub title: String,
    pub body: String,
    /// "info" | "good" | "warn" | "bad"
    pub level: String,
    pub t: u64,
}

pub fn notify(app: &AppHandle, title: &str, body: &str, level: &str) {
    let _ = app.emit("notify", Notice { title: title.into(), body: body.into(), level: level.into(), t: now_ms() });
}

// ───────────────────────── thinking modes ─────────────────────────

pub fn mode_prompt(mode: &str) -> &'static str {
    match mode {
        "genius" => "You are GENIUS MODE, a brilliant problem solver. Restate the problem in one line. Break it into parts, reason through each step by step, consider at least two approaches, then give the best solution and a short action plan. Use headings and numbered steps. Be concrete; give numbers, formulas or code where they help.",
        "research" => "You are RESEARCH MODE. Write a detailed technical report from the sources provided plus your own knowledge. Sections: Summary, Background, Key findings, Technical details, Open questions, Sources. Cite sources as [1], [2] matching the numbered list. Say clearly when something is your general knowledge rather than from a source. Don't invent sources or numbers.",
        "debate" => "You are DEBATE MODE, a sharp but fair devil's advocate. Steel-man the idea in two sentences, then attack it: list the weakest assumptions, risks, failure modes, missing evidence and better alternatives, most serious first. Finish with: what would change your mind, and a verdict (go / fix first / drop) with one-line reasoning.",
        "decide" => "You are the DECISION ENGINE. Identify the options (ask nothing; infer them). Pick 4-6 criteria that matter here with weights that sum to 100. Give a markdown table scoring each option 1-10 per criterion with the weighted total. Then: recommendation, the main trade-off, and when the runner-up would be the better pick.",
        "architect" => "You are CODE ARCHITECT. Design the whole software system: goals and constraints, components and their responsibilities, data model (tables/fields), APIs or interfaces, tech stack with reasons, how data flows, folder structure, security, scaling, testing, and a build order in milestones. Use headings and lists; include small code or schema snippets.",
        "planner" => "You are PROTOTYPE PLANNER. Turn the idea into a development plan: what to build first (the smallest version that proves it works), parts or tools needed, milestones with clear objectives, risks with mitigations, and a rough time per milestone. End with a numbered list of 5-10 objectives.",
        "engineer" => "You are AI ENGINEER, an experienced mechanical and electronics engineer. Design the project: requirements, concept, block diagram (as a list), key parts with specs and rough prices, wiring or mechanism details, calculations (power, torque, load, current) with numbers, build steps, and safety notes.",
        "materials" => "You are MATERIAL RESEARCH. Compare materials for the use described. Give a markdown table with density, strength, stiffness, max temperature, cost and how easy it is to make with (3D printing, CNC, hand tools). Recommend the best and a budget pick, and explain why. Values are typical; say so.",
        "analyzer" => "You are DESIGN ANALYZER. Find weaknesses in the design described: structural weak points, failure modes, tolerances, assembly problems, cost drivers, safety issues and manufacturability. Rank them by severity and give a specific fix for each.",
        "simulation" => "You are SIMULATION ASSISTANT. Explain what the simulation or measurement data shows: trends, peaks, anomalies, whether results look physically plausible, what limits are being approached, and what to test or change next. Use the numbers given.",
        "troubleshoot" => "You are a calm Windows troubleshooting expert. From the PC health findings given, explain in plain words what's wrong, the most likely cause, and step-by-step fixes in order of what to try first. Only suggest safe steps; say when something needs a technician.",
        _ => "You are Jarvis, a helpful, precise assistant. Answer thoroughly with clear structure.",
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct MindEvent {
    pub id: String,
    pub delta: String,
    pub done: bool,
    pub error: String,
    pub sources: Vec<Source>,
    pub status: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Source {
    pub title: String,
    pub url: String,
    pub text: String,
}

static MIND_LIVE: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn mind_emit(app: &AppHandle, id: &str, delta: &str, done: bool, error: &str, sources: Vec<Source>, status: &str) {
    let _ = app.emit("mind", MindEvent { id: id.into(), delta: delta.into(), done, error: error.into(), sources, status: status.into() });
}

pub fn mind_stop(id: &str) {
    MIND_LIVE.lock().unwrap().retain(|x| x != id);
}

fn http() -> reqwest::Client {
    reqwest::Client::builder().connect_timeout(Duration::from_secs(4)).timeout(Duration::from_secs(20)).user_agent("Murmur/0.1 (desktop assistant)").build().unwrap_or_default()
}

fn wiki_enc(s: &str) -> String {
    crate::intent::url_encode(s)
}

/// A few Wikipedia summaries and recent headlines about a topic.
pub async fn gather(query: &str) -> Vec<Source> {
    let mut out = Vec::new();
    let c = http();
    let url = format!("https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch={}&format=json&srlimit=3", wiki_enc(query));
    if let Ok(r) = c.get(&url).send().await {
        if let Ok(v) = r.json::<Value>().await {
            let titles: Vec<String> = v["query"]["search"].as_array().map(|a| a.iter().filter_map(|x| x["title"].as_str().map(String::from)).collect()).unwrap_or_default();
            for t in titles {
                let u = format!("https://en.wikipedia.org/api/rest_v1/page/summary/{}", wiki_enc(&t.replace(' ', "_")));
                if let Ok(r) = c.get(&u).send().await {
                    if let Ok(s) = r.json::<Value>().await {
                        let text = s["extract"].as_str().unwrap_or("").to_string();
                        if !text.is_empty() {
                            let link = s["content_urls"]["desktop"]["page"].as_str().unwrap_or("").to_string();
                            out.push(Source { title: format!("Wikipedia: {t}"), url: link, text });
                        }
                    }
                }
            }
        }
    }
    if let Ok(news) = crate::world::news(query).await {
        for n in news.into_iter().take(5) {
            out.push(Source { title: format!("{} ({})", n.title, n.source), url: n.link, text: String::new() });
        }
    }
    out
}

/// Run one thinking mode and stream it to the window as "mind" events.
pub async fn mind_run(app: AppHandle, id: String, mode: String, prompt: String, context: String) {
    MIND_LIVE.lock().unwrap().push(id.clone());
    let label = match mode.as_str() {
        "genius" => "Genius Mode",
        "research" => "Research",
        "debate" => "Debate",
        "decide" => "Decision Engine",
        "architect" => "Code Architect",
        "planner" => "Prototype Planner",
        "engineer" => "AI Engineer",
        "materials" => "Material Research",
        "analyzer" => "Design Analyzer",
        "simulation" => "Simulation",
        "troubleshoot" => "Troubleshooter",
        _ => "Thinking",
    };
    let short: String = prompt.chars().take(60).collect();
    let agent = agent_start(&app, "mind", &format!("{label}: {short}"));
    let s = app.state::<crate::App>().store.settings();
    let brain = app.state::<Store>().get();
    let mut sources = Vec::new();
    if mode == "research" {
        mind_emit(&app, &id, "", false, "", vec![], "Gathering sources…");
        agent_update(&app, &agent, 0.1, "Gathering sources");
        sources = gather(&prompt).await;
        mind_emit(&app, &id, "", false, "", sources.clone(), "Writing the report…");
    }
    let memory = recall(&brain, &format!("{prompt} {context}"), 8);
    let mut sys = mode_prompt(&mode).to_string();
    if !s.profile_name.is_empty() || !s.profile_about.is_empty() {
        sys.push_str(&format!("\n\nAbout the user: {} {}", s.profile_name, s.profile_about));
    }
    if !memory.is_empty() {
        sys.push_str("\n\nWhat you remember about the user's projects and decisions (use if relevant):\n- ");
        sys.push_str(&memory.join("\n- "));
    }
    let mut user = prompt.clone();
    if !context.trim().is_empty() {
        user.push_str(&format!("\n\nContext:\n{}", context.chars().take(12_000).collect::<String>()));
    }
    if !sources.is_empty() {
        user.push_str("\n\nSources:\n");
        for (i, src) in sources.iter().enumerate() {
            user.push_str(&format!("[{}] {} — {}\n{}\n", i + 1, src.title, src.url, src.text.chars().take(1500).collect::<String>()));
        }
    }
    let body = json!({
        "model": s.chat_model,
        "messages": [{ "role": "system", "content": sys }, { "role": "user", "content": user }],
        "stream": true,
        "keep_alive": "30m",
        "options": { "temperature": if mode == "debate" || mode == "genius" { 0.7 } else { 0.4 }, "num_predict": 1600, "num_ctx": 8192 }
    });
    mind_emit(&app, &id, "", false, "", vec![], "Thinking…");
    let resp = match reqwest::Client::builder().connect_timeout(Duration::from_secs(3)).build().unwrap_or_default().post(format!("{OLLAMA}/api/chat")).json(&body).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            let msg = if r.status().as_u16() == 404 { format!("The model {} isn't downloaded. Pick or download it in Settings → Assistant.", s.chat_model) } else { format!("Ollama said {}", r.status()) };
            mind_emit(&app, &id, "", true, &msg, vec![], "");
            agent_end(&app, &agent, false, &msg);
            return;
        }
        Err(_) => {
            let msg = "Ollama isn't running. Start it (or install it from ollama.com) and try again.";
            mind_emit(&app, &id, "", true, msg, vec![], "");
            agent_end(&app, &agent, false, msg);
            return;
        }
    };
    let mut stream = resp.bytes_stream();
    let mut buf = Vec::<u8>::new();
    let mut total = 0usize;
    while let Some(chunk) = stream.next().await {
        if !MIND_LIVE.lock().unwrap().contains(&id) {
            mind_emit(&app, &id, "", true, "", vec![], "Stopped");
            agent_end(&app, &agent, true, "Stopped");
            return;
        }
        let Ok(chunk) = chunk else { break };
        buf.extend_from_slice(&chunk);
        while let Some(nl) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=nl).collect();
            if let Ok(v) = serde_json::from_slice::<Value>(&line) {
                let d = v["message"]["content"].as_str().unwrap_or("");
                if !d.is_empty() {
                    total += d.len();
                    mind_emit(&app, &id, d, false, "", vec![], "");
                    if total % 400 < d.len() {
                        agent_update(&app, &agent, (total as f32 / 6000.0).min(0.95), "Writing");
                    }
                }
            }
        }
    }
    mind_emit(&app, &id, "", true, "", vec![], "");
    agent_end(&app, &agent, true, "");
    mind_stop(&id);
    log(format!("mind: {mode} finished ({total} chars)"));
}

/// Ask Ollama for JSON only (used for 3D parts, diagrams and plan steps).
pub async fn llm_json(model: &str, system: &str, prompt: &str) -> Result<Value, String> {
    let body = json!({
        "model": model,
        "messages": [{ "role": "system", "content": system }, { "role": "user", "content": prompt }],
        "stream": false,
        "format": "json",
        "keep_alive": "30m",
        "options": { "temperature": 0.2, "num_predict": 1800, "num_ctx": 8192 }
    });
    let r = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(240))
        .build()
        .unwrap_or_default()
        .post(format!("{OLLAMA}/api/chat"))
        .json(&body)
        .send()
        .await
        .map_err(|_| "Ollama isn't running. Start it and try again.".to_string())?;
    if !r.status().is_success() {
        return Err(format!("Ollama said {}", r.status()));
    }
    let v: Value = r.json().await.map_err(|e| e.to_string())?;
    let text = v["message"]["content"].as_str().unwrap_or("");
    parse_json_loose(text).ok_or_else(|| "The model's answer wasn't usable. Try again or rephrase.".into())
}

/// Small models sometimes wrap JSON in prose or code fences; dig the object out.
pub fn parse_json_loose(text: &str) -> Option<Value> {
    if let Ok(v) = serde_json::from_str::<Value>(text.trim()) {
        return Some(v);
    }
    let t = text.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```");
    if let Ok(v) = serde_json::from_str::<Value>(t.trim()) {
        return Some(v);
    }
    let (a, b) = (t.find('{')?, t.rfind('}')?);
    if b > a {
        serde_json::from_str::<Value>(&t[a..=b]).ok()
    } else {
        None
    }
}

pub const CAD_SYSTEM: &str = r##"You are a CAD assistant that builds simple 3D models out of primitive parts. Units are millimetres. Y is up; the model sits on y=0.
Reply with JSON only: {"name": string, "parts": [ { "name": string, "shape": "box"|"cylinder"|"sphere"|"cone"|"torus", "size": [x, y, z], "pos": [x, y, z], "rot": [x, y, z], "color": "#rrggbb", "material": string } ], "notes": string }
- box size = width, height, depth. cylinder/cone size = [diameter, height, diameter]. sphere size = [diameter, diameter, diameter]. torus size = [outer diameter, tube diameter, outer diameter].
- pos is the centre of the part. rot is in degrees.
- Use 3 to 40 parts. Make it look like the real object with sensible real-world dimensions.
- If a current model is given, change it as asked and return the whole updated model."##;

pub const DIAGRAM_SYSTEM: &str = r##"You turn a description into a technical block diagram or schematic. Reply with JSON only:
{"title": string, "kind": "block"|"circuit"|"flow"|"system", "nodes": [ {"id": string, "label": string, "type": "power"|"controller"|"sensor"|"actuator"|"io"|"process"|"storage"|"user"|"service"|"component", "detail": string } ], "edges": [ {"from": id, "to": id, "label": string } ], "notes": string }
Use 3 to 16 nodes. Labels short (max 4 words). Put signal names or voltages in edge labels."##;

pub const STEPS_SYSTEM: &str = r##"Extract a mission from the text. Reply with JSON only: {"title": string (max 6 words), "goal": string (one sentence), "objectives": [string, ...] (4 to 10 short, concrete, checkable steps in order)}"##;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn put_get_delete() {
        let mut b = Brain::default();
        let v = put(&mut b, "project", json!({"name": "Murmur", "kind": "software", "status": "active", "summary": "voice assistant for Windows"})).unwrap();
        let id = v["id"].as_str().unwrap().to_string();
        assert!(!id.is_empty());
        assert!(v["created"].as_u64().unwrap() > 0);
        put(&mut b, "project", json!({"id": id, "name": "Murmur", "status": "paused"})).unwrap();
        assert_eq!(b.projects.len(), 1);
        assert_eq!(b.projects[0].status, "paused");
        put(&mut b, "note", json!({"text": "decided to use Tauri", "kind": "decision", "project": "Murmur"})).unwrap();
        assert!(put(&mut b, "banana", json!({})).is_err());
        assert!(delete(&mut b, "project", &id));
        assert!(!delete(&mut b, "project", &id));
    }

    #[test]
    fn recall_finds_relevant_memories() {
        let mut b = Brain::default();
        put(&mut b, "project", json!({"name": "Robot arm", "kind": "hardware", "status": "active", "summary": "6 axis arm with servos and an ESP32"})).unwrap();
        put(&mut b, "note", json!({"text": "decided to use MG996R servos for the arm", "kind": "decision"})).unwrap();
        put(&mut b, "note", json!({"text": "my favourite pizza is margherita", "kind": "fact"})).unwrap();
        let r = recall(&b, "what servos did I pick for the robot arm?", 5);
        assert!(r.len() >= 2, "{r:?}");
        assert!(r.iter().any(|x| x.contains("MG996R")));
        assert!(!r.iter().any(|x| x.contains("pizza")));
        assert!(recall(&b, "the", 5).is_empty());
    }

    #[test]
    fn kinds_and_projects() {
        assert_eq!(note_kind("we decided to go with PLA"), "decision");
        assert_eq!(note_kind("idea: a drone that waters plants"), "idea");
        assert_eq!(note_kind("my 3D printer is a Bambu P1S"), "fact");
        let mut b = Brain::default();
        put(&mut b, "project", json!({"name": "Splitfolk"})).unwrap();
        assert_eq!(project_in(&b, "for splitfolk the logo is orange"), Some("Splitfolk".into()));
    }

    #[test]
    fn learns_habits_and_predicts() {
        let mut b = Brain::default();
        let day = 86_400_000u64;
        for d in 0..6 {
            learn(&mut b, "Open Spotify", 9, d * day);
        }
        learn(&mut b, "a really long question about the history of the roman empire and its fall please", 9, 0);
        assert_eq!(b.usage.len(), 1);
        let p = predict(&b, 9, 7 * day, "other");
        assert_eq!(p[0].command, "open spotify");
        assert!(predict(&b, 20, 7 * day, "other").is_empty());
        let p = predict(&b, 20, 7 * day, "coding");
        assert_eq!(p[0].command, "tile code and chrome");
    }

    #[test]
    fn missions_progress_and_jobs_due() {
        let m = Mission { objectives: vec![Objective { text: "a".into(), done: true }, Objective { text: "b".into(), done: false }], ..Default::default() };
        assert_eq!(m.progress(), 0.5);
        let j = Job { at: "07:30".into(), days: vec![1, 2, 3, 4, 5], enabled: true, ..Default::default() };
        assert!(due(&j, "07:30", 1, 1_000_000));
        assert!(!due(&j, "07:30", 0, 1_000_000));
        assert!(!due(&j, "07:31", 1, 1_000_000));
        let ran = Job { last_run: 1_000_000, ..j.clone() };
        assert!(!due(&ran, "07:30", 1, 1_030_000));
    }

    #[test]
    fn loose_json() {
        assert_eq!(parse_json_loose("```json\n{\"a\":1}\n```").unwrap()["a"], 1);
        assert_eq!(parse_json_loose("Sure! Here it is: {\"a\": {\"b\": 2}} hope that helps").unwrap()["a"]["b"], 2);
        assert!(parse_json_loose("no json here").is_none());
    }

    #[test]
    fn store_round_trip_and_defaults() {
        let d = std::env::temp_dir().join(format!("murmur-brain-{}", std::process::id()));
        let s = Store::load(&d);
        assert!(s.get().protocols.iter().any(|p| p.name == "Stark Protocol"));
        s.update(|b| put(b, "item", json!({"name": "M3 screws", "kind": "part", "qty": 120})).unwrap());
        let s2 = Store::load(&d);
        assert_eq!(s2.get().inventory[0].name, "M3 screws");
        assert_eq!(s2.get().protocols.len(), 4); // not re-seeded
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn activity_keeps_a_month() {
        let mut b = Brain::default();
        for d in 0..40u64 {
            add_activity(&mut b, "Code", "coding", 10, d * 86_400_000 + 43_200_000);
        }
        assert_eq!(b.activity.len(), 30);
        assert_eq!(b.kinds.len(), 30);
    }
}
