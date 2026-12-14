mod apps;
mod assistant;
mod audio;
mod cleanup;
mod insert;
mod intent;
mod netscan;
mod store;
mod stt;
mod sysmon;
mod system;
mod timers;
mod wake;
mod wallpaper;
mod youtube;
mod world;
mod vr;
mod pc;
mod brain;
mod voiceid;
mod home;
mod commands;
mod hwscan;

use futures_util::StreamExt;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::io::Write as _;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use store::{Entry, Settings, Store};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tokio::io::AsyncWriteExt;
use whisper_rs::WhisperContext;

/// Taps shorter than this latch the recorder on (press again to stop).
const TAP_MS: u128 = 260;

enum Mode {
    Idle,
    Holding(Instant),
    Latched,
}

struct App {
    store: Store,
    mode: Mutex<Mode>,
    recorder: Mutex<Option<audio::Recorder>>,
    mic_test: Mutex<Option<audio::Recorder>>,
    whisper: Mutex<std::collections::HashMap<String, Arc<WhisperContext>>>,
    /// What the current recording is for: dictation (0) or the assistant (1).
    purpose: std::sync::atomic::AtomicU8,
    busy: AtomicBool,
    /// The window that had focus when the shortcut was pressed; text goes there.
    target: std::sync::atomic::AtomicIsize,
}

#[derive(Serialize, Clone)]
struct PillState {
    state: &'static str,
    detail: Option<String>,
}

fn set_pill(app: &AppHandle, state: &'static str, detail: Option<String>) {
    let _ = app.emit_to("pill", "pill-state", PillState { state, detail });
}

static LOG_PATH: OnceLock<std::path::PathBuf> = OnceLock::new();

/// Appends a timestamped line to murmur.log in the app data folder.
pub(crate) fn log(msg: impl AsRef<str>) {
    let Some(p) = LOG_PATH.get() else { return };
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
        let _ = writeln!(f, "{} {}", now_ms(), msg.as_ref());
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

// ───────────────────────── pill window ─────────────────────────

/// Windows shown with a raw no-activate call aren't tracked by Tauri as visible, so its
/// hide() would be a no-op. Hide them the same raw way.
pub(crate) fn hide_window(w: &tauri::WebviewWindow) {
    let h = hwnd_of(w);
    if h != 0 {
        insert::hide(h);
    } else {
        let _ = w.hide();
    }
}

fn hwnd_of(w: &tauri::WebviewWindow) -> isize {
    #[cfg(windows)]
    {
        w.hwnd().map(|h| h.0 as isize).unwrap_or(0)
    }
    #[cfg(not(windows))]
    {
        let _ = w;
        0
    }
}

fn show_pill(app: &AppHandle) {
    let Some(w) = app.get_webview_window("pill") else { return };
    if let Ok(Some(m)) = w.primary_monitor() {
        if let Ok(size) = w.outer_size() {
            let (mp, ms, scale) = (m.position(), m.size(), m.scale_factor());
            // Top centre, flush with the screen edge, like a notch.
            let _ = scale;
            let x = mp.x + (ms.width as i32 - size.width as i32) / 2;
            let _ = w.set_position(PhysicalPosition::new(x, mp.y));
        }
    }
    // Show without taking focus, so the text still goes to the app you're typing in.
    let h = hwnd_of(&w);
    if h != 0 {
        insert::show_no_activate(h);
    } else {
        let _ = w.show();
    }
}

fn hide_pill_later(app: &AppHandle, ms: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ms)).await;
        // don't hide if a new recording started in the meantime
        let st = app.state::<App>();
        let active = !matches!(*st.mode.lock().unwrap(), Mode::Idle) || st.busy.load(Ordering::SeqCst);
        if !active {
            // Let the notch tuck back up, then hide the window.
            let _ = app.emit_to("pill", "pill-state", PillState { state: "hide", detail: None });
            tokio::time::sleep(Duration::from_millis(340)).await;
            let st = app.state::<App>();
            let active = !matches!(*st.mode.lock().unwrap(), Mode::Idle) || st.busy.load(Ordering::SeqCst);
            if !active {
                if let Some(w) = app.get_webview_window("pill") {
                    hide_window(&w);
                }
            }
        }
    });
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

// ───────────────────────── hold to talk ─────────────────────────

const DICTATE: u8 = 0;
const ASSIST: u8 = 1;

fn on_press(app: &AppHandle, purpose: u8) {
    let st = app.state::<App>();
    let mut mode = st.mode.lock().unwrap();
    match *mode {
        Mode::Idle => {
            if st.busy.load(Ordering::SeqCst) {
                return; // still transcribing the last one
            }
            st.purpose.store(purpose, Ordering::SeqCst);
            if start_recording(app) {
                *mode = Mode::Holding(Instant::now());
            }
        }
        Mode::Holding(_) => {} // key auto-repeat
        Mode::Latched => {
            *mode = Mode::Idle;
            drop(mode);
            stop_and_process(app);
        }
    }
}

fn on_release(app: &AppHandle) {
    let st = app.state::<App>();
    let mut mode = st.mode.lock().unwrap();
    if let Mode::Holding(t) = *mode {
        if t.elapsed().as_millis() < TAP_MS {
            *mode = Mode::Latched;
            if st.purpose.load(Ordering::SeqCst) == DICTATE {
                set_pill(app, "latched", None);
            }
        } else {
            *mode = Mode::Idle;
            drop(mode);
            stop_and_process(app);
        }
    }
}

fn start_recording(app: &AppHandle) -> bool {
    let st = app.state::<App>();
    st.target.store(insert::foreground(), Ordering::SeqCst);
    let assist = st.purpose.load(Ordering::SeqCst) == ASSIST;
    let a = app.clone();
    match audio::Recorder::start(move |lvl| {
        let _ = a.emit("level", lvl);
    }) {
        Ok(r) => {
            *st.recorder.lock().unwrap() = Some(r);
            if assist {
                assistant::cancel(app); // pressing the key again interrupts it
                assistant::preload(app);
                let _ = app.emit_to("hud", "stop-speaking", ());
                assistant::hud(app, "listening", None, None);
            } else {
                show_pill(app);
                set_pill(app, "listening", None);
            }
            true
        }
        Err(e) => {
            show_pill(app);
            set_pill(app, "error", Some(e));
            hide_pill_later(app, 3200);
            false
        }
    }
}

