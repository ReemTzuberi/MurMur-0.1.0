//! "Set a timer for ten minutes", "remind me in 20 minutes to call mom".
//! Parsing is pure and tested; scheduling lives in assistant.rs.

#[derive(Debug, PartialEq, Clone)]
pub struct TimerRequest {
    pub secs: u64,
    /// What to remind about; None for a plain timer.
    pub label: Option<String>,
}

fn word_number(w: &str) -> Option<f64> {
    Some(match w {
        "a" | "an" | "one" => 1.0,
        "two" => 2.0,
        "three" => 3.0,
        "four" => 4.0,
        "five" => 5.0,
        "six" => 6.0,
        "seven" => 7.0,
        "eight" => 8.0,
        "nine" => 9.0,
        "ten" => 10.0,
        "eleven" => 11.0,
        "twelve" => 12.0,
        "fifteen" => 15.0,
        "twenty" => 20.0,
        "thirty" => 30.0,
        "forty" => 40.0,
        "forty five" | "fortyfive" => 45.0,
        "fifty" => 50.0,
        "sixty" => 60.0,
        "ninety" => 90.0,
        "half" | "half an" | "half a" => 0.5,
        _ => return w.parse::<f64>().ok(),
    })
}

fn unit_secs(w: &str) -> Option<f64> {
    Some(match w.trim_end_matches('s') {
        "second" | "sec" => 1.0,
        "minute" | "min" => 60.0,
        "hour" | "hr" => 3600.0,
        _ => return None,
    })
}

fn normalize(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '.' || c == ' ' { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .map(|w| w.trim_end_matches('.'))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Finds "<number> <unit>" (optionally "and a half") and returns (seconds, start word, end word).
fn find_duration(words: &[&str]) -> Option<(u64, usize, usize)> {
    for i in 0..words.len() {
        // two-word numbers first ("forty five", "half an")
        let candidates: Vec<(f64, usize)> = [
            (i + 1 < words.len()).then(|| format!("{} {}", words[i], words[i + 1])).and_then(|w| word_number(&w).map(|n| (n, 2))),
            word_number(words[i]).map(|n| (n, 1)),
        ]
        .into_iter()
        .flatten()
        .collect();
        for (n, used) in candidates {
            let mut j = i + used;
            if j < words.len() {
                if let Some(u) = unit_secs(words[j]) {
                    let mut secs = n * u;
                    j += 1;
                    // "an hour and a half", "2 minutes and 30 seconds"
                    if j + 2 < words.len() + 1 && words.get(j) == Some(&"and") {
                        if words.get(j + 1) == Some(&"a") && words.get(j + 2) == Some(&"half") {
                            secs += u * 0.5;
                            j += 3;
                        } else if let (Some(n2), Some(u2)) = (
                            words.get(j + 1).and_then(|w| word_number(w)),
                            words.get(j + 2).and_then(|w| unit_secs(w)),
                        ) {
                            secs += n2 * u2;
                            j += 3;
                        }
                    }
                    if secs >= 1.0 && secs <= 24.0 * 3600.0 {
                        return Some((secs.round() as u64, i, j));
                    }
                }
            }
        }
    }
    None
}

pub fn parse(text: &str) -> Option<TimerRequest> {
    let n = normalize(text);
    let words: Vec<&str> = n.split_whitespace().collect();
    let is_timer = n.contains("timer") || n.contains("countdown") || n.contains("alarm");
    let is_reminder = n.contains("remind me");
    if !is_timer && !is_reminder {
        return None;
    }
    let (secs, a, b) = find_duration(&words)?;
    if !is_reminder {
        return Some(TimerRequest { secs, label: None });
    }
    // Label: whatever follows "to"/"that"/"about" outside the duration phrase.
    let mut rest: Vec<&str> = words[..a].iter().chain(words[b..].iter()).copied().collect();
    if let Some(p) = rest.iter().position(|w| *w == "remind") {
        rest.drain(..(p + 2).min(rest.len())); // drop "... remind me"
    }
    while matches!(rest.first(), Some(&("in" | "to" | "that" | "about" | "for" | "i" | "need"))) {
        rest.remove(0);
    }
    while matches!(rest.last(), Some(&("in" | "please" | "from" | "now"))) {
        rest.pop();
    }
    let label = rest.join(" ");
    Some(TimerRequest { secs, label: (!label.is_empty()).then_some(label) })
}

/// "10 minutes", "1 hour 30 minutes", "45 seconds"
pub fn describe(secs: u64) -> String {
    let plural = |n: u64, w: &str| format!("{n} {w}{}", if n == 1 { "" } else { "s" });
    let (h, m, s) = (secs / 3600, (secs % 3600) / 60, secs % 60);
    let mut parts = vec![];
    if h > 0 {
        parts.push(plural(h, "hour"));
    }
    if m > 0 {
        parts.push(plural(m, "minute"));
    }
    if s > 0 && h == 0 {
        parts.push(plural(s, "second"));
    }
    parts.join(" ")
}

pub fn is_cancel(text: &str) -> bool {
    let n = normalize(text);
    (n.contains("cancel") || n.contains("stop") || n.contains("clear"))
        && (n.contains("timer") || n.contains("reminder") || n.contains("alarm"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(secs: u64, label: Option<&str>) -> Option<TimerRequest> {
        Some(TimerRequest { secs, label: label.map(String::from) })
    }

    #[test]
    fn timers() {
        assert_eq!(parse("Set a timer for 10 minutes."), t(600, None));
        assert_eq!(parse("timer for five minutes"), t(300, None));
        assert_eq!(parse("Set a timer for an hour and a half"), t(5400, None));
        assert_eq!(parse("start a 45 second timer"), t(45, None));
        assert_eq!(parse("set a timer for 2 minutes and 30 seconds"), t(150, None));
        assert_eq!(parse("set a timer"), None);
    }

    #[test]
    fn reminders() {
        assert_eq!(parse("Remind me in 20 minutes to call mom."), t(1200, Some("call mom")));
        assert_eq!(parse("remind me to stretch in ten minutes"), t(600, Some("stretch")));
        assert_eq!(parse("In half an hour remind me to check the oven"), t(1800, Some("check the oven")));
        assert_eq!(parse("remind me in 5 minutes"), t(300, None));
    }

    #[test]
    fn not_timers() {
        assert_eq!(parse("I spent 10 minutes on this email"), None);
        assert_eq!(parse("What time is it"), None);
    }

    #[test]
    fn describes() {
        assert_eq!(describe(600), "10 minutes");
        assert_eq!(describe(5400), "1 hour 30 minutes");
        assert_eq!(describe(45), "45 seconds");
        assert_eq!(describe(61), "1 minute 1 second");
    }

    #[test]
    fn cancel() {
        assert!(is_cancel("cancel my timer"));
        assert!(is_cancel("stop all reminders"));
        assert!(!is_cancel("stop the music"));
    }
}
