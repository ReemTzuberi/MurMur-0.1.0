//! Turns a raw Whisper transcript into text worth typing.
//! Everything here is pure and unit-tested; the optional Ollama pass is the only I/O.

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;
use std::time::Duration;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DictEntry {
    pub from: String,
    pub to: String,
}

static ARTIFACTS: LazyLock<Regex> = LazyLock::new(|| {
    // [BLANK_AUDIO], (music), *sighs*, [Music] ...
    Regex::new(r"(?i)\[[^\]]{0,40}\]|\((?:music|applause|laughter|silence|sighs?|coughs?|noise|unintelligible|inaudible|indistinct|crosstalk|static|background|no audio|blank|speaking|foreign)[^)]*\)|\*[^*]{1,30}\*").unwrap()
});
static NEW_PARA: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i),?\s*\bnew paragraph\b[.,]?\s*").unwrap());
static NEW_LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i),?\s*\bnew line\b[.,]?\s*").unwrap());
static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[ \t]{2,}").unwrap());
static SPACE_BEFORE_PUNCT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+([,.!?;:])").unwrap());

const FILLERS: &[&str] = &["um", "umm", "uh", "uhh", "uhm", "erm", "hmm", "hm", "mm", "mmm", "ah"];

fn word_core(tok: &str) -> String {
    tok.trim_matches(|c: char| !c.is_alphanumeric() && c != '\'')
        .to_lowercase()
}

fn ends_sentence(tok: &str) -> Option<char> {
    tok.chars().last().filter(|c| matches!(c, '.' | '?' | '!'))
}

/// Remove filler words and immediate repeats ("the the"), keeping sentence punctuation.
fn drop_fillers_and_stutters(input: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for tok in input.split_whitespace() {
        let core = word_core(tok);
        if FILLERS.contains(&core.as_str()) {
            // keep a trailing sentence mark by moving it onto the previous word
            if let (Some(p), Some(prev)) = (ends_sentence(tok), out.last_mut()) {
                if ends_sentence(prev).is_none() {
                    prev.push(p);
                }
            }
            continue;
        }
        if let Some(prev) = out.last() {
            let pc = word_core(prev);
            let numeric = core.chars().all(|c| c.is_ascii_digit());
            // "had had" is real English; only collapse short function words and long stutters
            let collapsible = !core.is_empty()
                && core == pc
                && !numeric
                && ends_sentence(prev).is_none()
                && !matches!(core.as_str(), "had" | "that" | "very" | "so" | "no");
            if collapsible {
                continue;
            }
        }
        out.push(tok.to_string());
    }
    out.join(" ")
}

fn capitalize_sentences(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cap_next = true;
    for c in input.chars() {
        if cap_next && c.is_alphabetic() {
            out.extend(c.to_uppercase());
            cap_next = false;
        } else {
            out.push(c);
            if matches!(c, '.' | '?' | '!' | '\n') {
                cap_next = true;
            } else if !c.is_whitespace() && !matches!(c, '"' | '\'' | '(' | ')') {
                cap_next = false;
            }
        }
    }
    // standalone lowercase "i" -> "I"
    static I_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bi\b").unwrap());
    I_WORD.replace_all(&out, "I").into_owned()
}

