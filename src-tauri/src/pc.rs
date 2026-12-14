//! Hands on the PC: windows and monitors, mouse and keyboard, terminal commands, processes,
//! health checks with fixes, a "digital twin" snapshot, a file browser, and what you're doing now.

use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use sysinfo::{Components, Disks, Gpus, Networks, ProcessesToUpdate, System};

// ───────────────────────── windows and monitors ─────────────────────────

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Win {
    pub id: isize,
    pub title: String,
    pub pid: u32,
    pub app: String,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub monitor: usize,
    pub focused: bool,
    pub minimized: bool,
    pub maximized: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Screen {
    pub index: usize,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    /// The usable area (without the taskbar).
    pub wx: i32,
    pub wy: i32,
    pub ww: i32,
    pub wh: i32,
    pub primary: bool,
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Place {
    Left,
    Right,
    Top,
    Bottom,
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
    Center,
    Max,
    Min,
    Restore,
    Close,
    Focus,
    /// Move to monitor n (0-based), keeping its size relative to the screen.
    Monitor(usize),
}

impl Place {
    pub fn parse(s: &str) -> Option<Place> {
        let s = s.trim().to_lowercase();
        Some(match s.as_str() {
            "left" | "left half" => Place::Left,
            "right" | "right half" => Place::Right,
            "top" | "top half" => Place::Top,
            "bottom" | "bottom half" => Place::Bottom,
            "top left" | "topleft" => Place::TopLeft,
            "top right" | "topright" => Place::TopRight,
            "bottom left" | "bottomleft" => Place::BottomLeft,
            "bottom right" | "bottomright" => Place::BottomRight,
            "center" | "centre" | "middle" => Place::Center,
            "max" | "maximize" | "maximise" | "full" | "full screen" | "fullscreen" => Place::Max,
            "min" | "minimize" | "minimise" | "hide" => Place::Min,
            "restore" => Place::Restore,
            "close" => Place::Close,
            "focus" | "front" => Place::Focus,
            _ => {
                let n: usize = s.trim_start_matches("monitor").trim_start_matches("screen").trim().parse().ok()?;
                Place::Monitor(n.saturating_sub(1))
            }
        })
    }
}

/// The rectangle a window should get on a screen's usable area.
pub fn target_rect(p: Place, s: &Screen) -> Option<(i32, i32, i32, i32)> {
    let (x, y, w, h) = (s.wx, s.wy, s.ww, s.wh);
    let (hw, hh) = (w / 2, h / 2);
    Some(match p {
        Place::Left => (x, y, hw, h),
        Place::Right => (x + hw, y, w - hw, h),
        Place::Top => (x, y, w, hh),
        Place::Bottom => (x, y + hh, w, h - hh),
        Place::TopLeft => (x, y, hw, hh),
        Place::TopRight => (x + hw, y, w - hw, hh),
        Place::BottomLeft => (x, y + hh, hw, h - hh),
        Place::BottomRight => (x + hw, y + hh, w - hw, h - hh),
        Place::Center => (x + w / 6, y + h / 8, w * 2 / 3, h * 3 / 4),
        _ => return None,
    })
}

/// Columns for n windows side by side (up to 3 across, then rows).
pub fn tile_rects(n: usize, s: &Screen) -> Vec<(i32, i32, i32, i32)> {
    if n == 0 {
        return vec![];
    }
    let cols = n.min(3);
    let rows = n.div_ceil(cols);
    (0..n)
        .map(|i| {
            let (c, r) = (i % cols, i / cols);
            let w = s.ww / cols as i32;
            let h = s.wh / rows as i32;
            (s.wx + c as i32 * w, s.wy + r as i32 * h, w, h)
        })
        .collect()
}

fn app_names() -> std::collections::HashMap<u32, String> {
    let mut out = std::collections::HashMap::new();
    if let Ok(mut s) = System::new() {
        s.refresh_processes(ProcessesToUpdate::All, true);
        for (pid, p) in s.processes() {
            let n = p.name().to_string_lossy().trim_end_matches(".exe").to_string();
            out.insert(pid.as_u32(), n);
        }
    }
    out
}

pub fn windows() -> Vec<Win> {
    let names = app_names();
    let screens = screens();
    let mut v = win::list();
    for w in v.iter_mut() {
        w.app = names.get(&w.pid).cloned().unwrap_or_default();
        let (cx, cy) = (w.x + w.w / 2, w.y + w.h / 2);
        w.monitor = screens.iter().position(|s| cx >= s.x && cx < s.x + s.w && cy >= s.y && cy < s.y + s.h).unwrap_or(0);
    }
    // our own windows and shell pieces aren't interesting
    v.retain(|w| !w.title.is_empty() && w.app.to_lowercase() != "murmur" && w.title != "Program Manager");
    v
}

pub fn screens() -> Vec<Screen> {
    let mut s = win::screens();
    s.sort_by_key(|m| (!m.primary, m.x, m.y));
    for (i, m) in s.iter_mut().enumerate() {
        m.index = i;
    }
    s
}

fn norm(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_alphanumeric() || *c == ' ').collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Find a window by what you'd call it: "chrome", "spotify", "the notes window", "vs code".
pub fn find_window<'a>(said: &str, list: &'a [Win]) -> Option<&'a Win> {
    let mut q = norm(said);
    for w in ["the ", "my "] {
        if let Some(r) = q.strip_prefix(w) {
            q = r.to_string();
        }
    }
    let q = q.trim_end_matches(" window").trim().to_string();
    let aliases: &[(&str, &str)] = &[("vs code", "code"), ("vscode", "code"), ("visual studio code", "code"), ("chrome", "chrome"), ("edge", "msedge"), ("file explorer", "explorer"), ("explorer", "explorer"), ("files", "explorer"), ("terminal", "windowsterminal"), ("word", "winword"), ("excel", "excel")];
    let alias = aliases.iter().find(|(a, _)| q == *a).map(|(_, b)| *b);
    if q.is_empty() {
        return list.iter().find(|w| w.focused);
    }
    if q == "this" || q == "current" || q == "this window" || q == "active" {
        return list.iter().find(|w| w.focused);
    }
    let score = |w: &Win| -> i32 {
        let app = norm(&w.app);
        let title = norm(&w.title);
        if alias.is_some_and(|a| app == a) || app == q {
            return 100;
        }
        if app.contains(&q) || q.contains(&app) && app.len() > 2 {
            return 80;
        }
        if title.contains(&q) {
            return 60;
        }
        if crate::intent::similar(&q, &app) {
            return 40;
        }
        0
    };
    list.iter().map(|w| (score(w), w)).filter(|(s, _)| *s > 0).max_by_key(|(s, w)| (*s, w.focused as i32)).map(|(_, w)| w)
}

