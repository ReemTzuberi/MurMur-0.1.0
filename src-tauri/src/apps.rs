//! Finds installed apps by the name people say, using the Start menu and desktop shortcuts.

use crate::intent::similar;
use std::path::{Path, PathBuf};

fn shortcut_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    if let Some(p) = env("ProgramData") {
        dirs.push(p.join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    if let Some(p) = env("APPDATA") {
        dirs.push(p.join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    if let Some(p) = env("USERPROFILE") {
        dirs.push(p.join("Desktop"));
    }
    if let Some(p) = env("PUBLIC") {
        dirs.push(p.join("Desktop"));
    }
    dirs
}

fn collect(dir: &Path, depth: u8, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            if depth < 4 {
                collect(&p, depth + 1, out);
            }
            continue;
        }
        let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
        if ext != "lnk" && ext != "url" {
            continue;
        }
        let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else { continue };
        let name = stem.to_lowercase();
        if ["uninstall", "readme", "documentation", "release notes", "help", "license"]
            .iter()
            .any(|bad| name.contains(bad))
        {
            continue;
        }
        out.push((name, p));
    }
}

pub fn all_shortcuts() -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    for d in shortcut_dirs() {
        collect(&d, 0, &mut out);
    }
    out
}

/// How well a shortcut name matches what was said. Lower is better; None means no match.
pub fn score(said: &str, name: &str, fuzzy: bool) -> Option<u8> {
    let said = said.trim();
    if said.len() < 2 {
        return None;
    }
    if name == said {
        return Some(0);
    }
    let words: Vec<&str> = name.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    if name.starts_with(said) && said.len() >= 3 {
        return Some(1);
    }
    // "steam" matches "steam (runtime)"; "visual studio code" matches "visual studio code - insiders"
    if words.first().is_some_and(|w| *w == said) {
        return Some(1);
    }
    if said.len() >= 4 && words.iter().any(|w| *w == said) {
        return Some(2);
    }
    if fuzzy && (similar(said, name) || words.iter().any(|w| w.len() >= 5 && similar(said, w))) {
        return Some(3);
    }
    None
}

/// Best shortcut for the spoken name. `fuzzy` also allows small misspellings.
pub fn find(said: &str, fuzzy: bool, shortcuts: &[(String, PathBuf)]) -> Option<PathBuf> {
    shortcuts
        .iter()
        .filter_map(|(name, path)| score(said, name, fuzzy).map(|s| (s, name.len(), path)))
        .min_by_key(|(s, len, _)| (*s, *len))
        .map(|(_, _, p)| p.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(names: &[&str]) -> Vec<(String, PathBuf)> {
        names.iter().map(|n| (n.to_string(), PathBuf::from(format!("{n}.lnk")))).collect()
    }

    #[test]
    fn picks_the_best_shortcut() {
        let l = list(&["discord", "steam", "visual studio code", "google chrome", "obs studio", "spotify"]);
        assert_eq!(find("discord", false, &l), Some(PathBuf::from("discord.lnk")));
        assert_eq!(find("chrome", false, &l), Some(PathBuf::from("google chrome.lnk")));
        assert_eq!(find("visual studio", false, &l), Some(PathBuf::from("visual studio code.lnk")));
        assert_eq!(find("obs", false, &l), Some(PathBuf::from("obs studio.lnk")));
        assert_eq!(find("discrod", false, &l), None);
        assert_eq!(find("discrod", true, &l), Some(PathBuf::from("discord.lnk")));
        assert_eq!(find("photoshop", true, &l), None);
    }
}