/// Removes Whisper's non-speech markers ("[BLANK_AUDIO]", "(unintelligible)").
pub fn strip_artifacts(input: &str) -> String {
    ARTIFACTS.replace_all(input, " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Drops a sentence that just repeats the one before it, a sign the recogniser looped.
/// Spacing and line breaks are kept as they were.
pub fn collapse_repeats(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last = String::new();
    let mut cur = String::new();
    let mut flush = |cur: &mut String| {
        let key: String = cur.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
        if key.is_empty() {
            out.push_str(cur);
        } else if key != last {
            out.push_str(cur);
            last = key;
        }
        cur.clear();
    };
    for c in input.chars() {
        cur.push(c);
        if matches!(c, '.' | '!' | '?' | '\n') {
            flush(&mut cur);
        }
    }
    flush(&mut cur);
    drop(flush);
    out.trim_end().to_string()
}

/// Deterministic cleanup. Safe to run offline, instant.
pub fn clean_rules(input: &str, spoken_layout: bool) -> String {
    let mut t = ARTIFACTS.replace_all(input, " ").into_owned();
    if spoken_layout {
        t = NEW_PARA.replace_all(&t, "\u{1}P\u{1}").into_owned();
        t = NEW_LINE.replace_all(&t, "\u{1}L\u{1}").into_owned();
    }
    // work paragraph by paragraph so layout markers survive
    let mut result = String::new();
    for (i, chunk) in t.split('\u{1}').enumerate() {
        match (i % 2, chunk) {
            (1, "P") => result.push_str("\n\n"),
            (1, "L") => result.push('\n'),
            _ => result.push_str(&drop_fillers_and_stutters(chunk)),
        }
    }
    let result = SPACE_BEFORE_PUNCT.replace_all(&result, "$1");
    let result = SPACES.replace_all(&result, " ");
    let result: String = result
        .lines()
        .map(|l| l.trim())
        .collect::<Vec<_>>()
        .join("\n");
    collapse_repeats(&capitalize_sentences(result.trim()))
}

pub fn apply_dictionary(text: &str, dict: &[DictEntry]) -> String {
    let mut t = text.to_string();
    for e in dict {
        let from = e.from.trim();
        if from.is_empty() {
            continue;
        }
        if let Ok(re) = Regex::new(&format!(r"(?i)\b{}\b", regex::escape(from))) {
            t = re.replace_all(&t, regex::NoExpand(e.to.as_str())).into_owned();
        }
    }
    t
}

/// Optional polish through a local Ollama model. Returns None on any failure so the
/// caller keeps the rule-based text. Nothing leaves localhost.
pub async fn polish_with_ollama(text: &str, model: &str) -> Option<String> {
    if text.split_whitespace().count() < 4 {
        return None;
    }
    let prompt = format!(
        "You are a proofreader inside a dictation app. Fix grammar, punctuation and capitalization \
         of the text below. Do not add, remove or rephrase ideas. Keep names and numbers. \
         Reply with the corrected text only, no quotes, no commentary.\n\nText:\n{text}"
    );
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .ok()?;
    let resp = client
        .post("http://127.0.0.1:11434/api/generate")
        .json(&serde_json::json!({
            "model": model,
            "prompt": prompt,
            "stream": false,
            "options": { "temperature": 0.1, "num_predict": 600 }
        }))
        .send()
        .await
        .ok()?;
    let v: serde_json::Value = resp.json().await.ok()?;
    let out = v.get("response")?.as_str()?.trim().trim_matches('"').trim().to_string();
    // reject anything that looks like the model rewrote or chatted
    let (a, b) = (text.chars().count() as f32, out.chars().count() as f32);
    if out.is_empty() || b > a * 1.6 || b < a * 0.5 {
        return None;
    }
    Some(out)
}

pub fn word_count(s: &str) -> usize {
    s.split_whitespace().count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_fillers_and_capitalizes() {
        assert_eq!(
            clean_rules("um hey Maya, uh thanks for the great session", false),
            "Hey Maya, thanks for the great session"
        );
    }

    #[test]
    fn collapses_stutters_but_keeps_real_repeats() {
        assert_eq!(clean_rules("we should should go to the the park", false), "We should go to the park");
        assert_eq!(clean_rules("she had had enough", false), "She had had enough");
        assert_eq!(clean_rules("call 555 555", false), "Call 555 555");
    }

    #[test]
    fn strips_whisper_artifacts() {
        assert_eq!(clean_rules("[BLANK_AUDIO]", false), "");
        assert_eq!(clean_rules("Sounds good. [Music] See you.", false), "Sounds good. See you.");
    }

    #[test]
    fn spoken_layout_commands() {
        assert_eq!(
            clean_rules("Dear team. New paragraph. We shipped it. New line. Thanks", true),
            "Dear team.\n\nWe shipped it.\nThanks"
        );
        // off by default: the words stay
        assert!(clean_rules("add a new line here", false).contains("new line"));
    }

    #[test]
    fn drops_repeated_sentences_and_noise_markers() {
        assert_eq!(
            clean_rules("Searching eating for those dayniks. Searching eating for those dayniks.", false),
            "Searching eating for those dayniks."
        );
        assert_eq!(strip_artifacts("(unintelligible)"), "");
        assert_eq!(strip_artifacts("Hello (inaudible) there"), "Hello there");
    }

    #[test]
    fn fixes_lowercase_i() {
        assert_eq!(clean_rules("i think i can", false), "I think I can");
    }

    #[test]
    fn filler_sentence_mark_is_kept() {
        assert_eq!(clean_rules("That works. Um. Next topic", false), "That works. Next topic");
    }

    #[test]
    fn collapses_a_looping_question() {
        let looped = "I'm not sure. I'm not honest. I'm not honest. I'm not honest. I'm not honest.";
        assert_eq!(collapse_repeats(looped), "I'm not sure. I'm not honest.");
    }

    #[test]
    fn dictionary_whole_word_case_insensitive() {
        let d = vec![DictEntry { from: "tauri".into(), to: "Tauri".into() }];
        assert_eq!(apply_dictionary("built with tauri and tauris", &d), "built with Tauri and tauris");
    }
}
