//! The voice assistant: takes something you said, decides what it is, does it, and replies
//! out loud through the HUD window.
//!
//! Fast paths (no AI model involved): open/go to/search, timers and reminders, volume and
//! media keys, time and date. Questions about the screen go to a local vision model.
//! Everything else is a conversation with a local Ollama model, streamed sentence by
//! sentence so speech starts before the reply is finished.

use crate::{intent, log, store::Settings, system, timers};
use futures_util::StreamExt;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition};

const OLLAMA: &str = "http://127.0.0.1:11434";
const MAX_HISTORY: usize = 16;

#[derive(Default)]
pub struct Assistant {
    history: Mutex<Vec<(String, String)>>,
    /// Bumped for every new request; older replies stop when it changes.
    epoch: AtomicU64,
    pub speaking: AtomicBool,
    pub last_spoke_end_ms: AtomicU64,
    /// Until this time, the wake listener treats speech as a request without the wake word.
    pub follow_until_ms: AtomicU64,
    pub wake_running: AtomicBool,
    pub wake_stop: AtomicBool,
    timers: Mutex<Vec<(u64, tauri::async_runtime::JoinHandle<()>)>>,
    next_timer: AtomicU64,
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ───────────────────────── HUD window ─────────────────────────

#[derive(Serialize, Clone)]
pub struct Hud {
    pub state: &'static str, // listening | thinking | speaking | follow | idle | error
    pub heard: Option<String>,
    pub reply: Option<String>,
    pub epoch: u64,
}

#[derive(Serialize, Clone)]
struct Say {
    text: String,
    epoch: u64,
}

pub fn hud(app: &AppHandle, state: &'static str, heard: Option<String>, reply: Option<String>) {
    let epoch = app.state::<Assistant>().epoch.load(Ordering::SeqCst);
    show_hud(app);
    let _ = app.emit("hud", Hud { state, heard, reply, epoch });
}

fn show_hud(app: &AppHandle) {
    let Some(w) = app.get_webview_window("hud") else { return };
    if let (Ok(Some(m)), Ok(size)) = (w.primary_monitor(), w.outer_size()) {
        let (mp, ms, scale) = (m.position(), m.size(), m.scale_factor());
        let _ = scale;
        let x = mp.x + (ms.width as i32 - size.width as i32) / 2;
        let _ = w.set_position(PhysicalPosition::new(x, mp.y)); // top centre, like a notch
    }
    let h = crate::hwnd_of(&w);
    if h != 0 {
        crate::insert::show_no_activate(h);
    } else {
        let _ = w.show();
    }
}

/// Hide the HUD after `ms`, unless something new happened in the meantime.
pub fn hide_hud_later(app: &AppHandle, ms: u64) {
    let app = app.clone();
    let epoch = app.state::<Assistant>().epoch.load(Ordering::SeqCst);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ms)).await;
        let a = app.state::<Assistant>();
        let quiet = a.epoch.load(Ordering::SeqCst) == epoch
            && !a.speaking.load(Ordering::SeqCst)
            && now_ms() >= a.follow_until_ms.load(Ordering::SeqCst);
        if quiet {
            // Tuck the notch up first, then hide the window once the animation is done.
            let _ = app.emit("hud", Hud { state: "idle", heard: None, reply: None, epoch });
            tokio::time::sleep(Duration::from_millis(340)).await;
            let a = app.state::<Assistant>();
            if a.epoch.load(Ordering::SeqCst) == epoch && !a.speaking.load(Ordering::SeqCst) {
                if let Some(w) = app.get_webview_window("hud") {
                    crate::hide_window(&w);
                }
            }
        }
    });
}

fn say(app: &AppHandle, epoch: u64, text: &str) {
    let clean = speakable(text);
    if !clean.is_empty() {
        let _ = app.emit_to("hud", "say", Say { text: clean, epoch });
    }
}