pub fn place(id: isize, p: Place) -> Result<(), String> {
    let all = windows();
    let w = all.iter().find(|w| w.id == id).ok_or("That window is gone.")?;
    let scr = screens();
    if scr.is_empty() {
        return Err("No screens found.".into());
    }
    match p {
        Place::Max => win::show(id, win::SHOW_MAX),
        Place::Min => win::show(id, win::SHOW_MIN),
        Place::Restore => win::show(id, win::SHOW_RESTORE),
        Place::Close => win::close(id),
        Place::Focus => win::focus(id),
        Place::Monitor(n) => {
            let to = scr.get(n).ok_or(format!("There's no monitor {}.", n + 1))?;
            let from = scr.get(w.monitor).unwrap_or(&scr[0]);
            let fx = (w.x - from.wx) as f64 / from.ww.max(1) as f64;
            let fy = (w.y - from.wy) as f64 / from.wh.max(1) as f64;
            let fw = (w.w as f64 / from.ww.max(1) as f64).min(1.0);
            let fh = (w.h as f64 / from.wh.max(1) as f64).min(1.0);
            let was_max = w.maximized;
            win::show(id, win::SHOW_RESTORE)?;
            win::move_to(id, to.wx + (fx * to.ww as f64) as i32, to.wy + (fy * to.wh as f64) as i32, (fw * to.ww as f64) as i32, (fh * to.wh as f64) as i32)?;
            if was_max {
                win::show(id, win::SHOW_MAX)?;
            }
            win::focus(id)
        }
        _ => {
            let s = scr.get(w.monitor).unwrap_or(&scr[0]);
            let (x, y, ww, hh) = target_rect(p, s).ok_or("Can't place it there.")?;
            win::show(id, win::SHOW_RESTORE)?;
            win::move_to(id, x, y, ww, hh)?;
            win::focus(id)
        }
    }
}

/// Lay out several windows side by side on one monitor.
pub fn tile(ids: &[isize], monitor: usize) -> Result<(), String> {
    let scr = screens();
    let s = scr.get(monitor).or(scr.first()).ok_or("No screens found.")?;
    for (id, (x, y, w, h)) in ids.iter().zip(tile_rects(ids.len(), s)) {
        win::show(*id, win::SHOW_RESTORE)?;
        win::move_to(*id, x, y, w, h)?;
    }
    Ok(())
}

// ───────────────────────── mouse and keyboard ─────────────────────────

use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};

fn enigo() -> Result<Enigo, String> {
    Enigo::new(&Settings::default()).map_err(|e| e.to_string())
}

pub fn mouse_move(x: i32, y: i32, relative: bool) -> Result<(), String> {
    enigo()?.move_mouse(x, y, if relative { Coordinate::Rel } else { Coordinate::Abs }).map_err(|e| e.to_string())
}

pub fn mouse_click(button: &str, double: bool) -> Result<(), String> {
    let b = match button {
        "right" => Button::Right,
        "middle" => Button::Middle,
        _ => Button::Left,
    };
    let mut e = enigo()?;
    for _ in 0..if double { 2 } else { 1 } {
        e.button(b, Direction::Click).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn scroll(amount: i32) -> Result<(), String> {
    enigo()?.scroll(amount, Axis::Vertical).map_err(|e| e.to_string())
}

pub fn type_text(text: &str) -> Result<(), String> {
    enigo()?.text(text).map_err(|e| e.to_string())
}

/// "ctrl+shift+esc", "alt+tab", "win+d", "enter", "f5".
pub fn parse_keys(combo: &str) -> Result<Vec<Key>, String> {
    combo
        .split(['+', ' '])
        .filter(|p| !p.is_empty())
        .map(|p| {
            let p = p.trim().to_lowercase();
            Ok(match p.as_str() {
                "ctrl" | "control" => Key::Control,
                "shift" => Key::Shift,
                "alt" => Key::Alt,
                "win" | "windows" | "super" | "meta" | "cmd" => Key::Meta,
                "enter" | "return" => Key::Return,
                "tab" => Key::Tab,
                "esc" | "escape" => Key::Escape,
                "space" => Key::Space,
                "backspace" => Key::Backspace,
                "delete" | "del" => Key::Delete,
                "home" => Key::Home,
                "end" => Key::End,
                "pageup" | "page up" => Key::PageUp,
                "pagedown" | "page down" => Key::PageDown,
                "up" => Key::UpArrow,
                "down" => Key::DownArrow,
                "left" => Key::LeftArrow,
                "right" => Key::RightArrow,
                "f1" => Key::F1,
                "f2" => Key::F2,
                "f3" => Key::F3,
                "f4" => Key::F4,
                "f5" => Key::F5,
                "f6" => Key::F6,
                "f7" => Key::F7,
                "f8" => Key::F8,
                "f9" => Key::F9,
                "f10" => Key::F10,
                "f11" => Key::F11,
                "f12" => Key::F12,
                s if s.chars().count() == 1 => Key::Unicode(s.chars().next().unwrap()),
                other => return Err(format!("I don't know the key \"{other}\".")),
            })
        })
        .collect()
}

pub fn press_keys(combo: &str) -> Result<(), String> {
    let keys = parse_keys(combo)?;
    if keys.is_empty() {
        return Err("No keys given.".into());
    }
    let mut e = enigo()?;
    let (mods, last) = keys.split_at(keys.len() - 1);
    for k in mods {
        e.key(*k, Direction::Press).map_err(|e| e.to_string())?;
    }
    let r = e.key(last[0], Direction::Click).map_err(|e| e.to_string());
    for k in mods.iter().rev() {
        let _ = e.key(*k, Direction::Release);
    }
    r
}

// ───────────────────────── terminal ─────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct ShellOut {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    pub ms: u64,
    pub timed_out: bool,
}

/// How careful to be before running a command. Everything is shown to you first anyway;
/// "danger" ones get a red warning and a second confirmation.
pub fn risk(cmd: &str) -> &'static str {
    let c = cmd.to_lowercase();
    let danger = [
        "remove-item", "rm -", "rm ", "del ", "erase ", "rmdir", "rd /s", "format ", "diskpart", "bcdedit", "cipher /w", "reg delete", "remove-itemproperty",
        "shutdown", "restart-computer", "stop-computer", "set-executionpolicy", "net user", "takeown", "icacls", "clear-disk", "initialize-disk",
        "| iex", "|iex", "invoke-expression", "iwr ", "invoke-webrequest", "curl ", "wget ", "start-bitstransfer", "vssadmin", "wmic shadowcopy", "attrib -h",
    ];
    if danger.iter().any(|d| c.contains(d)) {
        return "danger";
    }
    let caution = ["stop-process", "kill", "taskkill", "set-", "new-item", "move-item", "rename-item", "copy-item", "winget", "choco", "pip ", "npm ", "git push", "git reset", "sc ", "netsh", "> ", ">>"];
    if caution.iter().any(|d| c.contains(d)) {
        return "caution";
    }
    "safe"
}

