//! "Change my wallpaper to a beach" — finds a photo on Wikimedia Commons (free, no key),
//! downloads it and sets it as the Windows desktop background. "Not that one" picks the next
//! result, "put my old wallpaper back" restores the one from before.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Debug, PartialEq, Clone)]
pub enum Cmd {
    /// Search for this and set the first good photo.
    Search(String),
    /// A different photo for the last search.
    Next,
    /// Put back the wallpaper from before Murmur changed it.
    Undo,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Photo {
    pub title: String,
    pub full: String,
    pub thumb: String,
    pub page: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Serialize, Debug)]
pub struct Changed {
    pub query: String,
    pub photo: Photo,
    pub path: String,
}

struct State {
    query: String,
    results: Vec<Photo>,
    index: usize,
    changed_at: Option<Instant>,
    original: Option<String>,
}

static STATE: Mutex<State> = Mutex::new(State { query: String::new(), results: Vec::new(), index: 0, changed_at: None, original: None });

fn normalize(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '\'' || c == ' ' { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Whether a wallpaper was changed in the last two minutes, so "another one" means a wallpaper.
pub fn recently_changed() -> bool {
    STATE.lock().map(|s| s.changed_at.is_some_and(|t| t.elapsed() < Duration::from_secs(120))).unwrap_or(false)
}

const NOUNS: [&str; 6] = ["wallpaper", "background", "desktop picture", "desktop image", "desktop photo", "backdrop"];
const FILLER: [&str; 24] = [
    "please", "jarvis", "for me", "something about", "something with", "something like", "something", "some", "a photo of", "a picture of",
    "an image of", "photo of", "picture of", "image of", "photo", "picture", "image", "pic of", "one of", "one with", "the", "a", "an", "nice",
];

/// Turns the rest of a request into a search: "a view of the mountains" → "mountains view".
fn clean_query(rest: &str) -> String {
    let mut words: Vec<&str> = rest.split_whitespace().collect();
    // drop leading filler, repeatedly ("to a photo of the beach")
    loop {
        let joined = words.join(" ");
        let mut cut = 0;
        for f in ["to", "into", "with", "of", "as", "be", "showing", "with a", "to be"].iter().chain(FILLER.iter()) {
            let fw: Vec<&str> = f.split(' ').collect();
            if words.len() > fw.len() && words[..fw.len()] == fw[..] {
                cut = fw.len();
                break;
            }
        }
        if cut == 0 || joined.is_empty() {
            break;
        }
        words.drain(..cut);
    }
    let mut q = words.join(" ");
    for _ in 0..3 {
        for tail in [" please", " for me", " now", " instead", " jarvis", " photo", " photos", " picture", " pictures", " image", " images", " pic", " wallpaper", " background", " one"] {
            if let Some(s) = q.strip_suffix(tail) {
                q = s.to_string();
            }
        }
    }
    if let Some(rest) = q.strip_prefix("view of ") {
        q = format!("{} view", rest.trim_start_matches("the "));
    }
    q.trim().to_string()
}

pub fn parse(text: &str) -> Option<Cmd> {
    let n = normalize(text);
    let n = n.trim_start_matches("hey jarvis ").trim_start_matches("jarvis ");
    let any = |ws: &[&str]| ws.iter().any(|w| n.contains(w));
    let has_noun = NOUNS.iter().any(|w| n.contains(w));

    if has_noun && any(&["put back", "change back", "old wallpaper", "old background", "previous", "restore", "undo", "original", "go back"]) {
        return Some(Cmd::Undo);
    }
    if has_noun {
        let verbs = ["change", "set", "make", "put", "give me", "switch", "find", "use", "show", "update", "new", "different", "another", "random"];
        if !any(&verbs) {
            return None;
        }
        // whatever comes after the noun is the subject: "change my wallpaper to a beach photo"
        let mut rest = "";
        for noun in NOUNS {
            if let Some(i) = n.find(noun) {
                rest = &n[i + noun.len()..];
                break;
            }
        }
        let mut q = clean_query(rest);
        // "set a beach photo as my wallpaper" — the subject came first
        if q.is_empty() {
            let before = NOUNS.iter().filter_map(|w| n.find(w)).min().map(|i| &n[..i]).unwrap_or("");
            let mut b = before.to_string();
            for v in ["change", "set", "make", "put", "use", "give me", "find", "show"] {
                if let Some(i) = b.find(v) {
                    b = b[i + v.len()..].to_string();
                }
            }
            let b = b.trim();
            q = clean_query(b.trim_end_matches(" as my").trim_end_matches(" as the").trim_end_matches(" as").trim_end_matches(" my").trim_end_matches(" for my"));
        }
        if q.is_empty() || ["new", "different", "another", "random", "one", "else", "something else"].contains(&q.as_str()) {
            return Some(Cmd::Next);
        }
        return Some(Cmd::Search(q));
    }

    // Follow-ups right after a change: "it's not so good", "something about nature".
    if recently_changed() {
        if any(&["not so good", "not good", "don't like", "do not like", "another one", "next one", "different one", "something else", "try again", "another", "next", "not that one", "ugly", "boring"])
            && !any(&["about", "with", "of "])
        {
            return Some(Cmd::Next);
        }
        for lead in ["something about ", "something with ", "something like ", "how about ", "what about ", "maybe ", "try ", "make it ", "show me ", "something "] {
            if let Some(i) = n.find(lead) {
                let q = clean_query(&n[i + lead.len()..]);
                if !q.is_empty() && q.split_whitespace().count() <= 6 {
                    return Some(Cmd::Search(q));
                }
            }
        }
    }
    None
}

// ───────────── search ─────────────

#[derive(Deserialize)]
struct ApiResp {
    query: Option<ApiQuery>,
}
#[derive(Deserialize)]
struct ApiQuery {
    pages: std::collections::HashMap<String, ApiPage>,
}
#[derive(Deserialize)]
struct ApiPage {
    title: String,
    #[serde(default)]
    index: u32,
    #[serde(default)]
    imageinfo: Vec<ApiInfo>,
}
#[derive(Deserialize)]
struct ApiInfo {
    width: u32,
    height: u32,
    #[serde(default)]
    thumburl: Option<String>,
    url: String,
    #[serde(default)]
    descriptionurl: String,
    #[serde(default)]
    mime: String,
}

/// Picks wide, big photos out of a Commons API answer, best first.
pub fn parse_results(json: &str) -> Vec<Photo> {
    let Ok(r) = serde_json::from_str::<ApiResp>(json) else { return vec![] };
    let Some(q) = r.query else { return vec![] };
    let mut pages: Vec<ApiPage> = q.pages.into_values().collect();
    pages.sort_by_key(|p| p.index);
    pages
        .into_iter()
        .filter_map(|p| {
            let i = p.imageinfo.into_iter().next()?;
            let ratio = i.width as f32 / i.height.max(1) as f32;
            if i.width < 1600 || !(1.25..=2.6).contains(&ratio) || !(i.mime == "image/jpeg" || i.mime == "image/png" || i.mime.is_empty()) {
                return None;
            }
            let full = i.thumburl.clone().unwrap_or_else(|| i.url.clone());
            let thumb = thumb_of(&full);
            let title = p.title.trim_start_matches("File:").rsplit_once('.').map(|(a, _)| a).unwrap_or(&p.title).replace('_', " ");
            Some(Photo { title, full, thumb, page: i.descriptionurl, width: i.width, height: i.height })
        })
        .collect()
}

/// ".../3840px-Name.jpg?..." → ".../500px-Name.jpg?..." (a size Commons keeps cached).
fn thumb_of(url: &str) -> String {
    if let Some(i) = url.find("/thumb/") {
        if let Some(j) = url[i..].rfind("px-") {
            let start = url[..i + j].rfind('/').unwrap_or(i + j);
            return format!("{}/500{}", &url[..start], &url[i + j..]);
        }
    }
    url.to_string()
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Murmur/1.0 (desktop voice assistant; wallpaper search)")
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(40))
        .build()
        .map_err(|e| e.to_string())
}

async fn search(q: &str) -> Result<Vec<Photo>, String> {
    let c = client()?;
    let mut out: Vec<Photo> = Vec::new();
    // Curated "quality images" first, then everything.
    for extra in [" incategory:Quality_images", ""] {
        let term = format!("{q} filetype:bitmap{extra}");
        let resp = c
            .get("https://commons.wikimedia.org/w/api.php")
            .query(&[
                ("action", "query"), ("format", "json"), ("generator", "search"), ("gsrnamespace", "6"), ("gsrsearch", term.as_str()),
                ("gsrlimit", "40"), ("prop", "imageinfo"), ("iiprop", "url|size|mime"), ("iiurlwidth", "2560"),
            ])
            .send()
            .await
            .map_err(|e| format!("Couldn't reach Wikimedia: {e}"))?;
        let body = resp.text().await.map_err(|e| e.to_string())?;
        for p in parse_results(&body) {
            if !out.iter().any(|o| o.full == p.full) {
                out.push(p);
            }
        }
        if out.len() >= 8 {
            break;
        }
    }
    Ok(out)
}

// ───────────── Windows ─────────────

#[cfg(windows)]
fn current() -> Option<String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETDESKWALLPAPER};
    let mut buf = [0u16; 1024];
    let ok = unsafe { SystemParametersInfoW(SPI_GETDESKWALLPAPER, buf.len() as u32, buf.as_mut_ptr().cast(), 0) };
    if ok == 0 {
        return None;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
    let s = String::from_utf16_lossy(&buf[..len]);
    (!s.is_empty()).then_some(s)
}
#[cfg(not(windows))]
fn current() -> Option<String> {
    None
}