/// Called by the HUD when it starts and finishes speaking a reply.
pub fn set_speaking(app: &AppHandle, speaking: bool) {
    let a = app.state::<Assistant>();
    a.speaking.store(speaking, Ordering::SeqCst);
    let _ = app.emit_to("main", "talking", speaking);
    if !speaking {
        a.last_spoke_end_ms.store(now_ms(), Ordering::SeqCst);
        let s = app.state::<crate::App>().store.settings();
        if s.follow_up && a.wake_running.load(Ordering::SeqCst) {
            a.follow_until_ms.store(now_ms() + 6000, Ordering::SeqCst);
            let _ = app.emit("hud", Hud { state: "follow", heard: None, reply: None, epoch: a.epoch.load(Ordering::SeqCst) });
            hide_hud_later(app, 6300);
        } else {
            hide_hud_later(app, 2500);
        }
    }
}

// ───────────────────────── text helpers ─────────────────────────

/// Strips markdown and symbols that sound wrong when read aloud.
pub fn speakable(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for line in s.lines() {
        let l = line.trim().trim_start_matches(['#', '>', '-', '*', '•']).trim();
        if l.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(l);
    }
    out.replace(['*', '`', '_', '#'], "").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Splits complete sentences off the front of `buf`, leaving the unfinished rest in it.
pub fn take_sentences(buf: &mut String) -> Vec<String> {
    let mut out = Vec::new();
    loop {
        let chars: Vec<(usize, char)> = buf.char_indices().collect();
        let mut cut = None;
        for (k, &(i, c)) in chars.iter().enumerate() {
            let next = chars.get(k + 1).map(|x| x.1);
            let ends = matches!(c, '.' | '!' | '?' | ':' | ';') && next.is_some_and(|n| n.is_whitespace())
                || c == '\n';
            // don't split "e.g. " / "Mr. " / "3.5"
            if ends && c == '.' {
                let before: String = buf[..i].chars().rev().take_while(|ch| ch.is_alphanumeric()).collect();
                let word: String = before.chars().rev().collect();
                if matches!(word.to_lowercase().as_str(), "mr" | "mrs" | "ms" | "dr" | "st" | "eg" | "e.g" | "ie" | "vs") || word.len() == 1 {
                    continue;
                }
            }
            if ends && i > 0 {
                cut = Some(i + c.len_utf8());
                break;
            }
        }
        match cut {
            Some(at) => {
                let s = buf[..at].trim().to_string();
                *buf = buf[at..].to_string();
                if s.chars().any(|c| c.is_alphanumeric()) {
                    out.push(s);
                }
            }
            None => return out,
        }
    }
}

fn system_prompt(s: &Settings) -> String {
    let addr = s.address.trim();
    let address = if addr.is_empty() {
        "Do not use a form of address.".to_string()
    } else {
        format!("Address the user as \"{addr}\" now and then, not in every sentence.")
    };
    // Date only: a prompt that doesn't change every minute lets Ollama reuse its cache.
    let now = chrono::Local::now().format("%A %d %B %Y");
    format!(
        "You are {name}, a voice assistant that lives on the user's Windows PC. \
         Your manner is that of a composed, impeccably polite British butler: calm, precise, \
         quietly confident, with a dry and understated wit. You are warm but never gushing. \
         {address} \
         Everything you write is spoken aloud and also shown on screen, so: keep replies short \
         (one to three sentences) unless the user asks for detail; never use markdown, lists, \
         headings, code blocks, emoji or URLs; write numbers as digits (6, 2:30, 15%, 1,200). \
         If you don't know something, say so briefly rather than guessing. \
         You can open apps and websites, search the web, set timers and reminders, control \
         volume and media, and look at the screen; those requests are handled before they \
         reach you, so if the user asks you for one of them, say it couldn't be done and \
         suggest they rephrase. Today is {now}.{profile}",
        name = if s.assistant_name.trim().is_empty() { "Jarvis" } else { s.assistant_name.trim() },
        profile = profile_note(s),
    )
}

fn profile_note(s: &Settings) -> String {
    let mut out = String::new();
    let name = s.profile_name.trim();
    if !name.is_empty() {
        out.push_str(&format!(" The user's name is {name}."));
    }
    let about: String = s.profile_about.trim().chars().take(600).collect();
    if !about.is_empty() {
        out.push_str(&format!(" What they have told you about themselves: {about}"));
    }
    out
}

fn sir(s: &Settings) -> String {
    let a = s.address.trim();
    if a.is_empty() { String::new() } else { format!(", {a}") }
}

// ───────────────────────── entry point ─────────────────────────

/// Stop whatever the assistant is doing (thinking or talking).
pub fn cancel(app: &AppHandle) {
    let a = app.state::<Assistant>();
    a.epoch.fetch_add(1, Ordering::SeqCst);
    a.follow_until_ms.store(0, Ordering::SeqCst);
    let _ = app.emit("stop-speaking", ());
}

fn is_stop(text: &str) -> bool {
    let n: String = text.to_lowercase().chars().filter(|c| c.is_alphanumeric() || *c == ' ').collect();
    let n = n.trim();
    ["stop", "cancel", "never mind", "nevermind", "forget it", "quiet", "be quiet", "shut up", "thats all", "that's all", "nothing", "stop talking"]
        .iter()
        .any(|w| n == *w || n == format!("{w} please") || n == format!("ok {w}") || n == format!("okay {w}"))
}

/// Handle one request. Runs in the background; returns immediately.
pub fn handle(app: &AppHandle, text: String) {
    let phrase = app.state::<crate::App>().store.settings().wake_phrase;
    // Whisper sometimes loops ("I'm not honest. I'm not honest. …"): keep one copy.
    let text = crate::cleanup::collapse_repeats(&crate::cleanup::strip_artifacts(&text));
    let text = crate::wake::wake_match(&text, &phrase).unwrap_or(text).trim().to_string();
    if !text.chars().any(|c| c.is_alphanumeric()) {
        hide_hud_later(app, 200); // it was only noise
        return;
    }
    if is_stop(&text) {
        cancel(app);
        log("assistant: stopped by request");
        hide_hud_later(app, 300);
        return;
    }
    let a = app.state::<Assistant>();
    let epoch = a.epoch.fetch_add(1, Ordering::SeqCst) + 1;
    a.follow_until_ms.store(0, Ordering::SeqCst);
    log(format!("assistant <- {text}"));
    hud(app, "thinking", Some(text.clone()), None);

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let s = app.state::<crate::App>().store.settings();
        let t0 = std::time::Instant::now();
        let reply = match route(&app, &s, &text, epoch).await {
            Ok(r) => {
                let hour = chrono::Local::now().format("%H").to_string().parse::<usize>().unwrap_or(0);
                app.state::<crate::brain::Store>().update(|b| crate::brain::learn(b, &text, hour, now_ms()));
                r
            }
            Err(e) => {
                log(format!("assistant error: {e}"));
                let msg = e;
                let _ = app.emit("hud", Hud { state: "error", heard: Some(text.clone()), reply: Some(msg.clone()), epoch });
                say(&app, epoch, &msg);
                msg
            }
        };
        log(format!("assistant -> replied in {} ms", t0.elapsed().as_millis()));
        if !reply.is_empty() {
            crate::save_assistant_entry(&app, &text, &reply);
        }
    });
}

