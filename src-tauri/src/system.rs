//! Quick PC controls the assistant handles without asking the AI model:
//! volume, media keys, time and date, and spotting questions about the screen.

use enigo::{Direction, Enigo, Key, Keyboard, Settings};

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Control {
    VolumeUp,
    VolumeDown,
    Mute,
    PlayPause,
    Next,
    Previous,
}

fn normalize(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' || c == '\'' { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn parse_control(text: &str) -> Option<Control> {
    let n = normalize(text);
    let has = |w: &str| n.split(' ').any(|x| x == w) || n.contains(w);
    if n.split_whitespace().count() > 8 {
        return None;
    }
    if has("volume") || has("louder") || has("quieter") || has("softer") {
        if has("up") || has("louder") || has("raise") || has("increase") || has("turn it up") {
            return Some(Control::VolumeUp);
        }
        if has("down") || has("quieter") || has("softer") || has("lower") || has("decrease") {
            return Some(Control::VolumeDown);
        }
        if has("mute") {
            return Some(Control::Mute);
        }
    }
    if n == "louder" || n.starts_with("turn it up") {
        return Some(Control::VolumeUp);
    }
    if n == "quieter" || n.starts_with("turn it down") {
        return Some(Control::VolumeDown);
    }
    if n.starts_with("mute") || n.starts_with("unmute") {
        return Some(Control::Mute);
    }
    let media = has("music") || has("song") || has("track") || has("video") || has("playback") || n.split_whitespace().count() <= 2;
    if media {
        if n.starts_with("next") || n.starts_with("skip") {
            return Some(Control::Next);
        }
        if n.starts_with("previous") || n.starts_with("go back") || n.starts_with("last song") {
            return Some(Control::Previous);
        }
        if n.starts_with("pause") || n.starts_with("play") || n.starts_with("resume") || n.starts_with("stop the music") {
            return Some(Control::PlayPause);
        }
    }
    None
}

pub fn run_control(c: Control) -> Result<&'static str, String> {
    let mut en = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    let (key, times, said) = match c {
        Control::VolumeUp => (Key::VolumeUp, 5, "Volume up."),
        Control::VolumeDown => (Key::VolumeDown, 5, "Volume down."),
        Control::Mute => (Key::VolumeMute, 1, "Done."),
        Control::PlayPause => (Key::MediaPlayPause, 1, "Done."),
        Control::Next => (Key::MediaNextTrack, 1, "Skipping ahead."),
        Control::Previous => (Key::MediaPrevTrack, 1, "Going back."),
    };
    for _ in 0..times {
        en.key(key, Direction::Click).map_err(|e| e.to_string())?;
    }
    Ok(said)
}

/// Questions that need a look at the screen.
pub fn is_screen_question(text: &str) -> bool {
    let n = normalize(text);
    [
        "my screen",
        "the screen",
        "on screen",
        "this screen",
        "what am i looking at",
        "what's this window",
        "what is this window",
        "look at this",
        "can you see",
        "what do you see",
        "read this",
        "this page",
        "this error",
    ]
    .iter()
    .any(|p| n.contains(p))
}

#[derive(Debug, PartialEq, Clone)]
pub enum Holo {
    /// Open one of the Holo Desk windows ("youtube", "music", "weather", "apps"…).
    Panel(String),
    /// Search YouTube and play the first video inside the Holo Desk.
    Play(String),
    /// The World view (satellite globe with live layers).
    World,
    /// Fly the globe to a place: "show me Japan on the globe".
    Place(String),
    Desk,
    Face,
    Radar,
    Status,
    Close,
}

/// "Open the holo desk", "who am I?", "scan my network", "system status".
pub fn parse_holo(text: &str) -> Option<Holo> {
    let n = normalize(text);
    let any = |ws: &[&str]| ws.iter().any(|w| n.contains(w));
    let on_holo = any(&["holo desk", "holodesk", "on the holo", "in the holo", "on the hud", "in the hud", "hologram"]);
    // "show me Japan on the globe", "fly to Brazil", "take me to Iceland on the map"
    let on_globe = any(&["on the globe", "on the map", "on the world map", "on the earth"]);
    for lead in ["fly to ", "take me to ", "zoom to ", "zoom in on ", "show me ", "show ", "find "] {
        if let Some(i) = n.find(lead) {
            let rest = &n[i + lead.len()..];
            let place = rest.split(" on the ").next().unwrap_or(rest).trim();
            if !place.is_empty() && place.split_whitespace().count() <= 4 && (on_globe || lead.starts_with("fly") || lead.starts_with("take me") || lead.starts_with("zoom")) {
                return Some(Holo::Place(place.trim_start_matches("the ").to_string()));
            }
        }
    }
    if any(&["world view", "the globe", "world map", "satellite view", "earth view", "show me the world", "show the world"]) && !any(&["close", "hide"]) {
        return Some(Holo::World);
    }
    // "play lofi beats on the holo desk"
    if on_holo {
        if let Some(rest) = n.strip_prefix("play ").or_else(|| n.split_once(" play ").map(|(_, r)| r)) {
            let q = rest.split(" on the ").next().unwrap_or(rest).split(" in the ").next().unwrap_or(rest).trim();
            if !q.is_empty() {
                return Some(Holo::Play(q.to_string()));
            }
        }
    }
    // "open the youtube panel", "show the weather on the holo desk", "open the holo menu"
    let windowish = on_holo || any(&[" panel", " window", " widget", "holo menu", "hud menu"]);
    if windowish && any(&["open", "show", "bring up", "pull up", "launch"]) {
        for (word, id) in [
            ("youtube", "youtube"), ("music", "music"), ("media", "music"), ("weather", "weather"), ("forecast", "weather"),
            ("timer", "timer"), ("stopwatch", "timer"), ("notes", "notes"), ("note", "notes"), ("gauges", "system"), ("system panel", "system"),
            ("stats", "system"), ("gestures", "help"), ("menu", "apps"), ("apps", "apps"), ("everything", "apps"),
        ] {
            if n.contains(word) {
                return Some(Holo::Panel(id.to_string()));
            }
        }
    }
    if any(&["close the holo", "close holo", "close the hud", "hide the hud", "close the hologram"]) {
        return Some(Holo::Close);
    }
    if any(&["scan my network", "scan the network", "network scan", "who's on my network", "who is on my network", "devices on my network", "network radar", "scan my wifi", "scan the wifi"]) {
        return Some(Holo::Radar);
    }
    if any(&["who am i", "identify me", "recognize me", "recognise me", "face id", "scan my face", "do you know who i am"]) {
        return Some(Holo::Face);
    }
    if any(&["holo desk", "holodesk", "hologram", "holo mode", "open the hud", "show the hud", "open holo"]) {
        return Some(Holo::Desk);
    }
    if any(&["system status", "system report", "how's my computer", "how is my computer", "how's my pc", "how is my pc", "run diagnostics", "system diagnostics"]) {
        return Some(Holo::Status);
    }
    None
}

#[derive(Debug, PartialEq)]
pub enum Clock {
    Time,
    Date,
}

pub fn parse_clock(text: &str) -> Option<Clock> {
    let n = normalize(text);
    if n.split_whitespace().count() > 8 {
        return None;
    }
    if n.contains("what time") || n.contains("the time") || n == "time" {
        return Some(Clock::Time);
    }
    if n.contains("what day") || n.contains("today's date") || n.contains("the date") || n.contains("what's the date") {
        return Some(Clock::Date);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn controls() {
        assert_eq!(parse_control("Turn the volume up"), Some(Control::VolumeUp));
        assert_eq!(parse_control("volume down a bit"), Some(Control::VolumeDown));
        assert_eq!(parse_control("Louder."), Some(Control::VolumeUp));
        assert_eq!(parse_control("mute"), Some(Control::Mute));
        assert_eq!(parse_control("pause the music"), Some(Control::PlayPause));
        assert_eq!(parse_control("Next song"), Some(Control::Next));
        assert_eq!(parse_control("play"), Some(Control::PlayPause));
        assert_eq!(parse_control("What's the best way to play chess openings"), None);
        assert_eq!(parse_control("tell me about the history of music"), None);
    }

    #[test]
    fn screen_questions() {
        assert!(is_screen_question("What's on my screen?"));
        assert!(is_screen_question("Can you explain this error"));
        assert!(!is_screen_question("What's the capital of France?"));
    }

    #[test]
    fn holo_commands() {
        assert_eq!(parse_holo("Open the holo desk"), Some(Holo::Desk));
        assert_eq!(parse_holo("Who am I?"), Some(Holo::Face));
        assert_eq!(parse_holo("Jarvis, scan my network"), Some(Holo::Radar));
        assert_eq!(parse_holo("How's my computer doing?"), Some(Holo::Status));
        assert_eq!(parse_holo("Close the HUD"), Some(Holo::Close));
        assert_eq!(parse_holo("Open YouTube"), None);
        assert_eq!(parse_holo("Open the YouTube panel"), Some(Holo::Panel("youtube".into())));
        assert_eq!(parse_holo("show me the weather on the holo desk"), Some(Holo::Panel("weather".into())));
        assert_eq!(parse_holo("open the holo menu"), Some(Holo::Panel("apps".into())));
        assert_eq!(parse_holo("Jarvis, play lofi beats on the holo desk"), Some(Holo::Play("lofi beats".into())));
        assert_eq!(parse_holo("show me Japan on the globe"), Some(Holo::Place("japan".into())));
        assert_eq!(parse_holo("fly to new zealand"), Some(Holo::Place("new zealand".into())));
        assert_eq!(parse_holo("open the world view"), Some(Holo::World));
        assert_eq!(parse_holo("show me the weather on the holo desk"), Some(Holo::Panel("weather".into())));
    }

    #[test]
    fn clock() {
        assert_eq!(parse_clock("What time is it?"), Some(Clock::Time));
        assert_eq!(parse_clock("what's the date today"), Some(Clock::Date));
        assert_eq!(parse_clock("How long does it take to boil an egg"), None);
    }
}

// ───────────── screenshot (for "what's on my screen") ─────────────

/// Captures the primary screen, scaled to at most 1280 px wide, as base64 JPEG.
pub fn screenshot_jpeg_base64() -> Result<String, String> {
    use base64::Engine as _;
    let path = std::env::temp_dir().join("murmur-screen.jpg");
    capture_to(&path)?;
    let bytes = std::fs::read(&path).map_err(|e| format!("Couldn't read the screenshot: {e}"))?;
    let _ = std::fs::remove_file(&path);
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[cfg(windows)]
fn capture_to(path: &std::path::Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // PowerShell + System.Drawing: no extra dependencies. DPI-aware so the whole screen is captured.
    let script = format!(
        r#"$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -Name U -Namespace W -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][W.U]::SetProcessDPIAware()
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$full=New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($full)
$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size)
$w=[Math]::Min(1280,$b.Width); $h=[int]($b.Height*$w/$b.Width)
$small=New-Object System.Drawing.Bitmap $w,$h
$g2=[System.Drawing.Graphics]::FromImage($small)
$g2.InterpolationMode='HighQualityBicubic'
$g2.DrawImage($full,0,0,$w,$h)
$small.Save('{}',[System.Drawing.Imaging.ImageFormat]::Jpeg)"#,
        path.display().to_string().replace('\'', "''")
    );
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Couldn't take a screenshot: {e}"))?;
    if !out.status.success() || !path.exists() {
        return Err(format!("Couldn't take a screenshot: {}", String::from_utf8_lossy(&out.stderr).chars().take(200).collect::<String>()));
    }
    Ok(())
}

#[cfg(not(windows))]
fn capture_to(_path: &std::path::Path) -> Result<(), String> {
    Err("Screenshots are only supported on Windows.".into())
}
