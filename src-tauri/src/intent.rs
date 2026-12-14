//! Voice commands: "open youtube", "open discord", "go to github.com", "search for …".
//!
//! A command needs either the wake word ("Murmur, open …") or a short utterance that is
//! nothing but the command ("open wikipedia"). Ordinary sentences that merely contain the
//! word "open" stay dictation.

use serde::Serialize;

#[derive(Debug, PartialEq, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Intent {
    Open { app: String },
    Search { query: String, site: Site },
    Goto { url: String },
}

#[derive(Debug, PartialEq, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Site {
    Web,
    YouTube,
    Maps,
}

/// Without the wake word, a command may be at most this many words long.
const MAX_BARE_WORDS: usize = 6;

fn normalize(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' || c == '.' { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .map(|w| w.trim_matches('.')) // "spotify." -> "spotify", but "github.com" stays intact
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_politeness(mut s: &str) -> &str {
    loop {
        let before = s;
        for p in ["please ", "can you ", "could you ", "hey ", "ok ", "okay "] {
            s = s.strip_prefix(p).unwrap_or(s);
        }
        for p in [" please", " for me", " now"] {
            s = s.strip_suffix(p).unwrap_or(s);
        }
        if s == before {
            return s.trim();
        }
    }
}

pub fn parse(transcript: &str) -> Option<Intent> {
    let n = normalize(transcript);
    let (rest, woke) = match n.strip_prefix("hey murmur ").or_else(|| n.strip_prefix("murmur ")) {
        Some(r) => (r.trim(), true),
        None => (n.as_str(), false),
    };
    let rest = strip_politeness(rest);
    // "open youtube and search for …" / "search up … on youtube" are plainly commands,
    // however long the search is
    let names_site = rest.starts_with("open ") || [" on youtube", " on maps", " on google maps", " on google"].iter().any(|s| rest.ends_with(s));
    if names_site && rest.split_whitespace().count() <= 16 {
        if let Some(found) = site_search(rest) {
            return Some(found);
        }
    }
    if !woke && rest.split_whitespace().count() > MAX_BARE_WORDS {
        return None;
    }

    if let Some(found) = site_search(rest) {
        return Some(found);
    }
    for p in ["open up ", "open ", "launch ", "start ", "run "] {
        if let Some(app) = rest.strip_prefix(p) {
            let app = app.trim_start_matches("the ").trim_start_matches("my ").trim();
            let app = app.strip_suffix(" app").unwrap_or(app).trim();
            if !app.is_empty() {
                return Some(Intent::Open { app: app.to_string() });
            }
        }
    }
    for p in ["go to ", "visit ", "navigate to ", "browse to "] {
        if let Some(site) = rest.strip_prefix(p) {
            let url = spoken_to_url(site);
            if !url.is_empty() {
                return Some(Intent::Goto { url });
            }
        }
    }
    for (p, site) in [
        ("search youtube for ", Site::YouTube),
        ("search on youtube for ", Site::YouTube),
        ("search maps for ", Site::Maps),
        ("find on maps ", Site::Maps),
        ("search for ", Site::Web),
        ("search up ", Site::Web),
        ("search ", Site::Web),
        ("google ", Site::Web),
        ("look up ", Site::Web),
    ] {
        if let Some(q) = rest.strip_prefix(p) {
            if !q.is_empty() {
                return Some(Intent::Search { query: q.to_string(), site });
            }
        }
    }
    None
}

const SEARCH_VERBS: [&str; 7] = ["search up ", "search for ", "search ", "look up ", "look for ", "find ", "play "];

/// "open youtube and search up lofi", "youtube search cats", "play lofi on youtube".
fn site_search(rest: &str) -> Option<Intent> {
    let sites = [("youtube", Site::YouTube), ("google maps", Site::Maps), ("maps", Site::Maps), ("google", Site::Web)];
    for lead in ["open up ", "open ", "go to ", "on ", ""] {
        let Some(r) = rest.strip_prefix(lead) else { continue };
        for (name, site) in sites {
            let Some(after) = r.strip_prefix(name) else { continue };
            let after = after.trim_start();
            let after = after.strip_prefix("and ").unwrap_or(after).trim_start();
            let after = after.strip_prefix("then ").unwrap_or(after);
            for v in SEARCH_VERBS {
                if let Some(q) = after.strip_prefix(v) {
                    let q = q.trim();
                    if !q.is_empty() {
                        return Some(Intent::Search { query: q.to_string(), site });
                    }
                }
            }
        }
    }
    for v in SEARCH_VERBS {
        let Some(q) = rest.strip_prefix(v) else { continue };
        for (suffix, site) in [(" on youtube", Site::YouTube), (" on google maps", Site::Maps), (" on maps", Site::Maps), (" on google", Site::Web)] {
            if let Some(q) = q.strip_suffix(suffix) {
                let q = q.trim();
                if !q.is_empty() {
                    return Some(Intent::Search { query: q.to_string(), site });
                }
            }
        }
    }
    None
}

fn spoken_to_url(s: &str) -> String {
    if let Some(url) = site_url(s) {
        return url.to_string();
    }
    let joined = s.replace(" dot ", ".").replace(' ', "");
    let host: String = joined
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-')
        .collect();
    if host.is_empty() {
        return String::new();
    }
    if host.contains('.') {
        format!("https://{host}")
    } else {
        format!("https://{host}.com")
    }
}

// ───────────────────────── what "open X" means ─────────────────────────

/// Well-known websites, by the names people say.
const SITES: &[(&str, &str)] = &[
    ("youtube", "https://www.youtube.com"),
    ("google", "https://www.google.com"),
    ("gmail", "https://mail.google.com"),
    ("google mail", "https://mail.google.com"),
    ("google maps", "https://maps.google.com"),
    ("maps", "https://maps.google.com"),
    ("google drive", "https://drive.google.com"),
    ("drive", "https://drive.google.com"),
    ("google docs", "https://docs.google.com"),
    ("google calendar", "https://calendar.google.com"),
    ("calendar", "https://calendar.google.com"),
    ("google translate", "https://translate.google.com"),
    ("translate", "https://translate.google.com"),
    ("google news", "https://news.google.com"),
    ("news", "https://news.google.com"),
    ("wikipedia", "https://www.wikipedia.org"),
    ("reddit", "https://www.reddit.com"),
    ("github", "https://github.com"),
    ("stack overflow", "https://stackoverflow.com"),
    ("netflix", "https://www.netflix.com"),
    ("amazon", "https://www.amazon.com"),
    ("ebay", "https://www.ebay.com"),
    ("twitter", "https://x.com"),
    ("x", "https://x.com"),
    ("facebook", "https://www.facebook.com"),
    ("instagram", "https://www.instagram.com"),
    ("linkedin", "https://www.linkedin.com"),
    ("tiktok", "https://www.tiktok.com"),
    ("twitch", "https://www.twitch.tv"),
    ("pinterest", "https://www.pinterest.com"),
    ("chatgpt", "https://chatgpt.com"),
    ("chat gpt", "https://chatgpt.com"),
    ("claude", "https://claude.ai"),
    ("whatsapp", "https://web.whatsapp.com"),
    ("whatsapp web", "https://web.whatsapp.com"),
    ("spotify", "https://open.spotify.com"),
    ("discord", "https://discord.com/app"),
    ("outlook", "https://outlook.live.com"),
    ("notion", "https://www.notion.so"),
    ("figma", "https://www.figma.com"),
    ("canva", "https://www.canva.com"),
    ("duolingo", "https://www.duolingo.com"),
    ("strava", "https://www.strava.com"),
    ("ynet", "https://www.ynet.co.il"),
];

/// Built-in Windows programs that have no Start menu shortcut worth searching for.
const SYSTEM_APPS: &[(&str, &str)] = &[
    ("notepad", "notepad"),
    ("calculator", "calc"),
    ("calc", "calc"),
    ("paint", "mspaint"),
    ("file explorer", "explorer"),
    ("explorer", "explorer"),
    ("files", "explorer"),
    ("my files", "explorer"),
    ("settings", "ms-settings:"),
    ("windows settings", "ms-settings:"),
    ("terminal", "wt"),
    ("command prompt", "cmd"),
    ("cmd", "cmd"),
    ("powershell", "powershell"),
    ("task manager", "taskmgr"),
    ("camera", "microsoft.windows.camera:"),
    ("browser", "https://www.google.com"),
    ("web browser", "https://www.google.com"),
    ("the browser", "https://www.google.com"),
];

fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).collect()
}

