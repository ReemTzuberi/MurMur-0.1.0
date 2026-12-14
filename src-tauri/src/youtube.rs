//! YouTube search for the Holo Desk player. Reads the public results page (no API key):
//! the page carries its results as JSON, and each video starts with a "videoRenderer".

use serde::Serialize;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Video {
    pub id: String,
    pub title: String,
    pub channel: String,
    pub length: String,
}

fn unescape(raw: &str) -> String {
    serde_json::from_str::<String>(&format!("\"{raw}\"")).unwrap_or_else(|_| raw.to_string())
}

/// Text of the first `"key":{"runs":[{"text":"…"` after `from`, within `window` bytes.
fn runs_text(s: &str, key: &str) -> Option<String> {
    let k = format!("\"{key}\":{{\"runs\":[{{\"text\":\"");
    let i = s.find(&k)? + k.len();
    let rest = &s[i..];
    let mut end = 0;
    let bytes = rest.as_bytes();
    while end < bytes.len() {
        match bytes[end] {
            b'\\' => end += 2,
            b'"' => break,
            _ => end += 1,
        }
    }
    Some(unescape(&rest[..end.min(rest.len())]))
}

pub fn parse_results(html: &str, max: usize) -> Vec<Video> {
    const MARK: &str = "\"videoRenderer\":{\"videoId\":\"";
    let mut out: Vec<Video> = Vec::new();
    let mut from = 0;
    while out.len() < max {
        let Some(i) = html[from..].find(MARK) else { break };
        let start = from + i + MARK.len();
        from = start;
        let Some(id) = html.get(start..start + 11) else { break };
        if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') || out.iter().any(|v| v.id == id) {
            continue;
        }
        // look only inside this video's own block
        let next = html[start..].find(MARK).map(|j| start + j).unwrap_or(html.len());
        let block = &html[start..next.min(start + 12_000)];
        let Some(title) = runs_text(block, "title") else { continue };
        let channel = runs_text(block, "ownerText").unwrap_or_default();
        let length = block
            .find("\"lengthText\":")
            .and_then(|k| {
                let w = &block[k..(k + 400).min(block.len())];
                let s = w.find("\"simpleText\":\"")? + 14;
                let e = w[s..].find('"')?;
                Some(w[s..s + e].to_string())
            })
            .unwrap_or_else(|| "LIVE".into());
        out.push(Video { id: id.to_string(), title, channel, length });
    }
    out
}

pub async fn search(query: &str) -> Result<Vec<Video>, String> {
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36")
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let html = client
        .get("https://www.youtube.com/results")
        .query(&[("search_query", query), ("hl", "en")])
        .send()
        .await
        .map_err(|e| format!("Couldn't reach YouTube: {e}"))?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let r = parse_results(&html, 12);
    if r.is_empty() {
        return Err("YouTube didn't return any videos".into());
    }
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_videos_from_the_page_json() {
        let html = r#"..."videoRenderer":{"videoId":"rFZHOHl-L8A","thumbnail":{},"title":{"runs":[{"text":"lofi hip hop radio 📚 beats to relax\/study to"}]},"ownerText":{"runs":[{"text":"Lofi Girl"}]}}...
        "videoRenderer":{"videoId":"CLeZyIID9Bo","title":{"runs":[{"text":"Chill \"Lofi\" Mix"}]},"lengthText":{"accessibility":{"accessibilityData":{"label":"1 hour"}},"simpleText":"1:02:03"},"ownerText":{"runs":[{"text":"Settle"}]}}
        "videoRenderer":{"videoId":"CLeZyIID9Bo","title":{"runs":[{"text":"dup"}]}}"#;
        let v = parse_results(html, 10);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0], Video { id: "rFZHOHl-L8A".into(), title: "lofi hip hop radio 📚 beats to relax/study to".into(), channel: "Lofi Girl".into(), length: "LIVE".into() });
        assert_eq!(v[1].title, "Chill \"Lofi\" Mix");
        assert_eq!(v[1].length, "1:02:03");
        assert_eq!(v[1].channel, "Settle");
    }
}