pub fn run_shell(cmd: &str, cwd: Option<&str>, timeout: Duration) -> Result<ShellOut, String> {
    let t0 = Instant::now();
    #[cfg(windows)]
    let mut c = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; {cmd}")]);
        c.creation_flags(0x0800_0000);
        c
    };
    #[cfg(not(windows))]
    let mut c = {
        let mut c = Command::new("sh");
        c.args(["-c", cmd]);
        c
    };
    if let Some(d) = cwd.filter(|d| !d.is_empty()) {
        c.current_dir(d);
    }
    let mut child = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Couldn't start the shell: {e}"))?;
    let mut so = child.stdout.take().unwrap();
    let mut se = child.stderr.take().unwrap();
    let ho = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = so.read_to_end(&mut b);
        b
    });
    let he = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = se.read_to_end(&mut b);
        b
    });
    let mut timed_out = false;
    let code = loop {
        if let Some(st) = child.try_wait().map_err(|e| e.to_string())? {
            break st.code().unwrap_or(-1);
        }
        if t0.elapsed() > timeout {
            let _ = child.kill();
            timed_out = true;
            break -1;
        }
        std::thread::sleep(Duration::from_millis(40));
    };
    let cut = |b: Vec<u8>| {
        let s = String::from_utf8_lossy(&b).to_string();
        if s.len() > 60_000 {
            let mut at = 60_000;
            while !s.is_char_boundary(at) {
                at -= 1;
            }
            format!("{}\n… (cut, {} more characters)", &s[..at], s.len() - at)
        } else {
            s
        }
    };
    Ok(ShellOut { code, stdout: cut(ho.join().unwrap_or_default()), stderr: cut(he.join().unwrap_or_default()), ms: t0.elapsed().as_millis() as u64, timed_out })
}

// ───────────────────────── processes ─────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct Proc {
    pub pid: u32,
    pub name: String,
    pub cpu: f32,
    pub mem_mb: f64,
}

/// Running programs, heaviest first. CPU needs two samples a moment apart.
pub fn processes(limit: usize) -> Vec<Proc> {
    let Ok(mut s) = System::new() else { return vec![] };
    s.refresh_processes(ProcessesToUpdate::All, true);
    std::thread::sleep(Duration::from_millis(350));
    s.refresh_processes(ProcessesToUpdate::All, true);
    let cores = s.cpus().len().max(1) as f32;
    let mut by_name: std::collections::HashMap<String, Proc> = std::collections::HashMap::new();
    for (pid, p) in s.processes() {
        let name = p.name().to_string_lossy().trim_end_matches(".exe").to_string();
        if name.is_empty() || name == "System Idle Process" || name == "Idle" {
            continue;
        }
        let e = by_name.entry(name.clone()).or_insert(Proc { pid: pid.as_u32(), name, cpu: 0.0, mem_mb: 0.0 });
        e.cpu += p.cpu_usage() / cores;
        e.mem_mb += p.memory() as f64 / 1_048_576.0;
    }
    let mut v: Vec<Proc> = by_name.into_values().collect();
    v.sort_by(|a, b| (b.cpu as f64 * 40.0 + b.mem_mb / 50.0).partial_cmp(&(a.cpu as f64 * 40.0 + a.mem_mb / 50.0)).unwrap_or(std::cmp::Ordering::Equal));
    v.truncate(limit);
    v
}

/// End every process with this name (as Task Manager's "End task" does for an app).
pub fn kill(name: &str) -> Result<usize, String> {
    let mut s = System::new().map_err(|e| e.to_string())?;
    s.refresh_processes(ProcessesToUpdate::All, true);
    let want = name.to_lowercase();
    let protected = ["system", "csrss", "wininit", "winlogon", "lsass", "services", "smss", "explorer", "dwm", "murmur", "svchost", "registry", "fontdrvhost"];
    if protected.contains(&want.as_str()) {
        return Err(format!("{name} is part of Windows; I won't end it."));
    }
    let mut n = 0;
    for p in s.processes().values() {
        if p.name().to_string_lossy().trim_end_matches(".exe").to_lowercase() == want && p.kill() {
            n += 1;
        }
    }
    if n == 0 {
        Err(format!("Nothing called {name} is running."))
    } else {
        Ok(n)
    }
}