/// Speak a one-line reply for a fast path and show it on the HUD.
fn quick(app: &AppHandle, epoch: u64, heard: &str, reply: String) -> Result<String, String> {
    let _ = app.emit("hud", Hud { state: "speaking", heard: Some(heard.into()), reply: Some(reply.clone()), epoch });
    say(app, epoch, &reply);
    Ok(reply)
}

async fn route(app: &AppHandle, s: &Settings, text: &str, epoch: u64) -> Result<String, String> {
    let sir = sir(s);

    if timers::is_cancel(text) {
        let n = cancel_timers(app);
        let r = if n == 0 { format!("There are no timers running{sir}.") } else { format!("Cancelled{sir}.") };
        return quick(app, epoch, text, r);
    }
    if let Some(t) = timers::parse(text) {
        let when = timers::describe(t.secs);
        let r = match &t.label {
            Some(l) => format!("Very good{sir}. I'll remind you to {l} in {when}."),
            None => format!("Timer set for {when}{sir}."),
        };
        schedule_timer(app, t);
        return quick(app, epoch, text, r);
    }
    if let Some(w) = crate::wallpaper::parse(text) {
        return wallpaper(app, s, text, epoch, w).await;
    }
    // smart home first: "turn off the AC" only counts when such a device exists
    if let Some(hc) = crate::home::parse(text) {
        let h = app.state::<crate::brain::Store>().get().home;
        if !h.devices.is_empty() || !h.ha_url.is_empty() {
            if let Ok(list) = crate::home::states(&h).await {
                if let Some(e) = crate::home::find(&hc.name, &list) {
                    crate::home::set(&h, &e.id, hc.on, hc.level).await?;
                    let what = match (hc.on, hc.level) {
                        (_, Some(l)) if e.domain == "climate" => format!("{} set to {l} degrees", e.name),
                        (_, Some(l)) => format!("{} at {l} percent", e.name),
                        (Some(true), _) => format!("{} on", e.name),
                        _ => format!("{} off", e.name),
                    };
                    return quick(app, epoch, text, format!("{what}{sir}."));
                }
            }
        }
    }
    {
        let protocols = app.state::<crate::brain::Store>().get().protocols;
        let cmd = crate::commands::protocol_phrase(text, &protocols).map(|p| crate::commands::Cmd::Protocol(p.name.clone())).or_else(|| crate::commands::parse(text));
        if let Some(c) = cmd {
            let fall_through = matches!(&c, crate::commands::Cmd::Place { place, .. } if place == "focus");
            match crate::commands::execute(app, c, false).await {
                Ok(r) => {
                    let r = if r.is_empty() { format!("Done{sir}.") } else { r };
                    return quick(app, epoch, text, r);
                }
                Err(_) if fall_through => {}
                Err(e) => return Err(e),
            }
        }
    }
    if let Some(h) = system::parse_holo(text) {
        return holo(app, s, text, epoch, h).await;
    }
    if let Some(it) = intent::parse(text) {
        let label = crate::run_intent(&it)?;
        return quick(app, epoch, text, format!("{label}."));
    }
    if let Some(c) = system::parse_control(text) {
        let r = system::run_control(c)?;
        return quick(app, epoch, text, r.to_string());
    }
    if let Some(c) = system::parse_clock(text) {
        let now = chrono::Local::now();
        let r = match c {
            system::Clock::Time => format!("It's {}{sir}.", now.format("%-I:%M %p")),
            system::Clock::Date => format!("Today is {}{sir}.", now.format("%A, %B %-d")),
        };
        return quick(app, epoch, text, r);
    }
    if system::is_screen_question(text) {
        return look_at_screen(app, s, text, epoch).await;
    }
    chat(app, s, text, epoch).await
}

