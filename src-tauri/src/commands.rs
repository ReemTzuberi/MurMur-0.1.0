//! The new voice commands: windows and monitors, mouse and keyboard, terminal, programs,
//! troubleshooting, protocols, memory, missions, the thinking modes, the workshop, vision,
//! the schedule and the smart home. Plus the background loop that tracks what you're doing,
//! runs approved scheduled tasks and raises the alarm when the PC is in trouble.

use crate::brain::{self, Store};
use crate::{log, now_ms, pc};
use serde::Serialize;
use serde_json::json;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, PartialEq, Clone)]
pub enum Cmd {
    Place { window: String, place: String },
    Tile(Vec<String>),
    ShowDesktop,
    Type(String),
    Keys(String),
    Click { button: String, double: bool },
    Scroll(i32),
    Shell(String),
    Kill(String),
    Hogs,
    Diagnose { emergency: bool },
    Protocol(String),
    Remember(String),
    Recall(String),
    NewProject(String),
    NewMission(String),
    Mind { mode: String, prompt: String },
    Cad(String),
    Diagram(String),
    Camera(String),
    ReadScreen,
    Tab(String),
    Schedule { at: String, days: Vec<u8>, once: bool, command: String },
    WhoAmI,
}

fn norm(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || " '+:.,-".contains(c) { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_end_matches(['.', ',', ' '])
        .to_string()
}

fn after<'a>(n: &'a str, leads: &[&str]) -> Option<&'a str> {
    leads.iter().find_map(|l| n.strip_prefix(l)).map(|r| r.trim()).filter(|r| !r.is_empty())
}

const PLACES: &[&str] = &["top left", "top right", "bottom left", "bottom right", "left half", "right half", "left", "right", "top", "bottom", "center", "centre", "middle", "full screen", "fullscreen"];

/// Turn "12:30", "7", "7 30", "9 pm", "21:15" into "HH:MM".
pub fn parse_time(s: &str) -> Option<String> {
    let s = s.trim().replace('.', ":");
    let (core, pm, am) = if let Some(c) = s.strip_suffix("pm").or_else(|| s.strip_suffix("p m")) {
        (c.trim().to_string(), true, false)
    } else if let Some(c) = s.strip_suffix("am").or_else(|| s.strip_suffix("a m")) {
        (c.trim().to_string(), false, true)
    } else {
        (s.to_string(), false, false)
    };
    let parts: Vec<&str> = core.split([':', ' ']).filter(|p| !p.is_empty()).collect();
    let h: u32 = parts.first()?.parse().ok()?;
    let m: u32 = parts.get(1).map(|m| m.parse().ok()).unwrap_or(Some(0))?;
    if h > 23 || m > 59 || parts.len() > 2 {
        return None;
    }
    let h = if pm && h < 12 { h + 12 } else if am && h == 12 { 0 } else { h };
    Some(format!("{h:02}:{m:02}"))
}

/// The same words as `tail` (taken from the lower-cased text) but with the original capitals.
fn keep_case(raw: &str, tail: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.len() == raw.len() {
        if let Some(i) = lower.rfind(tail) {
            return raw[i..i + tail.len()].to_string();
        }
    }
    tail.to_string()
}