fn stop_and_process(app: &AppHandle) {
    let st = app.state::<App>();
    let Some(rec) = st.recorder.lock().unwrap().take() else { return };
    if st.purpose.load(Ordering::SeqCst) == ASSIST {
        return stop_for_assistant(app, rec);
    }
    st.busy.store(true, Ordering::SeqCst);
    set_pill(app, "thinking", None);

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let t0 = Instant::now();
        let samples = tauri::async_runtime::spawn_blocking(move || rec.finish()).await.unwrap_or_default();
        let outcome = process(&app, samples, t0).await;
        match outcome {
            Ok(Outcome::Inserted { words }) => {
                set_pill(&app, "done", Some(format!("{words} word{}", if words == 1 { "" } else { "s" })));
                hide_pill_later(&app, 900);
            }
            Ok(Outcome::Command(label)) => {
                set_pill(&app, "action", Some(label));
                hide_pill_later(&app, 1400);
            }
            Ok(Outcome::Nothing) => {
                set_pill(&app, "empty", Some("Didn't catch that".into()));
                hide_pill_later(&app, 900);
            }
            Err(e) => {
                log(format!("dictation error: {e}"));
                set_pill(&app, "error", Some(e));
                hide_pill_later(&app, 3600);
            }
        }
        let _ = app.emit("history-updated", ());
        app.state::<App>().busy.store(false, Ordering::SeqCst);
    });
}

/// The assistant understands English, so its speech is always transcribed as English, with
/// the faster English-only model when the dictation model is multilingual.
pub(crate) fn assistant_stt_model(app: &AppHandle) -> String {
    let st = app.state::<App>();
    let m = st.store.settings().model;
    if !m.ends_with(".en") && st.store.model_path("base.en").exists() {
        "base.en".into()
    } else {
        m
    }
}

/// The assistant hotkey: transcribe, then hand the words to the assistant.
fn stop_for_assistant(app: &AppHandle, rec: audio::Recorder) {
    let app = app.clone();
    assistant::hud(&app, "thinking", None, None);
    tauri::async_runtime::spawn(async move {
        let a = app.clone();
        let text = tauri::async_runtime::spawn_blocking(move || {
            let samples = rec.finish();
            if samples.len() < audio::TARGET_RATE as usize / 3 {
                return Ok(String::new());
            }
            note_voice(&a, &samples);
            let model = assistant_stt_model(&a);
            let ctx = context_for(&a, &model)?;
            stt::transcribe(&ctx, &samples, true)
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
        match text {
            Ok(t) if !t.trim().is_empty() => assistant::handle(&app, t),
            Ok(_) => {
                assistant::hud(&app, "error", None, Some("I didn't catch that.".into()));
                assistant::hide_hud_later(&app, 1500);
            }
            Err(e) => {
                assistant::hud(&app, "error", None, Some(e));
                assistant::hide_hud_later(&app, 4000);
            }
        }
    });
}

enum Outcome {
    Inserted { words: usize },
    Command(String),
    Nothing,
}

fn context_for(app: &AppHandle, model: &str) -> Result<Arc<WhisperContext>, String> {
    let st = app.state::<App>();
    let mut guard = st.whisper.lock().unwrap();
    if let Some(ctx) = guard.get(model) {
        return Ok(ctx.clone());
    }
    let path = st.store.model_path(model);
    if !path.exists() {
        return Err("The speech model isn't downloaded yet. Open Murmur and finish setup.".into());
    }
    let ctx = Arc::new(stt::load(&path)?);
    guard.insert(model.to_string(), ctx.clone());
    Ok(ctx)
}

async fn process(app: &AppHandle, samples: Vec<f32>, t0: Instant) -> Result<Outcome, String> {
    let settings = app.state::<App>().store.settings();
    let audio_ms = (samples.len() as u64 * 1000) / audio::TARGET_RATE as u64;
    if audio_ms < 350 {
        return Ok(Outcome::Nothing);
    }

    let english_only = settings.model.ends_with(".en");
    let (a, model) = (app.clone(), settings.model.clone());
    let raw = tauri::async_runtime::spawn_blocking(move || {
        let ctx = context_for(&a, &model)?;
        stt::transcribe(&ctx, &samples, english_only)
    })
    .await
    .map_err(|e| e.to_string())??;

    let stt_ms = t0.elapsed().as_millis();
    log(format!("transcribed {audio_ms} ms of audio in {stt_ms} ms ({})", settings.model));
    let raw = cleanup::strip_artifacts(&raw);
    if raw.trim().is_empty() {
        return Ok(Outcome::Nothing);
    }

    // Voice commands: only when the sentence starts with the wake word.
    if settings.voice_commands {
        if let Some(it) = intent::parse(&raw) {
            let label = run_intent(&it)?;
            save_entry(app, &settings, &raw, &label, audio_ms, t0, "command");
            return Ok(Outcome::Command(label));
        }
    }

    let mut text = if settings.cleanup == "off" {
        raw.trim().to_string()
    } else {
        cleanup::clean_rules(&raw, settings.spoken_layout)
    };
    if settings.cleanup == "ollama" {
        if let Some(better) = cleanup::polish_with_ollama(&text, &settings.ollama_model).await {
            text = better;
        }
    }
    text = cleanup::apply_dictionary(&text, &settings.dictionary);
    if text.trim().is_empty() {
        return Ok(Outcome::Nothing);
    }

    let (t, restore) = (text.clone(), settings.restore_clipboard);
    let target = app.state::<App>().target.load(Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        if !insert::restore(target) {
            log("target window gone or could not be focused; pasting into the current window");
        }
        std::thread::sleep(Duration::from_millis(40));
        insert::paste(&t, restore)
    })
        .await
        .map_err(|e| e.to_string())??;

    log(format!("dictation done in {} ms (speech {stt_ms} ms, cleanup: {})", t0.elapsed().as_millis(), settings.cleanup));
    save_entry(app, &settings, &raw, &text, audio_ms, t0, "dictation");
    Ok(Outcome::Inserted { words: cleanup::word_count(&text) })
}

/// What "open X" resolves to, in order of preference.
fn resolve_open(name: &str) -> (String, Option<String>) {
    // returns (label, launch target); target None means "search the web for it"
    if let Some(t) = intent::system_app(name) {
        return (format!("Opening {name}"), Some(t.to_string()));
    }
    let shortcuts = apps::all_shortcuts();
    if let Some(p) = apps::find(name, false, &shortcuts) {
        let label = p.file_stem().and_then(|s| s.to_str()).unwrap_or(name).to_string();
        return (format!("Opening {label}"), Some(p.to_string_lossy().into_owned()));
    }
    if let Some(url) = intent::site_url(name) {
        return (format!("Opening {}", url.trim_start_matches("https://").trim_start_matches("www.")), Some(url.to_string()));
    }
    if let Some(p) = apps::find(name, true, &shortcuts) {
        let label = p.file_stem().and_then(|s| s.to_str()).unwrap_or(name).to_string();
        return (format!("Opening {label}"), Some(p.to_string_lossy().into_owned()));
    }
    if let Some(url) = intent::domain_url(name) {
        return (format!("Opening {}", url.trim_start_matches("https://")), Some(url));
    }
    (format!("Searching for {name}"), None)
}

fn run_intent(it: &intent::Intent) -> Result<String, String> {
    use intent::Intent::*;
    match it {
        Open { app } => {
            let (label, target) = resolve_open(app);
            let target = target.unwrap_or_else(|| intent::search_url(app, intent::Site::Web));
            log(format!("open '{app}' -> {target}"));
            insert::launch(&target)?;
            Ok(label)
        }
        Search { query, site } => {
            insert::launch(&intent::search_url(query, *site))?;
            Ok(format!("Searching for {query}"))
        }
        Goto { url } => {
            insert::launch(url)?;
            Ok(format!("Opening {}", url.trim_start_matches("https://").trim_start_matches("www.")))
        }
    }
}

fn save_entry(app: &AppHandle, s: &Settings, raw: &str, text: &str, audio_ms: u64, t0: Instant, kind: &str) {
    if !s.keep_history {
        return;
    }
    let _ = app.state::<App>().store.add_entry(Entry {
        id: now_ms(),
        text: text.to_string(),
        raw: raw.to_string(),
        words: cleanup::word_count(text),
        audio_ms,
        took_ms: t0.elapsed().as_millis() as u64,
        kind: kind.to_string(),
    });
}

pub(crate) fn save_assistant_entry(app: &AppHandle, asked: &str, reply: &str) {
    let s = app.state::<App>().store.settings();
    if s.keep_history {
        let _ = app.state::<App>().store.add_entry(Entry {
            id: now_ms(),
            text: reply.to_string(),
            raw: asked.to_string(),
            words: cleanup::word_count(reply),
            audio_ms: 0,
            took_ms: 0,
            kind: "assistant".into(),
        });
        let _ = app.emit("history-updated", ());
    }
}

// ───────────────────────── hotkeys ─────────────────────────

/// Registers the dictation and assistant shortcuts.
fn register_hotkeys(app: &AppHandle, s: &Settings) -> Result<(), String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    gs.register(s.hotkey.as_str()).map_err(|e| format!("That shortcut can't be used: {e}"))?;
    if s.assistant_enabled && !s.assistant_hotkey.trim().is_empty() && s.assistant_hotkey != s.hotkey {
        gs.register(s.assistant_hotkey.as_str()).map_err(|e| format!("The assistant shortcut can't be used: {e}"))?;
    }
    Ok(())
}