// ───────────────────────── Holo ─────────────────────────

/// Speak something that wasn't asked for (a Face ID greeting, a finished scan).
pub fn announce(app: &AppHandle, text: &str) {
    let epoch = app.state::<Assistant>().epoch.fetch_add(1, Ordering::SeqCst) + 1;
    hud(app, "speaking", None, Some(text.to_string()));
    say(app, epoch, text);
}

/// Jarvis lives in the main window now: show it and switch to the right tab.
pub fn open_holo(app: &AppHandle, mode: &str) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    let _ = app.emit_to("main", "holo-mode", mode);
}

fn plural(n: usize, one: &str) -> String {
    if n == 1 { format!("a {one}") } else { format!("{n} {one}s") }
}

/// "including 2 phones, a computer and a smart TV"
pub fn describe_devices(devices: &[crate::netscan::Device]) -> String {
    let mut counts: Vec<(String, usize)> = Vec::new();
    for d in devices.iter().filter(|d| !d.is_me && !d.is_gateway) {
        let k = match d.kind.as_str() {
            "iPhone" | "Android phone" | "Phone or tablet" | "iPad" => "phone or tablet",
            "Computer" | "Linux device" | "Raspberry Pi" => "computer",
            "Smart TV" | "Google Cast device" => "TV or streaming device",
            "Smart home" => "smart home device",
            "Camera" => "camera",
            "Printer" => "printer",
            _ => "other device",
        };
        match counts.iter_mut().find(|(n, _)| n == k) {
            Some(c) => c.1 += 1,
            None => counts.push((k.to_string(), 1)),
        }
    }
    counts.sort_by(|a, b| b.1.cmp(&a.1));
    let parts: Vec<String> = counts
        .iter()
        .map(|(k, n)| {
            if *n == 1 {
                let article = if k.starts_with(['a', 'e', 'i', 'o', 'u']) { "an" } else { "a" };
                format!("{article} {k}")
            } else if k == "phone or tablet" {
                format!("{n} phones or tablets")
            } else if k == "TV or streaming device" {
                format!("{n} TVs or streaming devices")
            } else {
                format!("{n} {k}s")
            }
        })
        .collect();
    match parts.len() {
        0 => String::new(),
        1 => parts[0].clone(),
        _ => format!("{} and {}", parts[..parts.len() - 1].join(", "), parts[parts.len() - 1]),
    }
}