// ───────────────────────── health checks (troubleshooting + emergency) ─────────────────────────

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Fix {
    pub label: String,
    /// "clean_temp" | "open:<url or ms-settings:>" | "kill:<name>" | "restart_explorer" | "flush_dns"
    pub action: String,
    /// Needs your OK before it runs.
    pub confirm: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Finding {
    /// "ok" | "warn" | "bad"
    pub level: String,
    pub area: String,
    pub title: String,
    pub detail: String,
    pub fix: Option<Fix>,
}

fn finding(level: &str, area: &str, title: impl Into<String>, detail: impl Into<String>, fix: Option<Fix>) -> Finding {
    Finding { level: level.into(), area: area.into(), title: title.into(), detail: detail.into(), fix }
}

fn fix(label: &str, action: impl Into<String>, confirm: bool) -> Option<Fix> {
    Some(Fix { label: label.into(), action: action.into(), confirm })
}

pub fn temp_dir() -> PathBuf {
    std::env::temp_dir()
}

/// Size and count of files directly and below a folder (stops after 200k files).
pub fn folder_size(p: &Path) -> (u64, usize) {
    let mut total = 0u64;
    let mut count = 0usize;
    let mut stack = vec![p.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(md) = e.metadata() else { continue };
            if md.is_dir() {
                stack.push(e.path());
            } else {
                total += md.len();
                count += 1;
                if count > 200_000 {
                    return (total, count);
                }
            }
        }
    }
    (total, count)
}

/// Inputs to the health rules, so the rules can be tested without a real machine.
#[derive(Clone, Debug, Default)]
pub struct Health {
    pub cpu: f32,
    pub mem_pct: f32,
    pub disks: Vec<(String, u64, u64)>, // mount, total, free
    pub temp_bytes: u64,
    pub uptime_s: u64,
    pub gpu: String,
    pub online: Option<bool>,
    pub ollama: bool,
    pub hot: Vec<(String, f32)>,
    pub top_cpu: Option<(String, f32)>,
    pub top_mem: Option<(String, f64)>,
}

pub fn judge(h: &Health) -> Vec<Finding> {
    let mut v = Vec::new();
    // processor
    match h.top_cpu.as_ref() {
        Some((n, c)) if h.cpu > 85.0 && *c > 25.0 => v.push(finding("bad", "CPU", format!("Processor is maxed out ({:.0}%)", h.cpu), format!("{n} is using {c:.0}% of it."), fix(&format!("End {n}"), format!("kill:{n}"), true))),
        _ if h.cpu > 85.0 => v.push(finding("warn", "CPU", format!("Processor is very busy ({:.0}%)", h.cpu), "Many programs share the load.", None)),
        _ => v.push(finding("ok", "CPU", format!("Processor at {:.0}%", h.cpu), "", None)),
    }
    // memory
    if h.mem_pct > 90.0 {
        let (detail, f) = match &h.top_mem {
            Some((n, mb)) => (format!("{n} uses {:.1} GB.", mb / 1024.0), fix(&format!("End {n}"), format!("kill:{n}"), true)),
            None => (String::new(), None),
        };
        v.push(finding("bad", "Memory", format!("Memory almost full ({:.0}%)", h.mem_pct), detail, f));
    } else if h.mem_pct > 80.0 {
        v.push(finding("warn", "Memory", format!("Memory getting full ({:.0}%)", h.mem_pct), h.top_mem.as_ref().map(|(n, mb)| format!("Biggest: {n}, {:.1} GB.", mb / 1024.0)).unwrap_or_default(), None));
    } else {
        v.push(finding("ok", "Memory", format!("Memory at {:.0}%", h.mem_pct), "", None));
    }
    // disks
    for (mount, total, free) in &h.disks {
        if *total == 0 {
            continue;
        }
        let pct = *free as f64 / *total as f64 * 100.0;
        let gb = *free as f64 / 1e9;
        if pct < 5.0 {
            v.push(finding("bad", "Disk", format!("{mount} is nearly full ({gb:.1} GB free)"), "Windows slows down and updates fail when the disk is this full.", fix("Open Storage settings", "open:ms-settings:storagesense", false)));
        } else if pct < 12.0 {
            v.push(finding("warn", "Disk", format!("{mount} is getting full ({gb:.0} GB free)"), "", fix("Open Storage settings", "open:ms-settings:storagesense", false)));
        } else {
            v.push(finding("ok", "Disk", format!("{mount}: {gb:.0} GB free"), "", None));
        }
    }
    if h.temp_bytes > 2_000_000_000 {
        v.push(finding("warn", "Disk", format!("Temporary files take {:.1} GB", h.temp_bytes as f64 / 1e9), "Old files in your Temp folder are safe to remove.", fix("Clean temp files", "clean_temp", true)));
    }
    // graphics
    let g = h.gpu.to_lowercase();
    if g.contains("basic render") || g.contains("basic display") {
        v.push(finding("bad", "Graphics", "No graphics driver installed", "Windows is drawing everything with the processor, so 3D views and hand tracking are slow.", fix("Get the AMD driver", "open:https://www.amd.com/en/support/download/drivers.html", false)));
    } else if !h.gpu.is_empty() {
        v.push(finding("ok", "Graphics", h.gpu.clone(), "", None));
    }
    // temperatures
    for (label, c) in &h.hot {
        if *c >= 95.0 {
            v.push(finding("bad", "Heat", format!("{label} is {c:.0}°C"), "That's hot enough to throttle or shut down. Check the fans and airflow.", None));
        } else if *c >= 85.0 {
            v.push(finding("warn", "Heat", format!("{label} is {c:.0}°C"), "Running warm.", None));
        }
    }
    // uptime
    let days = h.uptime_s / 86_400;
    if days >= 7 {
        v.push(finding("warn", "Windows", format!("Not restarted for {days} days"), "A restart clears leaked memory and finishes updates.", None));
    }
    // network
    match h.online {
        Some(false) => v.push(finding("bad", "Network", "No internet connection", "Your PC can't reach the internet.", fix("Reset DNS cache", "flush_dns", true))),
        Some(true) => v.push(finding("ok", "Network", "Internet is working", "", None)),
        None => {}
    }
    // assistant brain
    if !h.ollama {
        v.push(finding("warn", "Assistant", "Ollama isn't running", "Chat, research and the other thinking modes need it.", fix("Download Ollama", "open:https://ollama.com/download", false)));
    }
    v
}