fn purpose_of(app: &AppHandle, shortcut: &Shortcut) -> u8 {
    let s = app.state::<App>().store.settings();
    match s.assistant_hotkey.parse::<Shortcut>() {
        Ok(a) if &a == shortcut && s.assistant_enabled => ASSIST,
        _ => DICTATE,
    }
}

// ───────────────────────── commands for the UI ─────────────────────────

#[tauri::command]
fn get_settings(st: State<App>) -> Settings {
    st.store.settings()
}

#[tauri::command]
fn save_settings(app: AppHandle, st: State<App>, settings: Settings) -> Result<Settings, String> {
    let old = st.store.settings();
    let keys_changed = old.hotkey != settings.hotkey
        || old.assistant_hotkey != settings.assistant_hotkey
        || old.assistant_enabled != settings.assistant_enabled;
    if keys_changed {
        if let Err(e) = register_hotkeys(&app, &settings) {
            let _ = register_hotkeys(&app, &old);
            return Err(e);
        }
    }
    st.store.save_settings(&settings)?;
    let _ = app.emit("settings-changed", &settings);
    wake::ensure_running(&app);
    Ok(settings)
}

/// The settings screen pauses the hotkey while the user is choosing a new one.
#[tauri::command]
fn set_hotkey_paused(app: AppHandle, st: State<App>, paused: bool) -> Result<(), String> {
    if paused {
        let _ = app.global_shortcut().unregister_all();
        Ok(())
    } else {
        register_hotkeys(&app, &st.store.settings())
    }
}

#[tauri::command]
fn get_history(st: State<App>) -> Vec<Entry> {
    st.store.history()
}

#[tauri::command]
fn delete_entry(st: State<App>, id: u64) -> Result<(), String> {
    st.store.delete_entry(id)
}

#[tauri::command]
fn clear_history(st: State<App>) -> Result<(), String> {
    st.store.clear_history()
}

#[derive(Serialize)]
struct ModelInfo {
    name: &'static str,
    label: &'static str,
    size_mb: u32,
    blurb: &'static str,
    downloaded: bool,
}

const MODELS: &[(&str, &str, u32, &str)] = &[
    ("tiny.en", "Tiny", 75, "Fastest. Fine for short, clear speech."),
    ("base.en", "Base", 142, "Balanced. The best place to start."),
    ("small.en", "Small", 466, "Most accurate English. Wants a stronger PC."),
    ("small", "Multilingual", 466, "Detects and transcribes 99 languages."),
];

#[tauri::command]
fn model_list(st: State<App>) -> Vec<ModelInfo> {
    MODELS
        .iter()
        .map(|(name, label, size_mb, blurb)| ModelInfo {
            name,
            label,
            size_mb: *size_mb,
            blurb,
            downloaded: st.store.model_path(name).exists(),
        })
        .collect()
}

#[derive(Serialize, Clone)]
struct Progress {
    name: String,
    received: u64,
    total: u64,
}

#[tauri::command]
async fn download_model(app: AppHandle, name: String) -> Result<(), String> {
    log(format!("download_model start: {name}"));
    let r = download_model_inner(app.clone(), name.clone()).await;
    log(format!("download_model end: {r:?}"));
    if r.is_ok() && name == wake::WAKE_MODEL {
        wake::ensure_running(&app);
    }
    r
}