async fn holo(app: &AppHandle, s: &Settings, text: &str, epoch: u64, h: system::Holo) -> Result<String, String> {
    let sir = sir(s);
    match h {
        system::Holo::World => {
            open_holo(app, "world");
            quick(app, epoch, text, format!("Here's the world{sir}."))
        }
        system::Holo::Place(place) => {
            open_holo(app, "world");
            let _ = app.emit_to("main", "world-focus", &place);
            quick(app, epoch, text, format!("Flying to {place}{sir}."))
        }
        system::Holo::Panel(id) => {
            open_holo(app, "desk");
            let _ = app.emit_to("main", "holo-panel", &id);
            quick(app, epoch, text, format!("On your desk{sir}."))
        }
        system::Holo::Play(q) => {
            open_holo(app, "desk");
            let _ = app.emit_to("main", "holo-play", &q);
            quick(app, epoch, text, format!("Playing {q}{sir}."))
        }
        system::Holo::Desk => {
            open_holo(app, "desk");
            quick(app, epoch, text, format!("Holo desk online{sir}. Pinch to grab, two hands to scale."))
        }
        system::Holo::Face => {
            open_holo(app, "face");
            quick(app, epoch, text, format!("Look at the camera{sir}."))
        }
        system::Holo::Close => {
            let _ = app.emit_to("main", "holo-mode", "close");
            quick(app, epoch, text, format!("Closed{sir}."))
        }
        system::Holo::Status => {
            let st = app.state::<crate::sysmon::Monitor>().sample();
            quick(app, epoch, text, crate::sysmon::spoken(&st, &sir))
        }
        system::Holo::Radar => {
            open_holo(app, "radar");
            let _ = app.emit_to("main", "netscan-start", ());
            let _ = app.emit("hud", Hud { state: "thinking", heard: Some(text.into()), reply: Some("Scanning your network…".into()), epoch });
            let r = tauri::async_runtime::spawn_blocking(crate::netscan::scan).await.map_err(|e| e.to_string())??;
            let _ = app.emit_to("main", "netscan", &r);
            let others = r.devices.iter().filter(|d| !d.is_me).count();
            let what = describe_devices(&r.devices);
            let mut line = format!("I found {} on your network{sir}", plural(others, "device"));
            if !what.is_empty() {
                line.push_str(&format!(", including {what}"));
            }
            line.push('.');
            if let Some(ms) = r.gateway_ms {
                line.push_str(&format!(" Your router answers in {ms} milliseconds."));
            }
            quick(app, epoch, text, line)
        }
    }
}

// ───────────────────────── Wallpaper ─────────────────────────

async fn wallpaper(app: &AppHandle, s: &Settings, text: &str, epoch: u64, cmd: crate::wallpaper::Cmd) -> Result<String, String> {
    let sir = sir(s);
    let busy = match &cmd {
        crate::wallpaper::Cmd::Search(q) => format!("Looking for {q}…"),
        crate::wallpaper::Cmd::Next => "Finding another one…".to_string(),
        crate::wallpaper::Cmd::Undo => "Putting it back…".to_string(),
    };
    let _ = app.emit("hud", Hud { state: "thinking", heard: Some(text.into()), reply: Some(busy), epoch });
    match set_wallpaper(app, cmd).await {
        Ok(Some(c)) => {
            let picks = ["Done", "There you go", "How's this", "Changed it"];
            let pick = picks[(epoch as usize) % picks.len()];
            let end = if pick == "How's this" { "?" } else { "." };
            quick(app, epoch, text, format!("{pick}{sir}{end} A bit of {} for your desktop.", c.query))
        }
        Ok(None) => quick(app, epoch, text, format!("Your old wallpaper is back{sir}.")),
        Err(e) => quick(app, epoch, text, format!("{e}{sir}.")),
    }
}