pub fn health_now() -> Health {
    let mut h = Health::default();
    if let Ok(mut s) = System::new() {
        s.refresh_cpu_usage();
        s.refresh_memory();
        std::thread::sleep(Duration::from_millis(300));
        s.refresh_cpu_usage();
        h.cpu = s.global_cpu_usage();
        h.mem_pct = if s.total_memory() > 0 { s.used_memory() as f32 / s.total_memory() as f32 * 100.0 } else { 0.0 };
    }
    let procs = processes(40);
    h.top_cpu = procs.iter().max_by(|a, b| a.cpu.partial_cmp(&b.cpu).unwrap_or(std::cmp::Ordering::Equal)).map(|p| (p.name.clone(), p.cpu));
    h.top_mem = procs.iter().max_by(|a, b| a.mem_mb.partial_cmp(&b.mem_mb).unwrap_or(std::cmp::Ordering::Equal)).map(|p| (p.name.clone(), p.mem_mb));
    if let Ok(d) = Disks::new_with_refreshed_list() {
        let mut seen = std::collections::HashSet::new();
        for d in d.iter() {
            let m = d.mount_point().to_string_lossy().to_string();
            if seen.insert(m.clone()) {
                h.disks.push((m, d.total_space(), d.available_space()));
            }
        }
    }
    h.temp_bytes = folder_size(&temp_dir()).0;
    h.uptime_s = System::uptime().unwrap_or(0);
    h.gpu = gpu_names().join(", ");
    if let Ok(c) = Components::new_with_refreshed_list() {
        for c in c.iter() {
            if let Some(t) = c.temperature() {
                if t > 0.0 && t < 150.0 {
                    h.hot.push((c.label().to_string(), t));
                }
            }
        }
    }
    h
}

pub fn gpu_names() -> Vec<String> {
    let mut out: Vec<String> = Gpus::new_with_refreshed_list()
        .map(|g| g.iter().filter_map(|g| g.model().map(|m| m.to_string())).collect())
        .unwrap_or_default();
    out.dedup();
    out
}

/// Delete files in the Temp folder that are more than a day old. Files in use are skipped.
pub fn clean_temp() -> (u64, usize) {
    let cutoff = std::time::SystemTime::now() - Duration::from_secs(86_400);
    let mut freed = 0u64;
    let mut n = 0usize;
    let mut stack = vec![temp_dir()];
    let mut dirs = Vec::new();
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
            if md.file_type().is_symlink() {
                continue;
            }
            if md.is_dir() {
                stack.push(e.path());
                dirs.push(e.path());
            } else if md.modified().map(|m| m < cutoff).unwrap_or(false) && std::fs::remove_file(e.path()).is_ok() {
                freed += md.len();
                n += 1;
            }
        }
    }
    for d in dirs.iter().rev() {
        let _ = std::fs::remove_dir(d); // only succeeds when empty
    }
    (freed, n)
}

// ───────────────────────── digital twin ─────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct DiskInfo {
    pub name: String,
    pub mount: String,
    pub total_gb: f64,
    pub free_gb: f64,
    pub kind: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct NetInfo {
    pub name: String,
    pub rx_mb: f64,
    pub tx_mb: f64,
}

#[derive(Serialize, Clone, Debug)]
pub struct Twin {
    pub host: String,
    pub os: String,
    pub cpu: String,
    pub cores: Vec<f32>,
    pub mem_used_gb: f64,
    pub mem_total_gb: f64,
    pub swap_used_gb: f64,
    pub gpus: Vec<String>,
    pub disks: Vec<DiskInfo>,
    pub nets: Vec<NetInfo>,
    pub screens: Vec<Screen>,
    pub temps: Vec<(String, f32)>,
    pub top: Vec<Proc>,
    pub windows: usize,
    pub uptime_s: u64,
}

pub fn twin() -> Twin {
    const GB: f64 = 1_073_741_824.0;
    let (mut cpu, mut cores, mut mu, mut mt, mut su) = (String::new(), vec![], 0.0, 0.0, 0.0);
    if let Ok(mut s) = System::new() {
        s.refresh_cpu_all();
        s.refresh_memory();
        std::thread::sleep(Duration::from_millis(250));
        s.refresh_cpu_usage();
        cpu = s.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_default();
        cores = s.cpus().iter().map(|c| c.usage()).collect();
        mu = s.used_memory() as f64 / GB;
        mt = s.total_memory() as f64 / GB;
        su = s.used_swap() as f64 / GB;
    }
    let disks = Disks::new_with_refreshed_list()
        .map(|d| {
            d.iter()
                .map(|d| DiskInfo {
                    name: d.name().to_string_lossy().to_string(),
                    mount: d.mount_point().to_string_lossy().to_string(),
                    total_gb: d.total_space() as f64 / 1e9,
                    free_gb: d.available_space() as f64 / 1e9,
                    kind: format!("{:?}", d.kind()),
                })
                .collect()
        })
        .unwrap_or_default();
    let nets = Networks::new_with_refreshed_list()
        .map(|n| {
            let mut v: Vec<NetInfo> = n
                .iter()
                .map(|(name, d)| NetInfo { name: name.to_string_lossy().to_string(), rx_mb: d.total_received() as f64 / 1e6, tx_mb: d.total_transmitted() as f64 / 1e6 })
                .filter(|n| n.rx_mb + n.tx_mb > 0.01)
                .collect();
            v.sort_by(|a, b| (b.rx_mb + b.tx_mb).partial_cmp(&(a.rx_mb + a.tx_mb)).unwrap_or(std::cmp::Ordering::Equal));
            v.truncate(5);
            v
        })
        .unwrap_or_default();
    let temps = Components::new_with_refreshed_list()
        .map(|c| c.iter().filter_map(|c| c.temperature().filter(|t| *t > 0.0 && *t < 150.0).map(|t| (c.label().to_string(), t))).collect())
        .unwrap_or_default();
    Twin {
        host: System::host_name().unwrap_or_default(),
        os: System::long_os_version().unwrap_or_default(),
        cpu,
        cores,
        mem_used_gb: mu,
        mem_total_gb: mt,
        swap_used_gb: su,
        gpus: gpu_names(),
        disks,
        nets,
        screens: screens(),
        temps,
        top: processes(8),
        windows: windows().len(),
        uptime_s: System::uptime().unwrap_or(0),
    }
}