async fn download_model_inner(app: AppHandle, name: String) -> Result<(), String> {
    if !MODELS.iter().any(|m| m.0 == name) {
        return Err("Unknown model".into());
    }
    let path = app.state::<App>().store.model_path(&name);
    if path.exists() {
        return Ok(());
    }
    let url = format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{name}.bin");
    log(format!("GET {url}"));
    let resp = reqwest::get(&url)
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Download failed. Check your connection. ({e})"))?;
    let total = resp.content_length().unwrap_or(0);
    log(format!("response ok, {total} bytes"));
    let part = path.with_extension("part");
    let mut file = tokio::fs::File::create(&part).await.map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let (mut received, mut last) = (0u64, Instant::now());
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Download interrupted: {e}"))?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        if last.elapsed() >= Duration::from_millis(120) {
            let _ = app.emit("model-progress", Progress { name: name.clone(), received, total });
            last = Instant::now();
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    if total > 0 && received != total {
        let _ = tokio::fs::remove_file(&part).await;
        return Err("Download was incomplete. Please try again.".into());
    }
    tokio::fs::rename(&part, &path).await.map_err(|e| e.to_string())?;
    let _ = app.emit("model-progress", Progress { name, received, total: received });
    Ok(())
}

/// Load the chosen model into memory ahead of the first dictation.
#[tauri::command]
async fn warm_up(app: AppHandle) -> Result<(), String> {
    let model = app.state::<App>().store.settings().model;
    log(format!("warm_up: {model}"));
    let r = tauri::async_runtime::spawn_blocking(move || context_for(&app, &model).map(|_| ()))
        .await
        .map_err(|e| e.to_string())?;
    log(format!("warm_up end: {r:?}"));
    r
}

#[tauri::command]
fn assistant_speaking(app: AppHandle, speaking: bool) {
    assistant::set_speaking(&app, speaking);
}

/// Typed questions from the Assistant page go through the same path as spoken ones.
#[tauri::command]
fn assistant_ask(app: AppHandle, text: String) {
    voiceid::set_last(voiceid::Verdict { who: "typed", score: 1.0, at: now_ms() });
    assistant::handle(&app, text);
}

#[tauri::command]
fn assistant_reset(app: AppHandle) {
    assistant::clear_history(&app);
}

#[tauri::command]
async fn ollama_status() -> assistant::OllamaStatus {
    assistant::ollama_status().await
}

#[tauri::command]
async fn ollama_pull(app: AppHandle, name: String) -> Result<(), String> {
    log(format!("ollama pull {name}"));
    let r = assistant::pull_model(app, name).await;
    log(format!("ollama pull end: {r:?}"));
    r
}

#[derive(Serialize)]
struct WakeInfo {
    running: bool,
    model_ready: bool,
}

#[tauri::command]
fn wake_info(app: AppHandle) -> WakeInfo {
    WakeInfo {
        running: app.state::<assistant::Assistant>().wake_running.load(std::sync::atomic::Ordering::SeqCst),
        model_ready: app.state::<App>().store.model_path(wake::WAKE_MODEL).exists(),
    }
}

#[tauri::command]
fn open_holo(app: AppHandle, mode: String) {
    assistant::open_holo(&app, &mode);
}

#[tauri::command]
async fn world_feed() -> world::Feed { world::feed().await }

#[tauri::command]
async fn world_planes(lat: f64, lon: f64, global: bool) -> Result<Vec<world::Plane>, String> { world::planes(lat, lon, global).await }

#[tauri::command]
async fn world_news(query: String) -> Result<Vec<world::News>, String> { world::news(&query).await }

/// A satellite close-up of a lat/lon box, as a data: URL the globe can use as a texture.
#[tauri::command]
async fn world_image(s: f64, w: f64, n: f64, e: f64, px: u32) -> Result<String, String> {
    use base64::Engine;
    let bytes = world::image(s, w, n, e, px).await?;
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[tauri::command]
fn vr_start(app: AppHandle) -> Result<vr::VrInfo, String> { vr::start(&app) }

#[tauri::command]
fn vr_stop() -> vr::VrInfo { vr::stop(); vr::status() }

#[tauri::command]
fn vr_status() -> vr::VrInfo { vr::status() }

#[tauri::command]
async fn youtube_search(query: String) -> Result<Vec<youtube::Video>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Err("Type something to search for".into());
    }
    log(format!("youtube search: {q}"));
    youtube::search(q).await
}

/// Media and volume keys for the Holo Desk music panel.
#[tauri::command]
fn pc_control(action: String) -> Result<String, String> {
    use system::Control::*;
    let c = match action.as_str() {
        "play_pause" => PlayPause,
        "next" => Next,
        "previous" => Previous,
        "volume_up" => VolumeUp,
        "volume_down" => VolumeDown,
        "mute" => Mute,
        other => return Err(format!("unknown control {other}")),
    };
    system::run_control(c).map(|s| s.to_string())
}

/// Opens an app by name ("spotify", "calculator") or a website/URL from the Holo Desk.
#[tauri::command]
fn launch_target(target: String) -> Result<String, String> {
    let t = target.trim();
    // a real file or folder (from the Files tab, a protocol step…) opens like a double-click
    if (t.contains('\\') || t.contains('/')) && std::path::Path::new(t).exists() {
        insert::open_path(t)?;
        return Ok(format!("Opened {}", std::path::Path::new(t).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| t.to_string())));
    }
    let it = if t.starts_with("http://") || t.starts_with("https://") {
        intent::Intent::Goto { url: t.to_string() }
    } else {
        intent::Intent::Open { app: t.to_lowercase() }
    };
    run_intent(&it)
}

#[tauri::command]
async fn wallpaper_set(app: AppHandle, query: String) -> Result<Option<wallpaper::Changed>, String> {
    let q = query.trim();
    let cmd = if q.is_empty() { wallpaper::Cmd::Next } else { wallpaper::Cmd::Search(q.to_string()) };
    assistant::set_wallpaper(&app, cmd).await
}

#[tauri::command]
async fn wallpaper_next(app: AppHandle) -> Result<Option<wallpaper::Changed>, String> {
    assistant::set_wallpaper(&app, wallpaper::Cmd::Next).await
}

#[tauri::command]
async fn wallpaper_undo(app: AppHandle) -> Result<Option<wallpaper::Changed>, String> {
    assistant::set_wallpaper(&app, wallpaper::Cmd::Undo).await
}

#[tauri::command]
async fn net_scan() -> Result<netscan::ScanResult, String> {
    log("network scan");
    let r = tauri::async_runtime::spawn_blocking(netscan::scan).await.map_err(|e| e.to_string())?;
    if let Ok(s) = &r {
        log(format!("network scan: {} devices in {} ms", s.devices.len(), s.took_ms));
    }
    r
}