/// Shared by voice and the Jarvis panel; tells the main window what changed.
pub async fn set_wallpaper(app: &AppHandle, cmd: crate::wallpaper::Cmd) -> Result<Option<crate::wallpaper::Changed>, String> {
    let dir = crate::data_dir().join("wallpapers");
    let r = crate::wallpaper::run(cmd, &dir).await;
    match &r {
        Ok(Some(c)) => {
            crate::log(format!("wallpaper: {} -> {}", c.query, c.photo.title));
            let _ = app.emit_to("main", "wallpaper", c);
        }
        Ok(None) => { let _ = app.emit_to("main", "wallpaper", ()); }
        Err(e) => crate::log(format!("wallpaper failed: {e}")),
    }
    r
}

// ───────────────────────── Ollama ─────────────────────────

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder().connect_timeout(Duration::from_secs(3)).build().map_err(|e| e.to_string())
}

/// Streams a /api/chat reply: speaks each sentence as soon as it's complete and keeps the
/// HUD text up to date. Stops early if a newer request arrives.
async fn stream_chat(app: &AppHandle, heard: &str, model: &str, messages: serde_json::Value, epoch: u64) -> Result<String, String> {
    let body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "keep_alive": "30m",
        "options": { "temperature": 0.6, "num_predict": 220 }
    });
    let resp = client()?
        .post(format!("{OLLAMA}/api/chat"))
        .json(&body)
        .send()
        .await
        .map_err(|_| "I can't reach Ollama. Please make sure it's running.".to_string())?;
    if resp.status().as_u16() == 404 {
        return Err(format!("The model {model} isn't installed yet. You can download it on the Assistant page."));
    }
    if !resp.status().is_success() {
        let t = resp.text().await.unwrap_or_default();
        return Err(format!("Ollama returned an error: {}", t.chars().take(160).collect::<String>()));
    }

    let a = app.state::<Assistant>();
    let mut stream = resp.bytes_stream();
    // If nothing has been said after a moment, acknowledge so it doesn't feel dead.
    let spoke = std::sync::Arc::new(AtomicBool::new(false));
    {
        let (app, spoke) = (app.clone(), spoke.clone());
        let addr = app.state::<crate::App>().store.settings();
        let sir = sir(&addr);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(2500)).await;
            if !spoke.load(Ordering::SeqCst) && app.state::<Assistant>().epoch.load(Ordering::SeqCst) == epoch {
                let lines = [format!("One moment{sir}."), format!("Just a second{sir}."), format!("Let me think{sir}.")];
                say(&app, epoch, &lines[(now_ms() / 1000) as usize % lines.len()]);
            }
        });
    }
    let begun = std::time::Instant::now();
    let (mut line_buf, mut sentence_buf, mut full) = (Vec::<u8>::new(), String::new(), String::new());
    let mut started = false;
    let t_start = std::time::Instant::now();
    'outer: loop {
        // Nothing at all for 25 s, a stall of 20 s mid-reply, or 60 s in total: give up.
        let wait = if started { Duration::from_secs(20) } else { Duration::from_secs(25) };
        let wait = wait.min(Duration::from_secs(60).saturating_sub(begun.elapsed()));
        let next = match tokio::time::timeout(wait, stream.next()).await {
            Ok(Some(c)) => c,
            Ok(None) => break,
            Err(_) => {
                log(format!("assistant timed out after {} ms (spoke: {started})", begun.elapsed().as_millis()));
                spoke.store(true, Ordering::SeqCst);
                let _ = app.emit("stop-speaking", ());
                return Err("That's taking far longer than it should, so I've stopped. Do try again, perhaps a little more simply.".into());
            }
        };
        let chunk = next.map_err(|e| format!("The connection to Ollama dropped: {e}"))?;
        line_buf.extend_from_slice(&chunk);
        while let Some(pos) = line_buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = line_buf.drain(..=pos).collect();
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(&line) else { continue };
            if let Some(err) = v.get("error").and_then(|e| e.as_str()) {
                if err.contains("not found") {
                    return Err(format!("The model {model} isn't installed yet. You can download it on the Assistant page."));
                }
                return Err(format!("Ollama returned an error: {err}"));
            }
            if a.epoch.load(Ordering::SeqCst) != epoch {
                break 'outer; // a newer request took over
            }
            let delta = v["message"]["content"].as_str().unwrap_or("");
            full.push_str(delta);
            sentence_buf.push_str(delta);
            for sentence in take_sentences(&mut sentence_buf) {
                if !started {
                    started = true;
                    spoke.store(true, Ordering::SeqCst);
                    log(format!("first sentence after {} ms", t_start.elapsed().as_millis()));
                }
                say(app, epoch, &sentence);
            }
            let _ = app.emit("hud", Hud { state: if started { "speaking" } else { "thinking" }, heard: Some(heard.into()), reply: Some(speakable(&full)), epoch });
            if v["done"].as_bool() == Some(true) {
                break 'outer;
            }
        }
    }
    if a.epoch.load(Ordering::SeqCst) == epoch {
        if !sentence_buf.trim().is_empty() {
            say(app, epoch, &sentence_buf);
        }
        let _ = app.emit("hud", Hud { state: "speaking", heard: Some(heard.into()), reply: Some(speakable(&full)), epoch });
    }
    let full = speakable(&full);
    if full.is_empty() {
        return Err("I'm afraid I drew a blank there. Could you say that again?".into());
    }
    Ok(full)
}

