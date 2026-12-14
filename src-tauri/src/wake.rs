//! Always-on wake phrase ("hey jarvis", configurable).
//!
//! A light voice-activity detector cuts the microphone into speech segments. Each segment's
//! first couple of seconds go through the small `tiny.en` Whisper model; only when that
//! starts with the wake phrase is the whole segment transcribed with the dictation model
//! and sent to the assistant. Nothing is recorded or kept otherwise.

use crate::{assistant, audio, intent, log, stt};
use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const WAKE_MODEL: &str = "tiny.en";
const RATE: usize = 16_000;
const FRAME: usize = 480; // 30 ms
const PREROLL_FRAMES: usize = 14; // ~0.4 s kept before speech starts
const MAX_SEGMENT: usize = RATE * 15;
const WAKE_CHECK: usize = RATE * 5 / 2; // first 2.5 s

fn norm_word(w: &str) -> String {
    w.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase()
}

/// If `text` begins with the wake phrase (allowing small mishearings and a missing "hey"),
/// returns what was said after it.
pub fn wake_match(text: &str, phrase: &str) -> Option<String> {
    let phrase: Vec<String> = phrase.split_whitespace().map(norm_word).filter(|w| !w.is_empty()).collect();
    if phrase.is_empty() {
        return None;
    }
    let tokens: Vec<&str> = text.split_whitespace().collect();
    let words: Vec<String> = tokens.iter().map(|t| norm_word(t)).collect();
    // The greeting ("hey", "ok") is often misheard or dropped; the name must be there.
    let greeting = ["hey", "ok", "okay", "hi", "yo"].contains(&phrase[0].as_str()) && phrase.len() > 1;
    let core = if greeting { &phrase[1..] } else { &phrase[..] };
    const FILLERS: &[&str] = &["hey", "ok", "okay", "hi", "yo", "so", "um", "uh", "oh", "a", "hay"];
    for start in 0..words.len().min(3) {
        if !words[..start].iter().all(|w| FILLERS.contains(&w.as_str())) {
            break;
        }
        let fits = core.iter().enumerate().all(|(k, p)| {
            words.get(start + k).is_some_and(|w| intent::similar(w, p) || (p.len() >= 5 && intent::levenshtein(w, p) <= 2))
        });
        if fits {
            let rest = tokens[start + core.len()..].join(" ");
            return Some(rest.trim_start_matches([',', '.', '!', '?', ' ']).trim().to_string());
        }
    }
    None
}

/// Starts the listener if it's enabled and not already running.
pub fn ensure_running(app: &AppHandle) {
    let s = app.state::<crate::App>().store.settings();
    let a = app.state::<assistant::Assistant>();
    if !(s.assistant_enabled && s.wake_enabled) {
        a.wake_stop.store(true, Ordering::SeqCst);
        return;
    }
    if !app.state::<crate::App>().store.model_path(WAKE_MODEL).exists() {
        log("wake: tiny.en not downloaded yet; listener not started");
        return;
    }
    if a.wake_running.swap(true, Ordering::SeqCst) {
        a.wake_stop.store(false, Ordering::SeqCst);
        return;
    }
    a.wake_stop.store(false, Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = run(&app) {
            log(format!("wake listener stopped: {e}"));
            let _ = app.emit("wake-status", e);
        }
        app.state::<assistant::Assistant>().wake_running.store(false, Ordering::SeqCst);
    });
}

