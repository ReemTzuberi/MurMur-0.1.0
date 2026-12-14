//! Settings and history, stored as plain JSON next to the app data. No database, no cloud.

use crate::cleanup::DictEntry;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// A face the Holo window can recognise. Only the numeric face signature is kept, no image.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct FaceEntry {
    pub name: String,
    pub embedding: Vec<f32>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub hotkey: String,
    pub model: String,
    /// "rules" | "ollama" | "off"
    pub cleanup: String,
    pub ollama_model: String,
    pub spoken_layout: bool,
    pub voice_commands: bool,
    pub keep_history: bool,
    pub restore_clipboard: bool,
    pub onboarded: bool,
    pub dictionary: Vec<DictEntry>,

    // ── assistant ──
    pub assistant_enabled: bool,
    pub assistant_name: String,
    /// How the assistant addresses you ("sir", "ma'am", your name, or empty).
    pub address: String,
    pub wake_enabled: bool,
    pub wake_phrase: String,
    pub assistant_hotkey: String,
    pub chat_model: String,
    pub vision_model: String,
    /// Windows voice name; empty picks a British voice automatically.
    pub voice: String,
    pub voice_rate: f32,
    /// Keep listening for a few seconds after a reply, without the wake word.
    pub follow_up: bool,

    // ── look ──
    /// "auto" (follow Windows), "light", "dark", "midnight", "forest", "sunset", "mono"
    pub theme: String,

    // ── profile (local only) ──
    pub profile_name: String,
    /// Small JPEG as a data: URL, or empty for initials.
    pub profile_avatar: String,
    pub profile_color: String,
    /// Free text the assistant may use to personalise answers.
    pub profile_about: String,
    pub profile_created: u64,
    pub faces: Vec<FaceEntry>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            hotkey: "shift+F4".into(),
            model: "base.en".into(),
            cleanup: "rules".into(),
            ollama_model: "llama3.2:3b".into(),
            spoken_layout: true,
            voice_commands: true,
            keep_history: true,
            restore_clipboard: true,
            onboarded: false,
            dictionary: vec![],
            assistant_enabled: true,
            assistant_name: "Jarvis".into(),
            address: "sir".into(),
            wake_enabled: true,
            wake_phrase: "hey jarvis".into(),
            assistant_hotkey: "shift+F5".into(),
            chat_model: "llama3.2:3b".into(),
            vision_model: "qwen2.5vl:3b".into(),
            voice: String::new(),
            voice_rate: 1.0,
            follow_up: true,
            theme: "auto".into(),
            profile_name: String::new(),
            profile_avatar: String::new(),
            profile_color: "#0a74ff".into(),
            profile_about: String::new(),
            profile_created: 0,
            faces: vec![],
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Entry {
    pub id: u64,
    pub text: String,
    pub raw: String,
    pub words: usize,
    /// length of the recording, ms
    pub audio_ms: u64,
    /// time spent transcribing + cleaning, ms
    pub took_ms: u64,
    /// "dictation" | "command" | "assistant" (raw = what you asked, text = the reply)
    pub kind: String,
}

pub struct Store {
    dir: PathBuf,
}

const HISTORY_CAP: usize = 5000;

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(dir.join("models"));
        Self { dir }
    }
    pub fn dir(&self) -> &Path {
        &self.dir
    }
    pub fn model_path(&self, name: &str) -> PathBuf {
        self.dir.join("models").join(format!("ggml-{name}.bin"))
    }

    fn read<T: for<'de> Deserialize<'de>>(&self, file: &str) -> Option<T> {
        serde_json::from_slice(&fs::read(self.dir.join(file)).ok()?).ok()
    }
    /// Write to a temp file then rename, so a crash can never leave half a file.
    fn write<T: Serialize>(&self, file: &str, v: &T) -> Result<(), String> {
        let tmp = self.dir.join(format!("{file}.tmp"));
        let data = serde_json::to_vec_pretty(v).map_err(|e| e.to_string())?;
        fs::write(&tmp, data).map_err(|e| e.to_string())?;
        fs::rename(&tmp, self.dir.join(file)).map_err(|e| e.to_string())
    }

    pub fn settings(&self) -> Settings {
        self.read("settings.json").unwrap_or_default()
    }
    pub fn save_settings(&self, s: &Settings) -> Result<(), String> {
        self.write("settings.json", s)
    }
    pub fn history(&self) -> Vec<Entry> {
        self.read("history.json").unwrap_or_default()
    }
    pub fn add_entry(&self, e: Entry) -> Result<(), String> {
        let mut h = self.history();
        h.insert(0, e);
        h.truncate(HISTORY_CAP);
        self.write("history.json", &h)
    }
    pub fn delete_entry(&self, id: u64) -> Result<(), String> {
        let mut h = self.history();
        h.retain(|e| e.id != id);
        self.write("history.json", &h)
    }
    pub fn clear_history(&self) -> Result<(), String> {
        self.write("history.json", &Vec::<Entry>::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("murmur-test-{}", std::process::id() as u128 * 7919 + rand_id()));
        let _ = fs::remove_dir_all(&d);
        d
    }
    fn rand_id() -> u128 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    }

    #[test]
    fn defaults_when_missing_and_partial_files_load() {
        let s = Store::new(tmp());
        assert_eq!(s.settings().model, "base.en");
        fs::write(s.dir().join("settings.json"), br#"{"model":"tiny.en"}"#).unwrap();
        let loaded = s.settings();
        assert_eq!(loaded.model, "tiny.en");
        assert!(loaded.voice_commands); // missing fields fall back to defaults
    }

    #[test]
    fn history_roundtrip_delete_and_cap() {
        let s = Store::new(tmp());
        for i in 0..3u64 {
            s.add_entry(Entry { id: i, text: format!("t{i}"), raw: "".into(), words: 1, audio_ms: 1, took_ms: 1, kind: "dictation".into() }).unwrap();
        }
        assert_eq!(s.history()[0].id, 2); // newest first
        s.delete_entry(1).unwrap();
        assert_eq!(s.history().len(), 2);
        s.clear_history().unwrap();
        assert!(s.history().is_empty());
    }
}