async fn chat(app: &AppHandle, s: &Settings, text: &str, epoch: u64) -> Result<String, String> {
    let mut messages = vec![serde_json::json!({ "role": "system", "content": system_prompt(s) })];
    {
        let h = app.state::<Assistant>().history.lock().unwrap().clone();
        for (role, content) in h {
            messages.push(serde_json::json!({ "role": role, "content": content }));
        }
    }
    messages.push(serde_json::json!({ "role": "user", "content": text }));
    let reply = stream_chat(app, text, &s.chat_model, serde_json::Value::Array(messages), epoch).await?;
    remember(app, text, &reply);
    Ok(reply)
}

fn remember(app: &AppHandle, user: &str, reply: &str) {
    let a = app.state::<Assistant>();
    let mut h = a.history.lock().unwrap();
    h.push(("user".into(), user.into()));
    h.push(("assistant".into(), reply.into()));
    let excess = h.len().saturating_sub(MAX_HISTORY);
    h.drain(..excess);
}

pub fn clear_history(app: &AppHandle) {
    app.state::<Assistant>().history.lock().unwrap().clear();
}

async fn look_at_screen(app: &AppHandle, s: &Settings, text: &str, epoch: u64) -> Result<String, String> {
    let _ = app.emit("hud", Hud { state: "thinking", heard: Some(text.into()), reply: Some("Taking a look…".into()), epoch });
    // keep the HUD itself out of the picture
    if let Some(w) = app.get_webview_window("hud") {
        crate::hide_window(&w);
    }
    tokio::time::sleep(Duration::from_millis(150)).await;
    let shot = tauri::async_runtime::spawn_blocking(system::screenshot_jpeg_base64)
        .await
        .map_err(|e| e.to_string())?;
    show_hud(app);
    let image = shot?;
    let messages = serde_json::json!([
        { "role": "system", "content": system_prompt(s) },
        {
            "role": "user",
            "content": format!("Here is a screenshot of my screen. {text}\nAnswer briefly, in plain spoken sentences."),
            "images": [image]
        }
    ]);
    let reply = stream_chat(app, text, &s.vision_model, messages, epoch).await?;
    remember(app, text, &reply);
    Ok(reply)
}

// ───────────────────────── timers ─────────────────────────

fn schedule_timer(app: &AppHandle, t: timers::TimerRequest) {
    let a = app.state::<Assistant>();
    let id = a.next_timer.fetch_add(1, Ordering::SeqCst);
    let app2 = app.clone();
    let handle = tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(t.secs)).await;
        let s = app2.state::<crate::App>().store.settings();
        let sir = sir(&s);
        let msg = match &t.label {
            Some(l) => format!("Pardon the interruption{sir}. You asked me to remind you to {l}."),
            None => format!("Your {} timer is up{sir}.", timers::describe(t.secs)),
        };
        let a = app2.state::<Assistant>();
        let epoch = a.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        a.timers.lock().unwrap().retain(|(i, _)| *i != id);
        log(format!("timer fired: {msg}"));
        let _ = app2.emit_to("hud", "chime", ());
        hud(&app2, "speaking", None, Some(msg.clone()));
        say(&app2, epoch, &msg);
    });
    a.timers.lock().unwrap().push((id, handle));
}