pub fn parse(text: &str) -> Option<Cmd> {
    let n = norm(text);
    let n = n.trim_start_matches("please ").trim_start_matches("can you ").trim_start_matches("could you ").trim_end_matches(" please").to_string();
    let n = n.as_str();

    // ── tabs ──
    let tabs: &[(&[&str], &str)] = &[
        (&["command center", "command centre", "mission control", "digital twin", "control center", "system dashboard", "the dashboard", "file explorer", "holographic files", "command tab"], "command"),
        (&["the workshop", "workshop mode", "workshop"], "workshop"),
        (&["minds", "thinking modes", "research mode", "debate mode", "decision engine", "genius mode"], "minds"),
        (&["vision tab", "vision mode", "the vision"], "vision"),
    ];
    if let Some(rest) = after(n, &["open the ", "open ", "show the ", "show me the ", "show ", "go to the ", "go to ", "switch to the ", "enter ", "start "]) {
        for (names, tab) in tabs {
            if names.iter().any(|x| rest == *x || rest == x.trim_start_matches("the ")) {
                return Some(Cmd::Tab(tab.to_string()));
            }
        }
    }

    // ── protocols ──
    for lead in ["activate ", "run ", "engage ", "initiate ", "start ", "execute ", "launch ", "begin "] {
        if let Some(rest) = n.strip_prefix(lead) {
            if rest.ends_with(" protocol") || rest.ends_with(" protocols") || rest.starts_with("protocol ") {
                let name = rest.trim_start_matches("the ").trim_start_matches("protocol ").to_string();
                return Some(Cmd::Protocol(name));
            }
        }
    }
    if n.ends_with(" protocol") && n.split(' ').count() <= 4 {
        return Some(Cmd::Protocol(n.trim_start_matches("the ").to_string()));
    }

    // ── schedule: "every weekday at 7:30 run focus protocol", "at 9 pm do night protocol" ──
    let (days, rest): (Option<Vec<u8>>, &str) = if let Some(r) = n.strip_prefix("every day at ").or_else(|| n.strip_prefix("every morning at ")).or_else(|| n.strip_prefix("daily at ")) {
        (Some(vec![]), r)
    } else if let Some(r) = n.strip_prefix("every weekday at ") {
        (Some(vec![1, 2, 3, 4, 5]), r)
    } else if let Some(r) = n.strip_prefix("every weekend at ") {
        (Some(vec![0, 6]), r)
    } else if let Some(r) = n.strip_prefix("tonight at ").or_else(|| n.strip_prefix("today at ")).or_else(|| n.strip_prefix("at ")) {
        (None, r)
    } else {
        (None, "")
    };
    if !rest.is_empty() {
        let words: Vec<&str> = rest.split(' ').collect();
        for take in (1..=3).rev() {
            if words.len() > take {
                if let Some(at) = parse_time(&words[..take].join(" ")) {
                    let cmd = words[take..].join(" ");
                    let cmd = cmd.trim_start_matches("run ").trim_start_matches("do ").trim_start_matches("please ").trim().to_string();
                    let cmd = if cmd.ends_with("protocol") && !cmd.starts_with("run") { format!("run {cmd}") } else { cmd };
                    if !cmd.is_empty() {
                        return Some(Cmd::Schedule { at, once: days.is_none(), days: days.unwrap_or_default(), command: cmd });
                    }
                }
            }
        }
    }

    // ── windows ──
    if n == "show desktop" || n == "show the desktop" || n == "minimize everything" || n == "hide all windows" {
        return Some(Cmd::ShowDesktop);
    }
    for lead in ["snap ", "move ", "put ", "send ", "throw "] {
        if let Some(rest) = n.strip_prefix(lead) {
            // "move chrome to monitor 2", "snap spotify to the left", "put code on the right"
            for sep in [" to the ", " to ", " on the ", " onto the ", " onto ", " on "] {
                if let Some(i) = rest.rfind(sep) {
                    let (w, p) = (&rest[..i], rest[i + sep.len()..].trim());
                    let p = p.trim_start_matches("the ").trim_end_matches(" side").trim_end_matches(" of the screen").trim();
                    let p = if p.ends_with(" screen") && !p.contains("other") && !p.contains("second") { p.trim_end_matches(" screen") } else { p };
                    let is_mon = p.starts_with("monitor ") || p.starts_with("screen ") || p == "other monitor" || p == "other screen" || p == "second monitor" || p == "second screen";
                    if PLACES.contains(&p) || is_mon {
                        let p = match p {
                            "other monitor" | "other screen" | "second monitor" | "second screen" => "monitor 2",
                            x => x,
                        };
                        return Some(Cmd::Place { window: w.trim().to_string(), place: p.to_string() });
                    }
                }
            }
            for p in PLACES {
                if let Some(w) = rest.strip_suffix(&format!(" {p}")) {
                    return Some(Cmd::Place { window: w.trim().to_string(), place: p.to_string() });
                }
            }
        }
    }
    for (lead, place) in [("maximize ", "max"), ("maximise ", "max"), ("minimize ", "min"), ("minimise ", "min"), ("restore ", "restore"), ("close the window ", "close"), ("focus ", "focus"), ("switch to ", "focus"), ("bring up ", "focus")] {
        if let Some(w) = n.strip_prefix(lead) {
            if place == "focus" && tabs.iter().any(|(names, _)| names.contains(&w)) {
                continue;
            }
            return Some(Cmd::Place { window: w.trim_end_matches(" window").to_string(), place: place.to_string() });
        }
    }
    if let Some(rest) = after(n, &["tile ", "put side by side ", "side by side "]) {
        let rest = rest.trim_end_matches(" side by side").trim_end_matches(" windows");
        let names: Vec<String> = rest.split([',', ' ']).filter(|w| !w.is_empty() && *w != "and" && *w != "the").map(String::from).collect();
        if !names.is_empty() {
            return Some(Cmd::Tile(names));
        }
    }

    // ── keyboard and mouse ──
    if let Some(t) = text.trim().strip_prefix("type ").or_else(|| text.trim().strip_prefix("Type ")) {
        return Some(Cmd::Type(t.trim().trim_end_matches('.').to_string()));
    }
    if let Some(k) = after(n, &["press ", "hit ", "shortcut "]) {
        let k = k.replace(" plus ", "+").replace(" and ", "+");
        if pc::parse_keys(&k).is_ok() {
            return Some(Cmd::Keys(k));
        }
    }
    match n {
        "click" | "left click" | "click it" => return Some(Cmd::Click { button: "left".into(), double: false }),
        "double click" => return Some(Cmd::Click { button: "left".into(), double: true }),
        "right click" => return Some(Cmd::Click { button: "right".into(), double: false }),
        "scroll down" => return Some(Cmd::Scroll(5)),
        "scroll up" => return Some(Cmd::Scroll(-5)),
        _ => {}
    }

    // ── terminal and programs ──
    if let Some(c) = after(n, &["run the command ", "run command ", "in the terminal run ", "terminal run ", "execute command ", "powershell "]) {
        let raw = text.trim();
        // keep the original casing and symbols from what was said/typed
        let lower = raw.to_lowercase();
        let pos = ["run the command ", "run command ", "in the terminal run ", "terminal run ", "execute command ", "powershell "].iter().find_map(|l| lower.find(l).map(|i| i + l.len()));
        return Some(Cmd::Shell(pos.map(|i| raw[i..].trim().to_string()).unwrap_or_else(|| c.to_string())));
    }
    if let Some(p) = after(n, &["end task ", "kill ", "force quit ", "end the process ", "stop the process "]) {
        return Some(Cmd::Kill(p.trim_start_matches("the ").to_string()));
    }
    if ["what's using my cpu", "what is using my cpu", "what's using my memory", "what is using my memory", "what's slowing down my pc", "what's eating my ram", "top processes", "what's using the most memory", "what's using the most cpu"].iter().any(|p| n.starts_with(p)) {
        return Some(Cmd::Hogs);
    }
    if ["emergency mode", "emergency protocol", "activate emergency mode", "something's wrong with my computer", "my computer is broken"].iter().any(|p| n.starts_with(p)) {
        return Some(Cmd::Diagnose { emergency: true });
    }
    if ["diagnose", "troubleshoot", "run diagnostics", "run a diagnostic", "health check", "check my pc", "check my computer", "what's wrong with my pc", "what's wrong with my computer", "why is my pc slow", "why is my computer slow", "scan my pc for problems", "fix my pc", "fix my computer"].iter().any(|p| n.starts_with(p)) {
        return Some(Cmd::Diagnose { emergency: false });
    }

    // ── memory and projects ──
    if let Some(r) = after(n, &["remember that ", "remember ", "note that ", "make a note that ", "take a note ", "write down that "]) {
        let raw = text.trim();
        let i = raw.to_lowercase().find(r).unwrap_or(0);
        return Some(Cmd::Remember(raw[i..].trim().trim_end_matches('.').to_string()));
    }
    if let Some(r) = after(n, &["what do you know about ", "what do you remember about ", "what did i decide about ", "what did we decide about ", "remind me about ", "what was my idea for ", "tell me about my project ", "what's the status of "]) {
        return Some(Cmd::Recall(r.trim_end_matches('?').to_string()));
    }
    if let Some(r) = after(n, &["new project called ", "new project ", "create a project called ", "create project ", "start a project called ", "start a new project called "]) {
        return Some(Cmd::NewProject(r.to_string()));
    }
    if let Some(r) = after(n, &["new mission ", "create a mission to ", "create a mission ", "start a mission to ", "mission to "]) {
        return Some(Cmd::NewMission(keep_case(text, r)));
    }

    // ── thinking modes ──
    let modes: &[(&[&str], &str)] = &[
        (&["research ", "investigate ", "write a report on ", "write a report about ", "do research on "], "research"),
        (&["debate ", "challenge my idea ", "challenge ", "find the flaws in ", "find flaws in ", "poke holes in ", "argue against "], "debate"),
        (&["help me decide ", "decide between ", "compare ", "should i "], "decide"),
        (&["genius mode ", "solve ", "think hard about ", "analyze the problem ", "figure out "], "genius"),
        (&["design the software for ", "design a system for ", "architect ", "design the architecture for ", "design an app for "], "architect"),
        (&["plan a prototype for ", "plan the prototype for ", "make a plan for ", "turn this idea into a plan ", "plan "], "planner"),
        (&["engineer ", "design a circuit for ", "design the electronics for ", "design a mechanism for ", "design the mechanics for "], "engineer"),
        (&["compare materials for ", "what material should i use for ", "which material for ", "best material for "], "materials"),
        (&["analyze my design ", "analyze the design ", "find weaknesses in "], "analyzer"),
    ];
    for (leads, mode) in modes {
        if let Some(p) = after(n, leads) {
            // "should I" only when it's a choice
            if *mode == "decide" && n.starts_with("should i ") && !p.contains(" or ") {
                continue;
            }
            if *mode == "decide" && n.starts_with("compare materials") {
                continue;
            }
            if *mode == "planner" && (p.starts_with("a trip") || p.starts_with("my day")) {
                continue;
            }
            let p = keep_case(text, p);
            let prompt = if n.starts_with("should i ") { format!("Should I {}?", p.trim_end_matches('?')) } else { p };
            return Some(Cmd::Mind { mode: mode.to_string(), prompt });
        }
    }

    // ── workshop ──
    if let Some(p) = after(n, &["make a 3d model of ", "make a model of ", "design a 3d model of ", "model a ", "create a 3d model of ", "build a 3d ", "cad "]) {
        return Some(Cmd::Cad(keep_case(text, p)));
    }
    if let Some(p) = after(n, &["make a blueprint of ", "make a blueprint for ", "draw a schematic of ", "draw a schematic for ", "make a schematic for ", "make a diagram of ", "draw a diagram of ", "draw a block diagram of ", "blueprint for ", "schematic for "]) {
        return Some(Cmd::Diagram(keep_case(text, p)));
    }

    // ── vision ──
    if ["read the text on my screen", "read my screen", "read the screen", "read this text", "ocr"].iter().any(|p| n.starts_with(p)) {
        return Some(Cmd::ReadScreen);
    }
    let cam = ["what's inside this", "what is inside this", "scan this", "scan this hardware", "what hardware is in this", "what parts are in this", "take this apart", "what am i holding", "what's this in my hand", "what is this in my hand", "what do you see on the camera", "look through the camera", "what's on my desk", "what can you see", "identify this component", "what component is this", "what part is this", "what hardware is this", "recognize this"];
    if let Some(p) = cam.iter().find(|p| n.starts_with(*p)) {
        return Some(Cmd::Camera(p.to_string()));
    }

    if ["do you recognize my voice", "who's speaking", "who is speaking", "is this my voice", "do you know my voice"].iter().any(|p| n.starts_with(p)) {
        return Some(Cmd::WhoAmI);
    }
    None
}