/// Where the Holo window was before going full screen, so it can go back.
static HOLO_RESTORE: Mutex<Option<(i32, i32, u32, u32)>> = Mutex::new(None);

/// Borderless full screen that exactly covers the monitor the Holo window is on.
/// (Tauri's own fullscreen leaves gaps and offsets on undecorated windows with shadows.)
#[tauri::command]
fn holo_fullscreen(app: AppHandle) -> bool {
    let Some(w) = app.get_webview_window("main") else { return false };
    let mut saved = HOLO_RESTORE.lock().unwrap();
    if let Some((x, y, cw, ch)) = saved.take() {
        let _ = w.set_size(tauri::PhysicalSize::new(cw, ch));
        let _ = w.set_position(PhysicalPosition::new(x, y));
        let _ = w.set_shadow(true);
        return false;
    }
    if let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) {
        *saved = Some((pos.x, pos.y, size.width, size.height));
    }
    let monitor = w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let _ = w.set_shadow(false);
        let _ = w.set_position(*m.position());
        let _ = w.set_size(*m.size());
        let _ = w.set_focus();
    }
    true
}

#[tauri::command]
fn sys_stats(m: State<sysmon::Monitor>) -> sysmon::Stats {
    m.sample()
}

#[tauri::command]
fn assistant_announce(app: AppHandle, text: String) {
    assistant::announce(&app, &text);
}

#[tauri::command]
fn log_js(msg: String) {
    log(format!("[ui] {msg}"));
}

#[tauri::command]
fn mic_test_start(app: AppHandle, st: State<App>) -> Result<(), String> {
    let mut slot = st.mic_test.lock().unwrap();
    if slot.is_some() {
        return Ok(());
    }
    let a = app.clone();
    *slot = Some(audio::Recorder::start(move |lvl| {
        let _ = a.emit_to("main", "mic-level", lvl);
    })?);
    Ok(())
}

#[tauri::command]
fn mic_test_stop(st: State<App>) {
    if let Some(r) = st.mic_test.lock().unwrap().take() {
        std::thread::spawn(move || {
            let _ = r.finish();
        });
    }
}

#[tauri::command]
async fn ollama_models() -> Result<Vec<String>, String> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(2)).build().map_err(|e| e.to_string())?;
    let v: serde_json::Value = client
        .get("http://127.0.0.1:11434/api/tags")
        .send()
        .await
        .map_err(|_| "Ollama isn't running on this PC.".to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    Ok(v["models"]
        .as_array()
        .map(|a| a.iter().filter_map(|m| m["name"].as_str().map(String::from)).collect())
        .unwrap_or_default())
}

#[tauri::command]
fn open_data_dir(st: State<App>) -> Result<(), String> {
    #[cfg(windows)]
    let r = std::process::Command::new("explorer").arg(st.store.dir()).spawn();
    #[cfg(not(windows))]
    let r = std::process::Command::new("xdg-open").arg(st.store.dir()).spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

// ───────────────────────── entry point ─────────────────────────

/// Same folder Tauri's app_data_dir() resolves to (%APPDATA%\app.murmur.desktop on Windows),
/// computed without an AppHandle so state can be managed before setup runs.
pub(crate) fn data_dir() -> std::path::PathBuf {
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(std::path::PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".local/share")))
    };
    base.unwrap_or_else(std::env::temp_dir).join("app.murmur.desktop")
}

// ───────────────────────── Command center, minds, workshop, vision, home ─────────────────────────

fn note_voice(app: &AppHandle, samples: &[f32]) {
    let b = app.state::<brain::Store>().get();
    let v = voiceid::note(&b.voiceprint, b.voice_threshold, samples, now_ms());
    if !b.voiceprint.is_empty() {
        log(format!("voice id: {} ({:.2})", v.who, v.score));
    }
}

#[tauri::command]
fn brain_get(st: State<brain::Store>) -> brain::Brain {
    let mut b = st.get();
    b.voiceprint = if b.voiceprint.is_empty() { vec![] } else { vec![1.0] }; // the window only needs to know it's set
    b.home.ha_token = if b.home.ha_token.is_empty() { String::new() } else { "••••••••".into() };
    b
}

#[tauri::command]
fn brain_put(app: AppHandle, st: State<brain::Store>, kind: String, item: serde_json::Value) -> Result<serde_json::Value, String> {
    let mut item = item;
    // a masked token from brain_get means "keep the saved one"
    if kind == "home" && item["ha_token"].as_str() == Some("••••••••") {
        item["ha_token"] = serde_json::json!(st.get().home.ha_token);
    }
    let r = st.update(|b| brain::put(b, &kind, item))?;
    let _ = app.emit("brain-changed", ());
    Ok(r)
}

#[tauri::command]
fn brain_delete(app: AppHandle, st: State<brain::Store>, kind: String, id: String) -> bool {
    let r = st.update(|b| brain::delete(b, &kind, &id));
    let _ = app.emit("brain-changed", ());
    r
}

#[tauri::command]
fn brain_recall(st: State<brain::Store>, query: String) -> Vec<String> {
    brain::recall(&st.get(), &query, 8)
}

#[tauri::command]
fn mind_start(app: AppHandle, id: String, mode: String, prompt: String, context: Option<String>) {
    tauri::async_runtime::spawn(brain::mind_run(app, id, mode, prompt, context.unwrap_or_default()));
}

#[tauri::command]
fn mind_stop(id: String) {
    brain::mind_stop(&id);
}

/// "cad" (3D parts), "diagram" (blocks and wires) or "steps" (mission objectives) as JSON.
#[tauri::command]
async fn mind_json(app: AppHandle, kind: String, prompt: String, current: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    let s = app.state::<App>().store.settings();
    let (system, label) = match kind.as_str() {
        "cad" => (brain::CAD_SYSTEM, "3D model"),
        "diagram" => (brain::DIAGRAM_SYSTEM, "Blueprint"),
        "steps" => (brain::STEPS_SYSTEM, "Mission plan"),
        _ => return Err("Unknown kind".into()),
    };
    let mut p = prompt.clone();
    if let Some(c) = current.filter(|c| !c.is_null()) {
        p = format!("Current model:\n{}\n\nChange: {}", c, prompt);
    }
    let agent = brain::agent_start(&app, &kind, &format!("{label}: {}", prompt.chars().take(50).collect::<String>()));
    let r = brain::llm_json(&s.chat_model, system, &p).await;
    brain::agent_end(&app, &agent, r.is_ok(), &r.as_ref().err().cloned().unwrap_or_default());
    r
}