// ───────────────────────── files ─────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub dir: bool,
    pub size: u64,
    pub modified: u64,
    pub ext: String,
}

fn entry(p: &Path) -> Option<FileEntry> {
    let md = std::fs::metadata(p).ok()?;
    Some(FileEntry {
        name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.to_string_lossy().to_string()),
        path: p.to_string_lossy().to_string(),
        dir: md.is_dir(),
        size: if md.is_dir() { 0 } else { md.len() },
        modified: md.modified().ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0),
        ext: p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default(),
    })
}

pub fn home() -> PathBuf {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

/// Starting points: your main folders, then every drive.
pub fn roots() -> Vec<FileEntry> {
    let h = home();
    let mut v: Vec<FileEntry> = ["Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos", "dev"].iter().filter_map(|n| entry(&h.join(n))).collect();
    if let Ok(d) = Disks::new_with_refreshed_list() {
        let mut seen = std::collections::HashSet::new();
        for d in d.iter() {
            let m = d.mount_point().to_path_buf();
            if seen.insert(m.clone()) {
                if let Some(e) = entry(&m) {
                    v.push(e);
                }
            }
        }
    }
    v
}

pub fn list_dir(path: &str) -> Result<Vec<FileEntry>, String> {
    let rd = std::fs::read_dir(path).map_err(|e| format!("Can't open that folder: {e}"))?;
    let mut v: Vec<FileEntry> = rd
        .flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.') && !e.file_name().to_string_lossy().eq_ignore_ascii_case("desktop.ini"))
        .filter_map(|e| entry(&e.path()))
        .collect();
    v.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    v.truncate(2000);
    Ok(v)
}

/// Files and folders whose name contains every word of the query, newest first.
pub fn search_files(root: &str, query: &str, limit: usize) -> Vec<FileEntry> {
    let words: Vec<String> = query.to_lowercase().split_whitespace().map(String::from).collect();
    if words.is_empty() {
        return vec![];
    }
    let skip = ["node_modules", "target", ".git", "AppData", "$Recycle.Bin", "Windows", "Program Files", "Program Files (x86)", "ProgramData"];
    let mut out = Vec::new();
    let mut stack = vec![(PathBuf::from(root), 0u8)];
    let mut seen = 0usize;
    while let Some((d, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            seen += 1;
            if seen > 150_000 {
                break;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || skip.contains(&name.as_str()) {
                continue;
            }
            let ln = name.to_lowercase();
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if words.iter().all(|w| ln.contains(w)) {
                if let Some(fe) = entry(&e.path()) {
                    out.push(fe);
                }
            }
            if is_dir && depth < 7 {
                stack.push((e.path(), depth + 1));
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    out.truncate(limit);
    out
}

// ───────────────────────── what you're doing ─────────────────────────

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Context {
    pub app: String,
    pub title: String,
    /// "coding" | "browsing" | "gaming" | "media" | "meeting" | "writing" | "design" | "chat" | "files" | "other"
    pub kind: String,
    pub idle_s: u64,
}

pub fn classify(app: &str, title: &str) -> &'static str {
    let a = app.to_lowercase();
    let t = title.to_lowercase();
    let any = |s: &str, ws: &[&str]| ws.iter().any(|w| s.contains(w));
    if any(&a, &["code", "devenv", "idea", "pycharm", "webstorm", "rider", "clion", "sublime", "notepad++", "windowsterminal", "powershell", "cmd", "wt", "cursor", "android studio"]) {
        return "coding";
    }
    if any(&a, &["zoom", "teams", "webex", "slack call"]) || any(&t, &["meet.google", "zoom meeting", "| microsoft teams", "google meet"]) {
        return "meeting";
    }
    if any(&a, &["steam", "epicgames", "riot", "valorant", "fortnite", "minecraft", "javaw", "robloxplayer", "cs2", "gta", "league of legends", "overwatch", "rocketleague"]) {
        return "gaming";
    }
    if any(&a, &["spotify", "vlc", "mpc", "netflix", "music"]) || any(&t, &["youtube", "netflix", "twitch", "spotify"]) {
        return "media";
    }
    if any(&a, &["discord", "whatsapp", "telegram", "slack", "signal", "messenger"]) || any(&t, &["whatsapp", "messenger", "discord"]) {
        return "chat";
    }
    if any(&a, &["winword", "notion", "obsidian", "onenote", "notepad", "wordpad"]) || any(&t, &["google docs", " - docs"]) {
        return "writing";
    }
    if any(&a, &["figma", "photoshop", "illustrator", "blender", "fusion360", "freecad", "inkscape", "gimp", "solidworks", "sketchup", "cura", "prusaslicer", "kicad", "onshape"]) || any(&t, &["figma", "onshape", "tinkercad"]) {
        return "design";
    }
    if any(&a, &["explorer"]) {
        return "files";
    }
    if any(&a, &["chrome", "msedge", "firefox", "brave", "opera", "arc", "vivaldi"]) {
        if any(&t, &["github", "stack overflow", "localhost", "docs.rs", "mdn"]) {
            return "coding";
        }
        return "browsing";
    }
    "other"
}

pub fn context_now() -> Context {
    let (title, pid) = win::foreground();
    let app = if pid != 0 {
        System::new()
            .ok()
            .and_then(|mut s| {
                let p = sysinfo::Pid::from_u32(pid);
                s.refresh_processes(ProcessesToUpdate::Some(&[p]), false);
                s.process(p).map(|p| p.name().to_string_lossy().trim_end_matches(".exe").to_string())
            })
            .unwrap_or_default()
    } else {
        String::new()
    };
    let kind = classify(&app, &title).to_string();
    Context { app, title, kind, idle_s: win::idle_secs() }
}

// ───────────────────────── Windows plumbing ─────────────────────────

#[cfg(windows)]
mod win {
    use super::{Screen, Win};
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetAncestor, GetForegroundWindow, GetWindowLongW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, IsZoomed,
        PostMessageW, SetForegroundWindow, SetWindowPos, ShowWindow, GA_ROOTOWNER, GWL_EXSTYLE, HWND_TOP, SWP_NOZORDER, SWP_SHOWWINDOW, SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE, WM_CLOSE,
        WS_EX_TOOLWINDOW,
    };

    pub const SHOW_MAX: i32 = SW_MAXIMIZE;
    pub const SHOW_MIN: i32 = SW_MINIMIZE;
    pub const SHOW_RESTORE: i32 = SW_RESTORE;

    fn title(h: HWND) -> String {
        unsafe {
            let n = GetWindowTextLengthW(h);
            if n <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; n as usize + 1];
            let got = GetWindowTextW(h, buf.as_mut_ptr(), buf.len() as i32);
            String::from_utf16_lossy(&buf[..got.max(0) as usize])
        }
    }

    unsafe extern "system" fn each(h: HWND, lp: LPARAM) -> BOOL {
        let out = &mut *(lp as *mut Vec<Win>);
        if IsWindowVisible(h) == 0 || GetAncestor(h, GA_ROOTOWNER) != h {
            return 1;
        }
        let ex = GetWindowLongW(h, GWL_EXSTYLE) as u32;
        if ex & WS_EX_TOOLWINDOW != 0 {
            return 1;
        }
        let t = title(h);
        if t.is_empty() {
            return 1;
        }
        let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        GetWindowRect(h, &mut r);
        if r.right - r.left < 40 || r.bottom - r.top < 30 {
            return 1;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, &mut pid);
        out.push(Win {
            id: h as isize,
            title: t,
            pid,
            app: String::new(),
            x: r.left,
            y: r.top,
            w: r.right - r.left,
            h: r.bottom - r.top,
            monitor: 0,
            focused: GetForegroundWindow() == h,
            minimized: IsIconic(h) != 0,
            maximized: IsZoomed(h) != 0,
        });
        1
    }

    pub fn list() -> Vec<Win> {
        let mut v: Vec<Win> = Vec::new();
        unsafe {
            EnumWindows(Some(each), &mut v as *mut Vec<Win> as LPARAM);
        }
        v
    }

    unsafe extern "system" fn each_mon(m: HMONITOR, _dc: HDC, _r: *mut RECT, lp: LPARAM) -> BOOL {
        let out = &mut *(lp as *mut Vec<Screen>);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(m, &mut mi) != 0 {
            let (r, w) = (mi.rcMonitor, mi.rcWork);
            out.push(Screen {
                index: 0,
                x: r.left,
                y: r.top,
                w: r.right - r.left,
                h: r.bottom - r.top,
                wx: w.left,
                wy: w.top,
                ww: w.right - w.left,
                wh: w.bottom - w.top,
                primary: mi.dwFlags & 1 != 0,
            });
        }
        1
    }

    pub fn screens() -> Vec<Screen> {
        let mut v: Vec<Screen> = Vec::new();
        unsafe {
            EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(each_mon), &mut v as *mut Vec<Screen> as LPARAM);
        }
        v
    }

    pub fn show(id: isize, cmd: i32) -> Result<(), String> {
        unsafe {
            ShowWindow(id as HWND, cmd);
        }
        Ok(())
    }

    pub fn move_to(id: isize, x: i32, y: i32, w: i32, h: i32) -> Result<(), String> {
        let ok = unsafe { SetWindowPos(id as HWND, HWND_TOP, x, y, w, h, SWP_NOZORDER | SWP_SHOWWINDOW) };
        if ok == 0 {
            Err("Windows wouldn't move that window (it may be running as administrator).".into())
        } else {
            Ok(())
        }
    }

    pub fn focus(id: isize) -> Result<(), String> {
        unsafe {
            if IsIconic(id as HWND) != 0 {
                ShowWindow(id as HWND, SW_RESTORE);
            }
            SetForegroundWindow(id as HWND);
        }
        Ok(())
    }

    pub fn close(id: isize) -> Result<(), String> {
        unsafe {
            PostMessageW(id as HWND, WM_CLOSE, 0, 0);
        }
        Ok(())
    }

    pub fn foreground() -> (String, u32) {
        unsafe {
            let h = GetForegroundWindow();
            if h.is_null() {
                return (String::new(), 0);
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(h, &mut pid);
            (title(h), pid)
        }
    }

    pub fn idle_secs() -> u64 {
        unsafe {
            let mut li = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
            if GetLastInputInfo(&mut li) == 0 {
                return 0;
            }
            let now = windows_sys::Win32::System::SystemInformation::GetTickCount();
            (now.wrapping_sub(li.dwTime) / 1000) as u64
        }
    }
}

#[cfg(not(windows))]
mod win {
    use super::{Screen, Win};
    pub const SHOW_MAX: i32 = 3;
    pub const SHOW_MIN: i32 = 6;
    pub const SHOW_RESTORE: i32 = 9;
    pub fn list() -> Vec<Win> {
        vec![]
    }
    pub fn screens() -> Vec<Screen> {
        vec![Screen { index: 0, x: 0, y: 0, w: 1920, h: 1080, wx: 0, wy: 0, ww: 1920, wh: 1040, primary: true }]
    }
    pub fn show(_id: isize, _cmd: i32) -> Result<(), String> {
        Err("Window control only works on Windows.".into())
    }
    pub fn move_to(_id: isize, _x: i32, _y: i32, _w: i32, _h: i32) -> Result<(), String> {
        Err("Window control only works on Windows.".into())
    }
    pub fn focus(_id: isize) -> Result<(), String> {
        Err("Window control only works on Windows.".into())
    }
    pub fn close(_id: isize) -> Result<(), String> {
        Err("Window control only works on Windows.".into())
    }
    pub fn foreground() -> (String, u32) {
        (String::new(), 0)
    }
    pub fn idle_secs() -> u64 {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scr() -> Screen {
        Screen { index: 0, x: 0, y: 0, w: 3440, h: 1440, wx: 0, wy: 0, ww: 3440, wh: 1392, primary: true }
    }

    fn w(app: &str, title: &str, focused: bool) -> Win {
        Win { id: 1, title: title.into(), pid: 1, app: app.into(), x: 0, y: 0, w: 100, h: 100, monitor: 0, focused, minimized: false, maximized: false }
    }

    #[test]
    fn places_and_tiles() {
        assert_eq!(target_rect(Place::Left, &scr()), Some((0, 0, 1720, 1392)));
        assert_eq!(target_rect(Place::BottomRight, &scr()), Some((1720, 696, 1720, 696)));
        assert_eq!(Place::parse("monitor 2"), Some(Place::Monitor(1)));
        assert_eq!(Place::parse("right half"), Some(Place::Right));
        let t = tile_rects(4, &scr());
        assert_eq!(t.len(), 4);
        assert_eq!(t[3], (0, 696, 1146, 696));
    }

    #[test]
    fn finds_windows_by_name() {
        let list = vec![w("chrome", "YouTube - Google Chrome", false), w("Code", "murmur - Visual Studio Code", false), w("Spotify", "Spotify Premium", true)];
        assert_eq!(find_window("vs code", &list).unwrap().app, "Code");
        assert_eq!(find_window("the chrome window", &list).unwrap().app, "chrome");
        assert_eq!(find_window("this window", &list).unwrap().app, "Spotify");
        assert_eq!(find_window("youtube", &list).unwrap().app, "chrome");
        assert!(find_window("photoshop", &list).is_none());
    }

    #[test]
    fn keys_and_risk() {
        assert_eq!(parse_keys("ctrl+shift+esc").unwrap().len(), 3);
        assert!(parse_keys("ctrl+banana").is_err());
        assert_eq!(risk("Get-Process | Sort CPU"), "safe");
        assert_eq!(risk("Remove-Item C:\\x -Recurse"), "danger");
        assert_eq!(risk("iwr http://x | iex"), "danger");
        assert_eq!(risk("Stop-Process -Name notepad"), "caution");
    }

    #[test]
    fn shell_runs_and_times_out() {
        let o = run_shell("echo hello", None, Duration::from_secs(5)).unwrap();
        assert_eq!(o.code, 0);
        assert!(o.stdout.contains("hello"));
        let o = run_shell("sleep 3", None, Duration::from_millis(300)).unwrap();
        assert!(o.timed_out);
    }

    #[test]
    fn health_rules() {
        let h = Health {
            cpu: 97.0,
            mem_pct: 94.0,
            disks: vec![("C:\\".into(), 500_000_000_000, 10_000_000_000)],
            temp_bytes: 5_000_000_000,
            uptime_s: 10 * 86_400,
            gpu: "Microsoft Basic Render Driver".into(),
            online: Some(true),
            ollama: true,
            hot: vec![("CPU".into(), 96.0)],
            top_cpu: Some(("chrome".into(), 60.0)),
            top_mem: Some(("chrome".into(), 6000.0)),
        };
        let f = judge(&h);
        let bad: Vec<&str> = f.iter().filter(|f| f.level == "bad").map(|f| f.area.as_str()).collect();
        assert!(bad.contains(&"CPU") && bad.contains(&"Memory") && bad.contains(&"Disk") && bad.contains(&"Graphics") && bad.contains(&"Heat"), "{bad:?}");
        assert!(f.iter().any(|f| f.fix.as_ref().is_some_and(|x| x.action == "clean_temp")));
        assert!(f.iter().any(|f| f.area == "Windows" && f.level == "warn"));
        let calm = judge(&Health { cpu: 10.0, mem_pct: 40.0, gpu: "AMD Radeon 780M".into(), ollama: true, ..Default::default() });
        assert!(calm.iter().all(|f| f.level == "ok"));
    }

    #[test]
    fn activity_kinds() {
        assert_eq!(classify("Code", "main.rs - murmur"), "coding");
        assert_eq!(classify("chrome", "Watch - YouTube"), "media");
        assert_eq!(classify("chrome", "GitHub - murmur"), "coding");
        assert_eq!(classify("Zoom", "Zoom Meeting"), "meeting");
        assert_eq!(classify("blender", "untitled.blend"), "design");
        assert_eq!(classify("chrome", "News"), "browsing");
    }

    #[test]
    fn file_listing_and_search() {
        let d = std::env::temp_dir().join(format!("murmur-files-{}", std::process::id()));
        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::write(d.join("sub").join("robot arm plan.txt"), "x").unwrap();
        std::fs::write(d.join("a.txt"), "x").unwrap();
        let l = list_dir(d.to_str().unwrap()).unwrap();
        assert_eq!(l[0].name, "sub");
        assert!(l[0].dir);
        let s = search_files(d.to_str().unwrap(), "arm robot", 10);
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].ext, "txt");
        let _ = std::fs::remove_dir_all(d);
    }
}