/// Which protocol a name or phrase means.
pub fn find_protocol<'a>(said: &str, list: &'a [brain::Protocol]) -> Option<&'a brain::Protocol> {
    let s = norm(said).trim_end_matches(" protocol").trim_start_matches("the ").to_string();
    list.iter().find(|p| {
        let name = norm(&p.name);
        name.trim_end_matches(" protocol") == s || name == s || p.phrases.iter().any(|x| norm(x) == s || norm(x) == norm(said))
    })
}

/// A protocol phrase said on its own ("suit up", "good night").
pub fn protocol_phrase<'a>(text: &str, list: &'a [brain::Protocol]) -> Option<&'a brain::Protocol> {
    let n = norm(text);
    list.iter().find(|p| p.phrases.iter().any(|x| norm(x) == n))
}

fn is_risky(c: &Cmd) -> bool {
    matches!(c, Cmd::Shell(_) | Cmd::Kill(_) | Cmd::Type(_) | Cmd::Keys(_) | Cmd::Click { .. } | Cmd::Protocol(_))
}

#[derive(Serialize, Clone, Debug)]
pub struct Confirm {
    /// "shell" | "kill" | "fix"
    pub kind: String,
    pub value: String,
    pub risk: String,
    pub label: String,
}

pub fn open_tab(app: &AppHandle, tab: &str) {
    crate::assistant::open_holo(app, tab);
}