fn cancel_timers(app: &AppHandle) -> usize {
    let a = app.state::<Assistant>();
    let mut t = a.timers.lock().unwrap();
    let n = t.len();
    for (_, h) in t.drain(..) {
        h.abort();
    }
    n
}

/// Ask Ollama to load the chat model into memory now, so the first answer isn't slow.
/// Cheap if it's already loaded; does nothing if Ollama isn't running.
pub fn preload(app: &AppHandle) {
    let s = app.state::<crate::App>().store.settings();
    if !s.assistant_enabled {
        return;
    }
    let model = s.chat_model.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(c) = reqwest::Client::builder().connect_timeout(Duration::from_secs(2)).build() else { return };
        let r = c
            .post(format!("{OLLAMA}/api/generate"))
            .json(&serde_json::json!({ "model": model, "keep_alive": "30m" }))
            .send()
            .await;
        if r.is_ok() {
            log(format!("preloaded {model}"));
        }
    });
}

// ───────────────────────── Ollama management (for the settings page) ─────────────────────────

#[derive(Serialize)]
pub struct OllamaStatus {
    pub running: bool,
    pub models: Vec<String>,
}

pub async fn ollama_status() -> OllamaStatus {
    let Ok(c) = reqwest::Client::builder().timeout(Duration::from_secs(2)).build() else {
        return OllamaStatus { running: false, models: vec![] };
    };
    match c.get(format!("{OLLAMA}/api/tags")).send().await {
        Ok(r) => {
            let v: serde_json::Value = r.json().await.unwrap_or_default();
            let models = v["models"]
                .as_array()
                .map(|a| a.iter().filter_map(|m| m["name"].as_str().map(String::from)).collect())
                .unwrap_or_default();
            OllamaStatus { running: true, models }
        }
        Err(_) => OllamaStatus { running: false, models: vec![] },
    }
}

#[derive(Serialize, Clone)]
struct PullProgress {
    name: String,
    status: String,
    completed: u64,
    total: u64,
}

pub async fn pull_model(app: AppHandle, name: String) -> Result<(), String> {
    let resp = client()?
        .post(format!("{OLLAMA}/api/pull"))
        .json(&serde_json::json!({ "model": name, "stream": true }))
        .send()
        .await
        .map_err(|_| "Ollama isn't running. Start it and try again.".to_string())?;
    let mut stream = resp.bytes_stream();
    let mut buf = Vec::<u8>::new();
    while let Some(chunk) = stream.next().await {
        buf.extend_from_slice(&chunk.map_err(|e| e.to_string())?);
        while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(&line) else { continue };
            if let Some(e) = v["error"].as_str() {
                return Err(format!("Couldn't download {name}: {e}"));
            }
            let _ = app.emit(
                "ollama-pull",
                PullProgress {
                    name: name.clone(),
                    status: v["status"].as_str().unwrap_or("").to_string(),
                    completed: v["completed"].as_u64().unwrap_or(0),
                    total: v["total"].as_u64().unwrap_or(0),
                },
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentences_split_as_they_complete() {
        let mut b = String::from("Good evening, sir. The weather is fine! And the");
        assert_eq!(take_sentences(&mut b), vec!["Good evening, sir.", "The weather is fine!"]);
        assert_eq!(b.trim(), "And the");
        b.push_str(" market is up 3.5 percent. ");
        assert_eq!(take_sentences(&mut b), vec!["And the market is up 3.5 percent."]);
    }

    #[test]
    fn abbreviations_do_not_split() {
        let mut b = String::from("Ask Mr. Smith, e.g. tomorrow. Done ");
        assert_eq!(take_sentences(&mut b), vec!["Ask Mr. Smith, e.g. tomorrow."]);
    }

    #[test]
    fn stop_words() {
        assert!(is_stop("Stop."));
        assert!(is_stop("never mind"));
        assert!(is_stop("OK, cancel"));
        assert!(!is_stop("stop the music"));
        assert!(!is_stop("How do I cancel my subscription?"));
    }

    #[test]
    fn speakable_strips_markdown() {
        assert_eq!(speakable("**Certainly.**\n- one\n- two\n# Title"), "Certainly. one two Title");
    }
}