#[tauri::command]
fn agents_list() -> Vec<brain::Agent> {
    brain::agents()
}

#[tauri::command]
async fn predictions_now(app: AppHandle) -> Vec<brain::Suggestion> {
    let ctx = tauri::async_runtime::spawn_blocking(pc::context_now).await.unwrap_or_default();
    let b = app.state::<brain::Store>().get();
    if !b.privacy.predictions {
        return vec![];
    }
    let hour = chrono::Local::now().format("%H").to_string().parse::<usize>().unwrap_or(0);
    brain::predict(&b, hour, now_ms(), &ctx.kind)
}

#[tauri::command]
async fn context_get() -> pc::Context {
    tauri::async_runtime::spawn_blocking(pc::context_now).await.unwrap_or_default()
}

#[tauri::command]
async fn pc_windows() -> Vec<pc::Win> {
    tauri::async_runtime::spawn_blocking(pc::windows).await.unwrap_or_default()
}

#[tauri::command]
fn pc_screens() -> Vec<pc::Screen> {
    pc::screens()
}

#[tauri::command]
async fn pc_place(id: isize, place: String) -> Result<(), String> {
    let p = pc::Place::parse(&place).ok_or("Unknown place")?;
    tauri::async_runtime::spawn_blocking(move || pc::place(id, p)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pc_tile(ids: Vec<isize>, monitor: usize) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || pc::tile(&ids, monitor)).await.map_err(|e| e.to_string())?
}

/// Mouse and keyboard from the window's remote pad: "move" (dx, dy), "click", "keys", "type", "scroll".
#[tauri::command]
fn pc_input(action: String, x: Option<i32>, y: Option<i32>, text: Option<String>, button: Option<String>, double: Option<bool>) -> Result<(), String> {
    match action.as_str() {
        "move" => pc::mouse_move(x.unwrap_or(0), y.unwrap_or(0), true),
        "moveto" => pc::mouse_move(x.unwrap_or(0), y.unwrap_or(0), false),
        "click" => pc::mouse_click(button.as_deref().unwrap_or("left"), double.unwrap_or(false)),
        "scroll" => pc::scroll(y.unwrap_or(0)),
        "keys" => pc::press_keys(text.as_deref().unwrap_or("")),
        "type" => pc::type_text(text.as_deref().unwrap_or("")),
        _ => Err("Unknown input".into()),
    }
}

#[tauri::command]
fn pc_shell_risk(cmd: String) -> String {
    pc::risk(&cmd).into()
}

/// Run a PowerShell line you confirmed in the window.
#[tauri::command]
async fn pc_shell(app: AppHandle, cmd: String, cwd: Option<String>) -> Result<pc::ShellOut, String> {
    log(format!("shell (confirmed): {cmd}"));
    let agent = brain::agent_start(&app, "terminal", &cmd.chars().take(60).collect::<String>());
    let r = tauri::async_runtime::spawn_blocking(move || pc::run_shell(&cmd, cwd.as_deref(), std::time::Duration::from_secs(120))).await.map_err(|e| e.to_string())?;
    brain::agent_end(&app, &agent, r.as_ref().map(|o| o.code == 0).unwrap_or(false), &r.as_ref().map(|o| format!("exit {} in {} ms", o.code, o.ms)).unwrap_or_default());
    r
}

#[tauri::command]
async fn pc_processes(limit: Option<usize>) -> Vec<pc::Proc> {
    tauri::async_runtime::spawn_blocking(move || pc::processes(limit.unwrap_or(15))).await.unwrap_or_default()
}