#[cfg(windows)]
fn apply(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPIF_SENDCHANGE, SPIF_UPDATEINIFILE, SPI_SETDESKWALLPAPER};
    // "Fill" so any photo covers the screen.
    for (k, v) in [("WallpaperStyle", "10"), ("TileWallpaper", "0")] {
        let _ = std::process::Command::new("reg")
            .args(["add", r"HKCU\Control Panel\Desktop", "/v", k, "/t", "REG_SZ", "/d", v, "/f"])
            .creation_flags(0x0800_0000)
            .output();
    }
    let wide: Vec<u16> = path.as_os_str().to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect();
    let ok = unsafe { SystemParametersInfoW(SPI_SETDESKWALLPAPER, 0, wide.as_ptr() as *mut _, SPIF_UPDATEINIFILE | SPIF_SENDCHANGE) };
    if ok == 0 {
        return Err("Windows refused the new wallpaper".into());
    }
    Ok(())
}
#[cfg(not(windows))]
fn apply(_path: &Path) -> Result<(), String> {
    Err("Wallpapers can only be changed on Windows".into())
}

async fn download(p: &Photo, dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let bytes = client()?.get(&p.full).send().await.map_err(|e| format!("Download failed: {e}"))?.error_for_status().map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() < 20_000 {
        return Err("That image didn't download properly".into());
    }
    let ext = if p.full.to_lowercase().contains(".png") { "png" } else { "jpg" };
    let path = dir.join(format!("wallpaper-{}.{ext}", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    // keep only the newest few
    if let Ok(rd) = std::fs::read_dir(dir) {
        let mut files: Vec<_> = rd.flatten().filter(|e| e.file_name().to_string_lossy().starts_with("wallpaper-")).collect();
        files.sort_by_key(|e| e.file_name());
        let keep = files.len().saturating_sub(6);
        for f in files.into_iter().take(keep) {
            let _ = std::fs::remove_file(f.path());
        }
    }
    Ok(path)
}

/// Runs a wallpaper command. Returns what changed (None for an undo).
pub async fn run(cmd: Cmd, dir: &Path) -> Result<Option<Changed>, String> {
    if cmd == Cmd::Undo {
        let original = STATE.lock().unwrap().original.clone().ok_or("I haven't changed your wallpaper yet")?;
        apply(Path::new(&original))?;
        STATE.lock().unwrap().changed_at = None;
        return Ok(None);
    }
    let (query, start) = match cmd {
        Cmd::Search(q) => {
            let results = search(&q).await?;
            if results.is_empty() {
                return Err(format!("I couldn't find a good photo of {q}"));
            }
            {
                let mut st = STATE.lock().unwrap();
                st.query = q.clone();
                st.results = results;
                st.index = 0;
            }
            (q, 0)
        }
        Cmd::Next => {
            let next = {
                let st = STATE.lock().unwrap();
                (!st.results.is_empty()).then(|| (st.query.clone(), (st.index + 1) % st.results.len()))
            };
            match next {
                Some(v) => v,
                None => return Box::pin(run(Cmd::Search("landscape nature".into()), dir)).await,
            }
        }
        Cmd::Undo => unreachable!(),
    };
    // Try up to three photos in case one fails to download.
    let mut last_err = String::new();
    for k in 0..3 {
        let (photo, idx) = {
            let st = STATE.lock().unwrap();
            if st.results.is_empty() {
                break;
            }
            let i = (start + k) % st.results.len();
            (st.results[i].clone(), i)
        };
        match download(&photo, dir).await {
            Ok(path) => {
                {
                    let mut st = STATE.lock().unwrap();
                    if st.original.is_none() {
                        st.original = current().filter(|c| !c.contains("wallpaper-"));
                    }
                }
                apply(&path)?;
                let mut st = STATE.lock().unwrap();
                st.index = idx;
                st.changed_at = Some(Instant::now());
                return Ok(Some(Changed { query, photo, path: path.to_string_lossy().into_owned() }));
            }
            Err(e) => last_err = e,
        }
    }
    Err(if last_err.is_empty() { "No photos to choose from".into() } else { last_err })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_requests() {
        assert_eq!(parse("Change my desktop background to a beach photo"), Some(Cmd::Search("beach".into())));
        assert_eq!(parse("Jarvis, change the wallpaper to a view of the mountains"), Some(Cmd::Search("mountains view".into())));
        assert_eq!(parse("set my wallpaper to something about nature please"), Some(Cmd::Search("nature".into())));
        assert_eq!(parse("Set a sunset photo as my wallpaper"), Some(Cmd::Search("sunset".into())));
        assert_eq!(parse("give me a new wallpaper"), Some(Cmd::Next));
        assert_eq!(parse("put my old wallpaper back"), Some(Cmd::Undo));
        assert_eq!(parse("what's the weather like"), None);
        assert_eq!(parse("it's not so good"), None); // no change yet, so not about wallpapers

        // follow-ups right after a change
        STATE.lock().unwrap().changed_at = Some(Instant::now());
        assert_eq!(parse("It's not so good"), Some(Cmd::Next));
        assert_eq!(parse("hmm, something about nature"), Some(Cmd::Search("nature".into())));
        assert_eq!(parse("another one"), Some(Cmd::Next));
        STATE.lock().unwrap().changed_at = None;
    }

    #[test]
    fn picks_wide_photos() {
        let json = r#"{"query":{"pages":{
          "1":{"title":"File:Kitesurfer at sunset.jpg","index":2,"imageinfo":[{"width":5500,"height":2319,"thumburl":"https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6a/K.jpg/3840px-K.jpg?x=1","url":"https://upload.wikimedia.org/k.jpg","descriptionurl":"https://commons.wikimedia.org/wiki/File:K.jpg","mime":"image/jpeg"}]},
          "2":{"title":"File:Portrait.jpg","index":1,"imageinfo":[{"width":2000,"height":3000,"url":"https://u/p.jpg","mime":"image/jpeg"}]},
          "3":{"title":"File:Bali_sunset.jpg","index":1,"imageinfo":[{"width":5253,"height":3507,"thumburl":"https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e0/B.jpg/3840px-B.jpg","url":"https://u/b.jpg","mime":"image/jpeg"}]}
        }}}"#;
        let r = parse_results(json);
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].title, "Bali sunset");
        assert_eq!(r[0].thumb, "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e0/B.jpg/500px-B.jpg");
        assert!(r[1].thumb.contains("/500px-K.jpg?x=1"));
    }
}