/// Do a command. Returns what to say. `quiet` is for protocol steps (no tab switching chatter).
pub async fn execute(app: &AppHandle, c: Cmd, quiet: bool) -> Result<String, String> {
    let store = app.state::<Store>();
    let lock = store.get().privacy.voice_lock;
    if is_risky(&c) && !crate::voiceid::allowed(lock, now_ms()) {
        return Err("Voice lock is on and I didn't recognise your voice, so I won't do that.".into());
    }
    match c {
        Cmd::Tab(t) => {
            open_tab(app, &t);
            Ok(match t.as_str() {
                "command" => "Command center is up.",
                "workshop" => "Workshop is ready.",
                "minds" => "Thinking modes are ready.",
                "vision" => "Vision is ready.",
                _ => "Done.",
            }
            .into())
        }
        Cmd::ShowDesktop => {
            pc::press_keys("win+d")?;
            Ok("Desktop.".into())
        }
        Cmd::Place { window, place } => {
            let p = pc::Place::parse(&place).ok_or(format!("I can't put a window \"{place}\"."))?;
            let list = tauri::async_runtime::spawn_blocking(pc::windows).await.map_err(|e| e.to_string())?;
            let w = pc::find_window(&window, &list).ok_or(format!("I can't find a {window} window."))?.clone();
            tauri::async_runtime::spawn_blocking(move || pc::place(w.id, p)).await.map_err(|e| e.to_string())??;
            Ok("Done.".into())
        }
        Cmd::Tile(names) => {
            let list = tauri::async_runtime::spawn_blocking(pc::windows).await.map_err(|e| e.to_string())?;
            let mut ids = Vec::new();
            for n in &names {
                if let Some(w) = pc::find_window(n, &list) {
                    if !ids.contains(&w.id) {
                        ids.push(w.id);
                    }
                }
            }
            if ids.is_empty() {
                return Err("I couldn't find those windows.".into());
            }
            let mon = list.iter().find(|w| w.id == ids[0]).map(|w| w.monitor).unwrap_or(0);
            tauri::async_runtime::spawn_blocking(move || pc::tile(&ids, mon)).await.map_err(|e| e.to_string())??;
            Ok("Side by side.".into())
        }
        Cmd::Type(t) => {
            tokio::time::sleep(Duration::from_millis(300)).await;
            pc::type_text(&t)?;
            Ok(String::new())
        }
        Cmd::Keys(k) => {
            pc::press_keys(&k)?;
            Ok(String::new())
        }
        Cmd::Click { button, double } => {
            pc::mouse_click(&button, double)?;
            Ok(String::new())
        }
        Cmd::Scroll(n) => {
            pc::scroll(n)?;
            Ok(String::new())
        }
        Cmd::Shell(cmd) => {
            // never straight from voice: show it, you press Run
            open_tab(app, "command");
            let _ = app.emit("confirm", Confirm { kind: "shell".into(), risk: pc::risk(&cmd).into(), label: "Run this in PowerShell?".into(), value: cmd });
            Ok("It's on screen. Press Run if it looks right.".into())
        }
        Cmd::Kill(name) => {
            open_tab(app, "command");
            let _ = app.emit("confirm", Confirm { kind: "kill".into(), risk: "caution".into(), label: format!("End every {name} process? Unsaved work in it will be lost."), value: name });
            Ok("Confirm on screen and I'll end it.".into())
        }
        Cmd::Hogs => {
            let p = tauri::async_runtime::spawn_blocking(|| pc::processes(5)).await.map_err(|e| e.to_string())?;
            let _ = app.emit("show-processes", ());
            if !quiet {
                open_tab(app, "command");
            }
            let top: Vec<String> = p.iter().take(3).map(|p| format!("{} at {:.0} percent CPU and {:.1} gigabytes", p.name, p.cpu, p.mem_mb / 1024.0)).collect();
            Ok(format!("The heaviest are {}.", top.join(", ")))
        }
        Cmd::Diagnose { emergency } => {
            if !quiet {
                open_tab(app, "command");
            }
            let found = health(app).await;
            let _ = app.emit("health", &found);
            let bad: Vec<&pc::Finding> = found.iter().filter(|f| f.level == "bad").collect();
            let warn: Vec<&pc::Finding> = found.iter().filter(|f| f.level == "warn").collect();
            if emergency {
                brain::notify(app, "Emergency mode", &format!("{} problems, {} warnings", bad.len(), warn.len()), if bad.is_empty() { "warn" } else { "bad" });
            }
            Ok(if bad.is_empty() && warn.is_empty() {
                "Everything looks healthy.".into()
            } else if bad.is_empty() {
                format!("Nothing serious. {} to keep an eye on: {}.", warn.len(), warn.iter().map(|f| f.title.as_str()).collect::<Vec<_>>().join("; "))
            } else {
                format!("I found {} problem{}: {}. Fixes are on screen.", bad.len(), if bad.len() == 1 { "" } else { "s" }, bad.iter().map(|f| f.title.as_str()).collect::<Vec<_>>().join("; "))
            })
        }
        Cmd::Protocol(name) => {
            let b = store.get();
            let p = find_protocol(&name, &b.protocols).ok_or(format!("I don't have a {name} protocol. You can make one in the Command tab."))?.clone();
            let app2 = app.clone();
            spawn_protocol(app2, p);
            Ok(format!("{} engaged.", name_cap(&name)))
        }
        Cmd::Remember(text) => {
            let proj = brain::project_in(&store.get(), &text).unwrap_or_default();
            let kind = brain::note_kind(&text);
            store.update(|b| brain::put(b, "note", json!({ "text": text, "kind": kind, "project": proj })))?;
            let _ = app.emit("brain-changed", ());
            Ok(match kind {
                "decision" => "Decision logged.",
                "idea" => "Idea saved.",
                "invention" => "Invention noted.",
                _ => "I'll remember that.",
            }
            .into())
        }
        Cmd::Recall(q) => {
            let r = brain::recall(&store.get(), &q, 4);
            if r.is_empty() {
                return Ok(format!("I don't have anything saved about {q} yet."));
            }
            Ok(r.join(". "))
        }
        Cmd::NewProject(name) => {
            let name = name_cap(&name);
            store.update(|b| brain::put(b, "project", json!({ "name": name, "status": "active", "kind": "other" })))?;
            let _ = app.emit("brain-changed", ());
            Ok(format!("Project {name} created."))
        }
        Cmd::NewMission(goal) => {
            open_tab(app, "command");
            let _ = app.emit("mission-plan", goal.clone());
            Ok("Planning the mission. The objectives will appear in Mission Control.".into())
        }
        Cmd::Mind { mode, prompt } => {
            open_tab(app, "minds");
            let _ = app.emit("mind-open", json!({ "mode": mode, "prompt": prompt }));
            Ok(match mode.as_str() {
                "research" => "Researching. The report will build on screen.",
                "debate" => "Very well, let me argue the other side.",
                "decide" => "Weighing the options.",
                _ => "On it. Watch the screen.",
            }
            .into())
        }
        Cmd::Cad(p) => {
            open_tab(app, "workshop");
            let _ = app.emit("workshop", json!({ "action": "cad", "prompt": p }));
            Ok("Modelling it in the workshop.".into())
        }
        Cmd::Diagram(p) => {
            open_tab(app, "workshop");
            let _ = app.emit("workshop", json!({ "action": "diagram", "prompt": p }));
            Ok("Drawing it up.".into())
        }
        Cmd::Camera(q) => {
            open_tab(app, "vision");
            let _ = app.emit("vision-ask", json!({ "source": "camera", "question": q }));
            Ok("Let me look.".into())
        }
        Cmd::ReadScreen => {
            open_tab(app, "vision");
            let _ = app.emit("vision-ask", json!({ "source": "screen", "task": "read" }));
            Ok("Reading it.".into())
        }
        Cmd::Schedule { at, days, once, command } => {
            let name = name_cap(&command);
            store.update(|b| brain::put(b, "job", json!({ "name": name, "command": command, "at": at, "days": days, "once": once, "enabled": true })))?;
            let _ = app.emit("brain-changed", ());
            let when = if once { format!("at {at}") } else if days.is_empty() { format!("every day at {at}") } else if days == vec![1, 2, 3, 4, 5] { format!("every weekday at {at}") } else { format!("at {at} on set days") };
            Ok(format!("Scheduled: {command}, {when}."))
        }
        Cmd::WhoAmI => {
            let b = store.get();
            if b.voiceprint.is_empty() {
                return Ok("I haven't learned your voice yet. Set it up in the Command tab under Voice ID.".into());
            }
            Ok(match crate::voiceid::last() {
                Some(v) if v.who == "you" => format!("Yes, that's you. Match {:.0} percent.", v.score * 100.0),
                Some(v) if v.who == "typed" => "You typed that, so I can't tell.".into(),
                Some(v) => format!("That didn't sound like you. Match {:.0} percent.", v.score * 100.0),
                None => "Say something first.".into(),
            })
        }
    }
}