#[tauri::command]
async fn pc_kill(name: String) -> Result<usize, String> {
    log(format!("end task (confirmed): {name}"));
    tauri::async_runtime::spawn_blocking(move || pc::kill(&name)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pc_health(app: AppHandle) -> Vec<pc::Finding> {
    commands::health(&app).await
}

#[tauri::command]
async fn pc_fix(app: AppHandle, action: String) -> Result<String, String> {
    log(format!("fix (confirmed): {action}"));
    commands::fix(&app, &action).await
}

#[tauri::command]
async fn pc_twin() -> Option<pc::Twin> {
    tauri::async_runtime::spawn_blocking(pc::twin).await.ok()
}

#[tauri::command]
fn fs_roots() -> Vec<pc::FileEntry> {
    pc::roots()
}

#[tauri::command]
fn fs_list(path: String) -> Result<Vec<pc::FileEntry>, String> {
    pc::list_dir(&path)
}

#[tauri::command]
async fn fs_search(root: String, query: String) -> Vec<pc::FileEntry> {
    tauri::async_runtime::spawn_blocking(move || pc::search_files(&root, &query, 60)).await.unwrap_or_default()
}

#[tauri::command]
fn protocol_run(app: AppHandle, st: State<brain::Store>, id: String) -> Result<(), String> {
    let p = st.get().protocols.into_iter().find(|p| p.id == id).ok_or("No such protocol")?;
    commands::spawn_protocol(app.clone(), p);
    Ok(())
}

/// Run a suggestion chip or a typed command quietly (falls back to the assistant).
#[tauri::command]
async fn command_run(app: AppHandle, text: String) -> Result<String, String> {
    voiceid::set_last(voiceid::Verdict { who: "typed", score: 1.0, at: now_ms() });
    commands::run_quiet(&app, &text).await
}

#[tauri::command]
async fn home_states(app: AppHandle) -> Result<Vec<home::Entity>, String> {
    let h = app.state::<brain::Store>().get().home;
    home::states(&h).await
}

#[tauri::command]
async fn home_set(app: AppHandle, id: String, on: Option<bool>, level: Option<f64>) -> Result<String, String> {
    let h = app.state::<brain::Store>().get().home;
    home::set(&h, &id, on, level).await
}

#[derive(serde::Serialize)]
struct VoiceSample {
    ok: bool,
    embedding: Vec<f32>,
    /// How well it matches the saved print (0 when none).
    score: f32,
    matched: bool,
    message: String,
}

/// Record a few seconds from the microphone and make a voiceprint of it.
#[tauri::command]
async fn voice_sample(app: AppHandle, secs: Option<f32>) -> Result<VoiceSample, String> {
    let secs = secs.unwrap_or(4.0).clamp(2.0, 8.0);
    let a = app.clone();
    let samples = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<f32>, String> {
        let rec = audio::Recorder::start(move |lvl| {
            let _ = a.emit("voice-level", lvl);
        })?;
        std::thread::sleep(std::time::Duration::from_millis((secs * 1000.0) as u64));
        Ok(rec.finish())
    })
    .await
    .map_err(|e| e.to_string())??;
    let b = app.state::<brain::Store>().get();
    match voiceid::embed(&samples) {
        Some(e) => {
            let score = if b.voiceprint.is_empty() { 0.0 } else { voiceid::similarity(&e, &b.voiceprint) };
            Ok(VoiceSample { ok: true, matched: !b.voiceprint.is_empty() && score >= b.voice_threshold, score, embedding: e, message: String::new() })
        }
        None => Ok(VoiceSample { ok: false, embedding: vec![], score: 0.0, matched: false, message: "I couldn't hear enough. Speak normally for the whole time, close to the mic.".into() }),
    }
}

#[tauri::command]
fn voice_save(app: AppHandle, st: State<brain::Store>, clips: Vec<Vec<f32>>) -> Result<f32, String> {
    let (print, thr) = voiceid::enroll(&clips).ok_or("Record at least 2 clips.")?;
    st.update(|b| {
        b.voiceprint = print;
        b.voice_threshold = thr;
    });
    let _ = app.emit("brain-changed", ());
    Ok(thr)
}

#[tauri::command]
fn voice_clear(app: AppHandle, st: State<brain::Store>) {
    st.update(|b| {
        b.voiceprint.clear();
        b.privacy.voice_lock = false;
    });
    let _ = app.emit("brain-changed", ());
}

#[derive(serde::Serialize)]
struct BuildStatus {
    folder: String,
    found: bool,
    auto: bool,
    /// "OK" / "FAILED" from the last automatic build, if any.
    result: String,
    /// Last lines of build.log.
    log_tail: Vec<String>,
    log_modified: u64,
    setup_modified: u64,
}

fn dev_folder(folder: Option<String>) -> std::path::PathBuf {
    folder.filter(|f| !f.trim().is_empty()).map(std::path::PathBuf::from).unwrap_or_else(|| pc::home().join("dev").join("murmur"))
}

/// The source folder: the one given, else the saved one, else ~/dev/murmur.
pub(crate) fn dev_dir(app: &AppHandle, folder: Option<String>) -> std::path::PathBuf {
    let saved = app.state::<brain::Store>().get().dev_folder;
    dev_folder(folder.filter(|f| !f.trim().is_empty()).or(Some(saved)))
}

/// Start a build-and-install in its own window: scripts\auto-build.cmd when present (builds,
/// installs silently and reopens Murmur), else the regular Build Murmur.bat.
pub(crate) fn start_build(dir: &std::path::Path) -> Result<(), String> {
    let auto = dir.join("scripts").join("auto-build.cmd");
    let bat = dir.join("Build Murmur.bat");
    let target = if auto.exists() { auto } else { bat };
    if !target.exists() {
        return Err(format!("There's no Build Murmur.bat in {}.", dir.display()));
    }
    log(format!("dev: building from {}", dir.display()));
    insert::open_path(&target.to_string_lossy())
}

fn mtime(p: &std::path::Path) -> u64 {
    std::fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|m| m.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Developer: where the Murmur source build stands (for rebuilding Murmur from its own source folder).
#[tauri::command]
fn dev_build_status(app: AppHandle, folder: Option<String>) -> BuildStatus {
    let dir = dev_dir(&app, folder);
    let log = dir.join("build.log");
    let tail = std::fs::read(&log).map(|b| String::from_utf8_lossy(&b[b.len().saturating_sub(6000)..]).lines().rev().filter(|l| !l.trim().is_empty()).take(8).map(String::from).collect::<Vec<_>>().into_iter().rev().collect()).unwrap_or_default();
    BuildStatus { auto: app.state::<brain::Store>().get().dev_auto_build, result: std::fs::read_to_string(dir.join("build-result.txt")).unwrap_or_default().trim().to_string(), found: dir.join("Build Murmur.bat").exists(), folder: dir.to_string_lossy().to_string(), log_tail: tail, log_modified: mtime(&log), setup_modified: mtime(&dir.join("Murmur-Setup.exe")) }
}

/// Developer: run "Build Murmur.bat" in its own window (the window asked you first).
#[tauri::command]
fn dev_build_start(app: AppHandle, folder: Option<String>) -> Result<(), String> {
    start_build(&dev_dir(&app, folder))
}

/// Hardware scan: identify a device from 1–4 pictures, look up its teardown, list what's inside.
/// Progress and the result arrive as "hwscan" events.
#[tauri::command]
fn hardware_scan(app: AppHandle, st: State<brain::Store>, id: String, images: Vec<String>, hint: Option<String>) -> Result<(), String> {
    if !st.get().privacy.camera_vision && !st.get().privacy.screen_vision {
        return Err("Vision is switched off in Privacy.".into());
    }
    tauri::async_runtime::spawn(hwscan::run(app, id, images, hint.unwrap_or_default()));
    Ok(())
}

/// Ask the vision model about the screen, a camera frame or a picture. Streams as "mind" events.
#[tauri::command]
async fn vision_ask(app: AppHandle, id: String, source: String, task: String, question: Option<String>, image: Option<String>) -> Result<(), String> {
    let b = app.state::<brain::Store>().get();
    let s = app.state::<App>().store.settings();
    let img = match source.as_str() {
        "screen" => {
            if !b.privacy.screen_vision {
                return Err("Screen vision is switched off in Privacy.".into());
            }
            // step aside so the picture shows what's behind Murmur
            let main = app.get_webview_window("main");
            if let Some(w) = &main {
                let _ = w.minimize();
            }
            tokio::time::sleep(std::time::Duration::from_millis(450)).await;
            let shot = tauri::async_runtime::spawn_blocking(system::screenshot_jpeg_base64).await.map_err(|e| e.to_string())?;
            if let Some(w) = &main {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            shot?
        }
        _ => {
            if source == "camera" && !b.privacy.camera_vision {
                return Err("Camera vision is switched off in Privacy.".into());
            }
            let raw = image.ok_or("No picture")?;
            raw.split_once(",").map(|(_, d)| d.to_string()).unwrap_or(raw)
        }
    };
    let ask = match task.as_str() {
        "read" => "Read out all the text you can see, exactly, keeping the layout with line breaks. Then one line on what it is.".to_string(),
        "errors" => "Find anything that looks wrong: error messages, warnings, broken layout, failed builds, red text. Explain each one and how to fix it.".into(),
        "objects" => "List every object you can see, each with a short description and where it is in the picture.".into(),
        "hardware" => "Identify the hardware or electronic components: name, model or part number if readable, what it does, and key specs.".into(),
        "diagram" => "Explain this diagram or technical drawing: what it shows, the parts, how they connect, any dimensions or values, and anything that looks wrong.".into(),
        "game" => "Describe what's happening in this game: which game it looks like, the situation, what's on the HUD, and a tip for what to do next.".into(),
        _ => "Describe what you see, briefly and precisely.".into(),
    };
    let prompt = match question.filter(|q| !q.trim().is_empty()) {
        Some(q) => format!("{q}\n\n({ask})"),
        None => ask,
    };
    let agent = brain::agent_start(&app, "vision", &format!("Vision: {task}"));
    let body = serde_json::json!({
        "model": s.vision_model,
        "messages": [{ "role": "user", "content": prompt, "images": [img] }],
        "stream": true,
        "keep_alive": "15m",
        "options": { "temperature": 0.2, "num_predict": 900 }
    });
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        use futures_util::StreamExt;
        let emit = |delta: &str, done: bool, error: &str| {
            let _ = app2.emit("mind", serde_json::json!({ "id": id, "delta": delta, "done": done, "error": error, "sources": [], "status": "" }));
        };
        let resp = reqwest::Client::new().post(format!("{}/api/chat", brain::OLLAMA)).json(&body).send().await;
        let resp = match resp {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                let msg = if r.status().as_u16() == 404 { format!("The vision model {} isn't downloaded. Pick one in Settings → Assistant (llava or moondream).", s.vision_model) } else { format!("Ollama said {}", r.status()) };
                emit("", true, &msg);
                brain::agent_end(&app2, &agent, false, &msg);
                return;
            }
            Err(_) => {
                emit("", true, "Ollama isn't running.");
                brain::agent_end(&app2, &agent, false, "Ollama isn't running");
                return;
            }
        };
        let mut st = resp.bytes_stream();
        let mut buf = Vec::<u8>::new();
        while let Some(Ok(chunk)) = st.next().await {
            buf.extend_from_slice(&chunk);
            while let Some(nl) = buf.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = buf.drain(..=nl).collect();
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&line) {
                    if let Some(d) = v["message"]["content"].as_str() {
                        if !d.is_empty() {
                            emit(d, false, "");
                        }
                    }
                }
            }
        }
        emit("", true, "");
        brain::agent_end(&app2, &agent, true, "");
    });
    Ok(())
}