pub fn levenshtein(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut cur = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
        }
        prev = cur;
    }
    prev[b.len()]
}

/// "Close enough" for a spoken name: tolerates a slip or two in longer names.
pub fn similar(said: &str, name: &str) -> bool {
    let (a, b) = (squash(said), squash(name));
    if a == b {
        return true;
    }
    let max = match b.chars().count() {
        0..=3 => 0,
        4..=6 => 1,
        _ => 2,
    };
    max > 0 && levenshtein(&a, &b) <= max
}

fn lookup(said: &str, table: &[(&str, &'static str)]) -> Option<&'static str> {
    let s = squash(said);
    table
        .iter()
        .find(|(k, _)| squash(k) == s)
        .or_else(|| table.iter().find(|(k, _)| similar(said, k)))
        .map(|(_, v)| *v)
}

pub fn site_url(said: &str) -> Option<&'static str> {
    let said = said.trim();
    let said = said
        .strip_suffix(" website")
        .or_else(|| said.strip_suffix(" site"))
        .or_else(|| said.strip_suffix(" dot com"))
        .or_else(|| said.strip_suffix(".com"))
        .unwrap_or(said);
    lookup(said, SITES)
}

pub fn system_app(said: &str) -> Option<&'static str> {
    let s = squash(said);
    SYSTEM_APPS.iter().find(|(k, _)| squash(k) == s).map(|(_, v)| *v)
}

/// The name looks like a web address ("github.com", "bbc dot co dot uk").
pub fn domain_url(said: &str) -> Option<String> {
    let joined = said.replace(" dot ", ".").replace(' ', "");
    let ok = joined.contains('.')
        && joined.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && !joined.starts_with('.')
        && !joined.ends_with('.');
    ok.then(|| format!("https://{joined}"))
}

pub fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub fn search_url(query: &str, site: Site) -> String {
    let q = url_encode(query);
    match site {
        Site::Web => format!("https://www.google.com/search?q={q}"),
        Site::YouTube => format!("https://www.youtube.com/results?search_query={q}"),
        Site::Maps => format!("https://www.google.com/maps/search/{q}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_commands_need_no_wake_word() {
        assert_eq!(parse("Open YouTube."), Some(Intent::Open { app: "youtube".into() }));
        assert_eq!(parse("open wikipedia"), Some(Intent::Open { app: "wikipedia".into() }));
        assert_eq!(parse("Please open the Discord app"), Some(Intent::Open { app: "discord".into() }));
    }

    #[test]
    fn ordinary_sentences_stay_dictation() {
        assert_eq!(parse("I think we should open the window tomorrow morning before the meeting"), None);
        assert_eq!(parse("The store is open"), None);
        assert_eq!(parse("Thanks for the open feedback"), None);
    }

    #[test]
    fn open_a_site_and_search_it() {
        let yt = |q: &str| Some(Intent::Search { query: q.into(), site: Site::YouTube });
        assert_eq!(parse("Open YouTube and search up Petterboy"), yt("petterboy"));
        assert_eq!(parse("open youtube and search for lofi beats"), yt("lofi beats"));
        assert_eq!(parse("YouTube search cat videos"), yt("cat videos"));
        assert_eq!(parse("play lofi beats on YouTube"), yt("lofi beats"));
        assert_eq!(parse("search up pizza near me on maps"), Some(Intent::Search { query: "pizza near me".into(), site: Site::Maps }));
        assert_eq!(parse("search up the weather"), Some(Intent::Search { query: "the weather".into(), site: Site::Web }));
        assert_eq!(parse("open youtube"), Some(Intent::Open { app: "youtube".into() }));
    }

    #[test]
    fn wake_word_allows_long_commands() {
        assert_eq!(
            parse("Murmur search YouTube for relaxing piano music for studying late at night"),
            Some(Intent::Search { query: "relaxing piano music for studying late at night".into(), site: Site::YouTube })
        );
        assert_eq!(parse("Hey Murmur, launch the calculator"), Some(Intent::Open { app: "calculator".into() }));
    }

    #[test]
    fn sites_tolerate_slips() {
        assert_eq!(site_url("youtube"), Some("https://www.youtube.com"));
        assert_eq!(site_url("you tube"), Some("https://www.youtube.com"));
        assert_eq!(site_url("wikepedia"), Some("https://www.wikipedia.org"));
        assert_eq!(site_url("wikipedia website"), Some("https://www.wikipedia.org"));
        assert_eq!(site_url("gmail"), Some("https://mail.google.com"));
        assert_eq!(site_url("photoshop"), None);
        assert_eq!(site_url("xx"), None); // short names must match exactly
    }

    #[test]
    fn goto_and_domains() {
        assert_eq!(parse("go to github dot com"), Some(Intent::Goto { url: "https://github.com".into() }));
        assert_eq!(parse("go to reddit"), Some(Intent::Goto { url: "https://www.reddit.com".into() }));
        assert_eq!(domain_url("bbc dot co dot uk").as_deref(), Some("https://bbc.co.uk"));
        assert_eq!(domain_url("notepad"), None);
    }

    #[test]
    fn system_apps() {
        assert_eq!(system_app("calculator"), Some("calc"));
        assert_eq!(system_app("file explorer"), Some("explorer"));
        assert_eq!(system_app("discord"), None);
    }

    #[test]
    fn urls_are_encoded() {
        assert_eq!(search_url("a&b c", Site::Web), "https://www.google.com/search?q=a%26b+c");
    }
}