fn name_cap(s: &str) -> String {
    s.split(' ').map(|w| {
        let mut c = w.chars();
        c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
    }).collect::<Vec<_>>().join(" ")
}

/// Run a sentence without a spoken reply (protocol steps and scheduled tasks).
/// (Boxed because protocols can run commands that start protocols.)
pub fn run_quiet<'a>(app: &'a AppHandle, text: &'a str) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<String, String>> + Send + 'a>> {
    Box::pin(async move {
        if let Some(c) = parse(text) {
            return execute(app, c, true).await;
        }
        if let Some(it) = crate::intent::parse(text) {
            return crate::run_intent(&it);
        }
        if let Some(c) = crate::system::parse_control(text) {
            return crate::system::run_control(c).map(String::from);
        }
        // everything else (timers, status, chat…) goes through the normal assistant
        crate::assistant::handle(app, text.to_string());
        Ok(String::new())
    })
}

pub fn spawn_protocol(app: AppHandle, p: brain::Protocol) {
    let fut: std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> = Box::pin(async move { run_protocol(&app, p).await });
    tauri::async_runtime::spawn(fut);
}

pub async fn run_protocol(app: &AppHandle, p: brain::Protocol) {
    let agent = brain::agent_start(app, "protocol", &p.name);
    brain::notify(app, &p.name, "Engaged", "good");
    let n = p.steps.len().max(1);
    let mut failed = 0;
    for (i, s) in p.steps.iter().enumerate() {
        brain::agent_update(app, &agent, i as f32 / n as f32, &format!("{} {}", s.kind, s.value));
        let r = match s.kind.as_str() {
            "wait" => {
                let secs: f64 = s.value.trim().parse().unwrap_or(1.0);
                tokio::time::sleep(Duration::from_millis((secs.clamp(0.0, 600.0) * 1000.0) as u64)).await;
                Ok(String::new())
            }
            "open" => crate::launch_target(s.value.clone()).map(|_| String::new()),
            "keys" => pc::press_keys(&s.value).map(|_| String::new()),
            "shell" => {
                // shell steps always ask, even inside a protocol
                open_tab(app, "command");
                let _ = app.emit("confirm", Confirm { kind: "shell".into(), risk: pc::risk(&s.value).into(), label: format!("{} wants to run:", p.name), value: s.value.clone() });
                Ok(String::new())
            }
            _ => run_quiet(app, &s.value).await,
        };
        if let Err(e) = r {
            failed += 1;
            log(format!("protocol {}: step {} failed: {e}", p.name, i + 1));
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let pid = p.id.clone();
    app.state::<Store>().update(|b| {
        if let Some(x) = b.protocols.iter_mut().find(|x| x.id == pid) {
            x.last_run = now_ms();
        }
    });
    brain::agent_end(app, &agent, failed == 0, &if failed == 0 { "All steps done".to_string() } else { format!("{failed} step(s) didn't work") });
    if failed > 0 {
        brain::notify(app, &p.name, &format!("{failed} step(s) didn't work — check the protocol in the Command tab."), "warn");
    }
}

/// Full health check: the local rules plus an internet and Ollama check.
pub async fn health(app: &AppHandle) -> Vec<pc::Finding> {
    let agent = brain::agent_start(app, "diagnostics", "Health check");
    let mut h = tauri::async_runtime::spawn_blocking(pc::health_now).await.unwrap_or_default();
    let c = reqwest::Client::builder().timeout(Duration::from_secs(5)).build().unwrap_or_default();
    h.online = Some(c.get("http://www.msftconnecttest.com/connecttest.txt").send().await.map(|r| r.status().is_success()).unwrap_or(false));
    h.ollama = crate::assistant::ollama_status().await.running;
    let f = pc::judge(&h);
    let bad = f.iter().filter(|x| x.level == "bad").count();
    brain::agent_end(app, &agent, true, &format!("{bad} problem(s)"));
    f
}

/// Apply one of the suggested fixes (the window asked you first when `confirm` was set).
pub async fn fix(app: &AppHandle, action: &str) -> Result<String, String> {
    if let Some(url) = action.strip_prefix("open:") {
        crate::launch_target(url.to_string())?;
        return Ok("Opened.".into());
    }
    if let Some(name) = action.strip_prefix("kill:") {
        let n = tauri::async_runtime::spawn_blocking({
            let name = name.to_string();
            move || pc::kill(&name)
        })
        .await
        .map_err(|e| e.to_string())??;
        return Ok(format!("Ended {n} process{}.", if n == 1 { "" } else { "es" }));
    }
    match action {
        "clean_temp" => {
            let agent = brain::agent_start(app, "fix", "Cleaning temp files");
            let (bytes, n) = tauri::async_runtime::spawn_blocking(pc::clean_temp).await.map_err(|e| e.to_string())?;
            brain::agent_end(app, &agent, true, "");
            Ok(format!("Removed {n} old files, {:.1} GB freed.", bytes as f64 / 1e9))
        }
        "flush_dns" => {
            let o = tauri::async_runtime::spawn_blocking(|| pc::run_shell("ipconfig /flushdns", None, Duration::from_secs(20))).await.map_err(|e| e.to_string())??;
            Ok(if o.code == 0 { "DNS cache cleared.".into() } else { o.stderr })
        }
        _ => Err("I don't know that fix.".into()),
    }
}

// ───────────────────────── background loop ─────────────────────────

#[derive(Default)]
struct Watch {
    cpu_hot: u32,
    mem_hot: u32,
    last_alert: std::collections::HashMap<&'static str, u64>,
}

fn alert(app: &AppHandle, w: &mut Watch, key: &'static str, title: &str, body: &str, speak: bool) {
    let now = now_ms();
    if now.saturating_sub(*w.last_alert.get(key).unwrap_or(&0)) < 10 * 60_000 {
        return;
    }
    w.last_alert.insert(key, now);
    brain::notify(app, title, body, "bad");
    if speak {
        crate::assistant::announce(app, &format!("Warning. {title}. {body}"));
    }
    log(format!("emergency: {title} — {body}"));
}

pub fn start_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let mut w = Watch::default();
        let mut tick: u64 = 0;
        let mut last_minute = String::new();
        let mut last_ctx = pc::Context::default();
        loop {
            std::thread::sleep(Duration::from_secs(5));
            tick += 1;
            let store = app.state::<Store>();
            let privacy = store.get().privacy;
            let now = now_ms();

            // what you're doing (every 10 s)
            if tick % 2 == 0 && privacy.track_activity {
                let ctx = pc::context_now();
                if ctx.idle_s < 120 && !ctx.app.is_empty() {
                    let mut b = store.data.lock().unwrap();
                    brain::add_activity(&mut b, &ctx.app, &ctx.kind, 10, now);
                }
                if ctx != last_ctx {
                    let _ = app.emit("context", &ctx);
                    last_ctx = ctx;
                }
            }
            if tick % 12 == 0 {
                store.save();
                if privacy.predictions {
                    let hour = chrono::Local::now().format("%H").to_string().parse::<usize>().unwrap_or(0);
                    let p = brain::predict(&store.get(), hour, now, &last_ctx.kind);
                    let _ = app.emit("predictions", p);
                }
            }

            // a build request dropped into Murmur's source folder (only when you switched that on)
            if tick % 2 == 0 {
                let b = store.get();
                if b.dev_auto_build {
                    let dir = crate::dev_dir(&app, None);
                    let req = dir.join(".murmur-build-request");
                    if req.exists() && std::fs::remove_file(&req).is_ok() {
                        let _ = std::fs::remove_file(dir.join("build-result.txt"));
                        match crate::start_build(&dir) {
                            Ok(()) => brain::notify(&app, "Updating Murmur", "Building the new version. Murmur will close and reopen when it's installed.", "info"),
                            Err(e) => brain::notify(&app, "Update failed to start", &e, "warn"),
                        }
                    }
                }
            }

            // approved scheduled tasks (checked each new minute)
            let lt = chrono::Local::now();
            let hhmm = lt.format("%H:%M").to_string();
            if hhmm != last_minute {
                last_minute = hhmm.clone();
                let weekday = lt.format("%w").to_string().parse::<u8>().unwrap_or(0);
                let jobs: Vec<brain::Job> = store.get().schedule.into_iter().filter(|j| brain::due(j, &hhmm, weekday, now)).collect();
                for j in jobs {
                    store.update(|b| {
                        if let Some(x) = b.schedule.iter_mut().find(|x| x.id == j.id) {
                            x.last_run = now;
                            if x.once {
                                x.enabled = false;
                            }
                        }
                    });
                    brain::notify(&app, "Scheduled task", &j.name, "info");
                    let app2 = app.clone();
                    let cmd = j.command.clone();
                    tauri::async_runtime::spawn(async move {
                        let agent = brain::agent_start(&app2, "schedule", &cmd);
                        let r = run_quiet(&app2, &cmd).await;
                        brain::agent_end(&app2, &agent, r.is_ok(), &r.err().unwrap_or_default());
                    });
                    let _ = app.emit("brain-changed", ());
                }
            }

            // emergency watch (every 15 s)
            if tick % 3 == 0 && privacy.emergency_alerts {
                let s = app.state::<crate::sysmon::Monitor>().sample();
                w.cpu_hot = if s.cpu > 95.0 { w.cpu_hot + 1 } else { 0 };
                let mem = if s.mem_total_gb > 0.0 { s.mem_used_gb / s.mem_total_gb * 100.0 } else { 0.0 };
                w.mem_hot = if mem > 94.0 { w.mem_hot + 1 } else { 0 };
                if w.cpu_hot == 8 {
                    alert(&app, &mut w, "cpu", "Processor overloaded", "It's been above 95 percent for two minutes. Say diagnose for details.", true);
                }
                if w.mem_hot == 4 {
                    alert(&app, &mut w, "mem", "Memory almost full", "Programs may freeze. Say what's using my memory.", true);
                }
                if tick % 60 == 0 && s.disk_total_gb > 0.0 && (s.disk_total_gb - s.disk_used_gb) / s.disk_total_gb < 0.03 {
                    alert(&app, &mut w, "disk", "Disk nearly full", "Less than 3 percent space left.", true);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(s: &str) -> Option<Cmd> {
        parse(s)
    }

    #[test]
    fn windows_and_input() {
        assert_eq!(p("snap chrome to the left"), Some(Cmd::Place { window: "chrome".into(), place: "left".into() }));
        assert_eq!(p("Move Spotify to monitor 2"), Some(Cmd::Place { window: "spotify".into(), place: "monitor 2".into() }));
        assert_eq!(p("put vs code on the right side"), Some(Cmd::Place { window: "vs code".into(), place: "right".into() }));
        assert_eq!(p("move discord to the other screen"), Some(Cmd::Place { window: "discord".into(), place: "monitor 2".into() }));
        assert_eq!(p("snap code left"), Some(Cmd::Place { window: "code".into(), place: "left".into() }));
        assert_eq!(p("maximize chrome"), Some(Cmd::Place { window: "chrome".into(), place: "max".into() }));
        assert_eq!(p("tile code and chrome"), Some(Cmd::Tile(vec!["code".into(), "chrome".into()])));
        assert_eq!(p("press control plus c"), Some(Cmd::Keys("control+c".into())));
        assert_eq!(p("Type Hello World."), Some(Cmd::Type("Hello World".into())));
        assert_eq!(p("scroll down"), Some(Cmd::Scroll(5)));
        assert_eq!(p("show desktop"), Some(Cmd::ShowDesktop));
        assert_eq!(p("move on"), None);
    }

    #[test]
    fn terminal_programs_health() {
        assert_eq!(p("run command Get-Process | Sort-Object CPU"), Some(Cmd::Shell("Get-Process | Sort-Object CPU".into())));
        assert_eq!(p("kill chrome"), Some(Cmd::Kill("chrome".into())));
        assert_eq!(p("what's using my memory"), Some(Cmd::Hogs));
        assert_eq!(p("why is my pc slow?"), Some(Cmd::Diagnose { emergency: false }));
        assert_eq!(p("emergency mode"), Some(Cmd::Diagnose { emergency: true }));
    }

    #[test]
    fn protocols_and_schedule() {
        assert_eq!(p("activate stark protocol"), Some(Cmd::Protocol("stark protocol".into())));
        assert_eq!(p("engage the focus protocol"), Some(Cmd::Protocol("focus protocol".into())));
        assert_eq!(p("Stark protocol"), Some(Cmd::Protocol("stark protocol".into())));
        let ps = brain::default_protocols();
        assert_eq!(find_protocol("stark protocol", &ps).unwrap().name, "Stark Protocol");
        assert_eq!(find_protocol("night", &ps).unwrap().name, "Night Protocol");
        assert_eq!(protocol_phrase("Suit up!", &ps).unwrap().name, "Stark Protocol");
        assert!(find_protocol("banana", &ps).is_none());
        assert_eq!(p("every weekday at 7:30 run focus protocol"), Some(Cmd::Schedule { at: "07:30".into(), days: vec![1, 2, 3, 4, 5], once: false, command: "run focus protocol".into() }));
        assert_eq!(p("at 9 pm night protocol"), Some(Cmd::Schedule { at: "21:00".into(), days: vec![], once: true, command: "run night protocol".into() }));
        assert_eq!(parse_time("12 am"), Some("00:00".into()));
        assert_eq!(parse_time("25:00"), None);
    }

    #[test]
    fn memory_minds_workshop_vision() {
        assert_eq!(p("Remember that I decided to use PETG for the drone frame"), Some(Cmd::Remember("I decided to use PETG for the drone frame".into())));
        assert_eq!(p("what did I decide about the drone frame?"), Some(Cmd::Recall("the drone frame".into())));
        assert_eq!(p("new project called robot arm"), Some(Cmd::NewProject("robot arm".into())));
        assert_eq!(p("research solid state batteries"), Some(Cmd::Mind { mode: "research".into(), prompt: "solid state batteries".into() }));
        assert_eq!(p("should I use Rust or Go for the server"), Some(Cmd::Mind { mode: "decide".into(), prompt: "Should I use Rust or Go for the server?".into() }));
        assert_eq!(p("should i go to bed"), None);
        assert_eq!(p("challenge my idea of selling the app for 5 dollars"), Some(Cmd::Mind { mode: "debate".into(), prompt: "of selling the app for 5 dollars".into() }));
        assert_eq!(p("best material for a drone arm"), Some(Cmd::Mind { mode: "materials".into(), prompt: "a drone arm".into() }));
        assert_eq!(p("make a 3d model of a phone stand"), Some(Cmd::Cad("a phone stand".into())));
        assert_eq!(p("draw a schematic for a plant watering system"), Some(Cmd::Diagram("a plant watering system".into())));
        assert_eq!(p("what am I holding?"), Some(Cmd::Camera("what am i holding".into())));
        assert_eq!(p("what's inside this controller"), Some(Cmd::Camera("what's inside this".into())));
        assert_eq!(p("open the workshop"), Some(Cmd::Tab("workshop".into())));
        assert_eq!(p("open mission control"), Some(Cmd::Tab("command".into())));
        assert_eq!(p("open spotify"), None);
        assert_eq!(p("what's the weather"), None);
    }
}