pub fn run() {
    let dir = data_dir();
    let store = Store::new(dir.clone());
    let _ = LOG_PATH.set(dir.join("murmur.log"));
    std::panic::set_hook(Box::new(|info| log(format!("PANIC: {info}"))));
    log(format!("--- Murmur {} starting ---", env!("CARGO_PKG_VERSION")));

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| match event.state() {
                    ShortcutState::Pressed => {
                        let p = purpose_of(app, shortcut);
                        on_press(app, p)
                    }
                    ShortcutState::Released => on_release(app),
                })
                .build(),
        )
        // State is registered before any window exists, so the UI can never call a
        // command too early.
        .manage(App {
            store,
            mode: Mutex::new(Mode::Idle),
            recorder: Mutex::new(None),
            mic_test: Mutex::new(None),
            whisper: Mutex::new(std::collections::HashMap::new()),
            purpose: std::sync::atomic::AtomicU8::new(0),
            busy: AtomicBool::new(false),
            target: std::sync::atomic::AtomicIsize::new(0),
        })
        .manage(assistant::Assistant::default())
        .manage(sysmon::Monitor::default())
        .manage(brain::Store::load(&data_dir()))
        .setup(|app| {
            let settings = app.state::<App>().store.settings();

            if let Err(e) = register_hotkeys(app.handle(), &settings) {
                eprintln!("hotkey: {e}");
            }

            if let Some(pill) = app.get_webview_window("pill") {
                let _ = pill.set_ignore_cursor_events(true);
                insert::make_no_activate(hwnd_of(&pill));
            }
            if let Some(hud) = app.get_webview_window("hud") {
                let _ = hud.set_ignore_cursor_events(true);
                insert::make_no_activate(hwnd_of(&hud));
            }
            wake::ensure_running(app.handle());
            assistant::preload(app.handle());
            commands::start_loop(app.handle().clone());

            let open = MenuItem::with_id(app, "open", "Open Murmur", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Murmur", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().cloned().ok_or("missing app icon")?)
                .tooltip("Murmur")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            // Load the model in the background so the first dictation isn't slow.
            if settings.onboarded {
                let h = app.handle().clone();
                std::thread::spawn(move || {
                    let m = h.state::<App>().store.settings().model;
                    let _ = context_for(&h, &m);
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Murmur running in the tray.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            brain_get,
            brain_put,
            brain_delete,
            brain_recall,
            mind_start,
            mind_stop,
            mind_json,
            agents_list,
            predictions_now,
            context_get,
            pc_windows,
            pc_screens,
            pc_place,
            pc_tile,
            pc_input,
            pc_shell_risk,
            pc_shell,
            pc_processes,
            pc_kill,
            pc_health,
            pc_fix,
            pc_twin,
            fs_roots,
            fs_list,
            fs_search,
            protocol_run,
            command_run,
            home_states,
            home_set,
            voice_sample,
            voice_save,
            voice_clear,
            vision_ask,
            hardware_scan,
            dev_build_status,
            dev_build_start,
            get_settings,
            save_settings,
            set_hotkey_paused,
            get_history,
            delete_entry,
            clear_history,
            model_list,
            download_model,
            warm_up,
            mic_test_start,
            mic_test_stop,
            ollama_models,
            open_data_dir,
            quit_app,
            log_js,
            assistant_speaking,
            assistant_ask,
            assistant_reset,
            ollama_status,
            ollama_pull,
            wake_info,
            open_holo,
            holo_fullscreen,
            wallpaper_set,
            youtube_search,
            world_feed,
            world_planes,
            world_news,
            world_image,
            vr_start,
            vr_stop,
            vr_status,
            pc_control,
            launch_target,
            wallpaper_next,
            wallpaper_undo,
            net_scan,
            sys_stats,
            assistant_announce,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Murmur");
}