fn run(app: &AppHandle) -> Result<(), String> {
    let (tx, rx) = mpsc::channel::<Vec<f32>>();
    let (_stream, device_rate) = audio::open_stream(move |chunk| {
        let _ = tx.send(chunk.to_vec());
    })?;
    log(format!("wake listener on ({device_rate} Hz)"));
    let _ = app.emit("wake-status", "listening");

    let a = app.state::<assistant::Assistant>();
    let mut pending: Vec<f32> = Vec::new(); // 16 kHz samples not yet framed
    let mut preroll: VecDeque<Vec<f32>> = VecDeque::new();
    let mut segment: Vec<f32> = Vec::new();
    let (mut in_speech, mut loud_run, mut quiet_run) = (false, 0usize, 0usize);
    let mut floor = 0.004f32;

    loop {
        if a.wake_stop.load(Ordering::SeqCst) {
            log("wake listener off");
            let _ = app.emit("wake-status", "off");
            return Ok(());
        }
        let chunk = match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(c) => c,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Err("microphone disconnected".into()),
        };
        pending.extend(audio::resample_linear(&chunk, device_rate, RATE as u32));

        while pending.len() >= FRAME {
            let frame: Vec<f32> = pending.drain(..FRAME).collect();
            let level = audio::rms(&frame);
            let threshold = (floor * 3.5).max(0.012);

            // Ignore the mic while Murmur itself is talking or recording a dictation.
            let busy = a.speaking.load(Ordering::SeqCst)
                || assistant::now_ms().saturating_sub(a.last_spoke_end_ms.load(Ordering::SeqCst)) < 400
                || !matches!(*app.state::<crate::App>().mode.lock().unwrap(), crate::Mode::Idle);
            if busy {
                in_speech = false;
                segment.clear();
                preroll.clear();
                loud_run = 0;
                continue;
            }

            if !in_speech {
                floor = floor * 0.995 + level.min(0.05) * 0.005;
                preroll.push_back(frame);
                if preroll.len() > PREROLL_FRAMES {
                    preroll.pop_front();
                }
                loud_run = if level > threshold { loud_run + 1 } else { 0 };
                if loud_run >= 3 {
                    in_speech = true;
                    quiet_run = 0;
                    segment = preroll.drain(..).flatten().collect();
                }
            } else {
                segment.extend_from_slice(&frame);
                quiet_run = if level > threshold * 0.8 { 0 } else { quiet_run + 1 };
                let following = assistant::now_ms() < a.follow_until_ms.load(Ordering::SeqCst);
                let end_after = if following { 27 } else { 20 }; // 0.8 s / 0.6 s of quiet
                if quiet_run >= end_after || segment.len() >= MAX_SEGMENT {
                    in_speech = false;
                    loud_run = 0;
                    let seg = std::mem::take(&mut segment);
                    if seg.len() >= RATE * 35 / 100 {
                        on_segment(app, seg);
                    }
                }
            }
        }
    }
}

fn transcribe(app: &AppHandle, model: &str, samples: &[f32]) -> Option<String> {
    let ctx = crate::context_for(app, model).ok()?;
    stt::transcribe(&ctx, samples, true).ok().filter(|t| !t.trim().is_empty())
}

fn on_segment(app: &AppHandle, seg: Vec<f32>) {
    let a = app.state::<assistant::Assistant>();
    let s = app.state::<crate::App>().store.settings();
    let following = assistant::now_ms() < a.follow_until_ms.load(Ordering::SeqCst);

    if following {
        a.follow_until_ms.store(0, Ordering::SeqCst);
        if let Some(text) = transcribe(app, &crate::assistant_stt_model(app), &seg) {
            crate::note_voice(app, &seg);
            assistant::handle(app, text);
        }
        return;
    }

    let head = &seg[..seg.len().min(WAKE_CHECK)];
    let Some(quick) = transcribe(app, WAKE_MODEL, head) else { return };
    if wake_match(&quick, &s.wake_phrase).is_none() {
        return;
    }
    assistant::preload(app);
    // Woken: transcribe the whole thing properly with the dictation model.
    let full = transcribe(app, &crate::assistant_stt_model(app), &seg).unwrap_or(quick.clone());
    let rest = wake_match(&full, &s.wake_phrase).or_else(|| wake_match(&quick, &s.wake_phrase)).unwrap_or_default();
    log(format!("wake: '{full}'"));
    if rest.split_whitespace().count() == 0 {
        // Just the name: answer with a chime and listen for the request.
        a.follow_until_ms.store(assistant::now_ms() + 7000, Ordering::SeqCst);
        let _ = app.emit_to("hud", "chime", ());
        assistant::hud(app, "listening", None, None);
        assistant::hide_hud_later(app, 7300);
    } else {
        crate::note_voice(app, &seg);
        assistant::handle(app, rest);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wake_phrase_matching() {
        let p = "hey jarvis";
        assert_eq!(wake_match("Hey Jarvis, what's the weather like?", p).as_deref(), Some("what's the weather like?"));
        assert_eq!(wake_match("Hey, Jarvis.", p).as_deref(), Some(""));
        assert_eq!(wake_match("Jarvis open YouTube", p).as_deref(), Some("open YouTube"));
        assert_eq!(wake_match("Hey Jervis, set a timer", p).as_deref(), Some("set a timer"));
        assert_eq!(wake_match("Okay, hey Jarvis, play music", p).as_deref(), Some("play music"));
        assert_eq!(wake_match("I told Jarvis about it yesterday at lunch", p), None);
        assert_eq!(wake_match("Hey Travis, how are you", p), None);
        assert_eq!(wake_match("What's the weather", p), None);
    }

    #[test]
    fn custom_phrases() {
        assert_eq!(wake_match("Computer, lights", "computer").as_deref(), Some("lights"));
        assert_eq!(wake_match("Hey Friday what time is it", "hey friday").as_deref(), Some("what time is it"));
    }
}
