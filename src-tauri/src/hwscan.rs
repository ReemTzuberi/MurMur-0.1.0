//! Hardware scan: show Jarvis a device or a part and get a structured breakdown.
//!  1. identify  — the local vision model names it and reads any markings (JSON).
//!  2. lookup    — iFixit's public API: teardowns / disassembly guides for it, with their tools.
//!  3. internals — the chat model lists what's inside as JSON, from the guide text when there
//!                 is one. Anything not backed by the guide is marked "likely", never "confirmed".

use crate::brain::{self, OLLAMA};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Identity {
    pub name: String,
    pub brand: String,
    pub model: String,
    pub category: String,
    pub confidence: f32,
    pub markings: Vec<String>,
    pub visible: Vec<String>,
    pub notes: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct GuideRef {
    pub title: String,
    pub url: String,
    pub kind: String,
    pub difficulty: String,
    pub tools: Vec<String>,
    pub parts: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Component {
    pub name: String,
    pub part_number: String,
    /// "power" | "processing" | "memory" | "sensors" | "input" | "output" | "connectivity" | "display" | "mechanical" | "other"
    pub group: String,
    pub function: String,
    /// Backed by the teardown text (set by the code, not trusted from the model).
    pub confirmed: bool,
    /// "easy" | "possible" | "no"
    pub reuse: String,
    pub how_to_reuse: String,
    pub hazard: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Teardown {
    pub difficulty: String,
    pub tools: Vec<String>,
    pub warnings: Vec<String>,
    pub steps: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Scan {
    pub identity: Identity,
    pub guides: Vec<GuideRef>,
    pub components: Vec<Component>,
    pub teardown: Teardown,
    pub ideas: Vec<String>,
    /// True when a real teardown guide was used.
    pub grounded: bool,
}

#[derive(Serialize, Clone, Debug)]
struct Ev<'a> {
    id: &'a str,
    stage: &'a str,
    message: String,
    scan: Option<&'a Scan>,
}

fn emit(app: &AppHandle, id: &str, stage: &str, message: impl Into<String>, scan: Option<&Scan>) {
    let _ = app.emit("hwscan", Ev { id, stage, message: message.into(), scan });
}

// ───────────────────────── prompts and schemas ─────────────────────────

fn identify_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "name": { "type": "string" }, "brand": { "type": "string" }, "model": { "type": "string" },
            "category": { "type": "string" }, "confidence": { "type": "number" },
            "markings": { "type": "array", "items": { "type": "string" } },
            "visible": { "type": "array", "items": { "type": "string" } },
            "notes": { "type": "string" }
        },
        "required": ["name", "category", "confidence", "markings", "visible"]
    })
}

const IDENTIFY_PROMPT: &str = "Identify the hardware in the picture(s). Several pictures are different angles of the same thing.
Reply with JSON only:
- name: the most specific product name you can (e.g. \"Meta Quest 2 Touch controller (right)\", \"Raspberry Pi 4 Model B\", \"ESP32-WROOM-32 DevKit\", \"MG996R servo\").
- brand, model: if known, else \"\".
- category: one of controller, phone, laptop, headset, dev board, module, chip, sensor, motor, power supply, battery, peripheral, appliance, toy, tool, other.
- confidence: 0 to 1, honest.
- markings: every printed text, logo, part number or label you can actually read, exactly as written.
- visible: parts you can see from the outside (buttons, ports, connectors, chips, screws).
- notes: one sentence on how you identified it, or what's uncertain.
Never invent part numbers you cannot read.";

fn internals_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "components": { "type": "array", "items": { "type": "object", "properties": {
                "name": { "type": "string" }, "part_number": { "type": "string" },
                "group": { "type": "string", "enum": ["power", "processing", "memory", "sensors", "input", "output", "connectivity", "display", "mechanical", "other"] },
                "function": { "type": "string" },
                "reuse": { "type": "string", "enum": ["easy", "possible", "no"] },
                "how_to_reuse": { "type": "string" }, "hazard": { "type": "string" }
            }, "required": ["name", "group", "function", "reuse"] } },
            "teardown": { "type": "object", "properties": {
                "difficulty": { "type": "string" },
                "tools": { "type": "array", "items": { "type": "string" } },
                "warnings": { "type": "array", "items": { "type": "string" } },
                "steps": { "type": "array", "items": { "type": "string" } }
            } },
            "ideas": { "type": "array", "items": { "type": "string" } }
        },
        "required": ["components", "teardown", "ideas"]
    })
}

fn internals_prompt(id: &Identity, guide_text: &str, hint: &str) -> String {
    let mut p = format!(
        "Device: {} (brand: {}, model: {}, category: {}).\nMarkings read from it: {}.\nVisible parts: {}.\n",
        id.name,
        if id.brand.is_empty() { "unknown" } else { &id.brand },
        if id.model.is_empty() { "unknown" } else { &id.model },
        id.category,
        if id.markings.is_empty() { "none".to_string() } else { id.markings.join("; ") },
        if id.visible.is_empty() { "none".to_string() } else { id.visible.join("; ") },
    );
    if !hint.trim().is_empty() {
        p.push_str(&format!("The user says: {hint}\n"));
    }
    if guide_text.is_empty() {
        p.push_str("\nNo teardown guide was found. List the components such a device typically contains, from general engineering knowledge. Leave part_number empty unless it was read from the markings.\n");
    } else {
        p.push_str(&format!("\nTeardown guide text (the most reliable source — prefer it):\n{guide_text}\n"));
    }
    p.push_str(
        "\nList what is INSIDE it, as JSON:
- components: 5 to 25 items, most important first. Real names (\"MG996R servo\", \"2-axis analog thumbstick\", \"Li-ion pouch cell 3.7 V\", \"linear resonant actuator\"). part_number only if it appears in the guide text or markings, else \"\". group as listed. function: what it does here, one short sentence. reuse: easy (works on its own with common hobby parts), possible (needs a custom driver, adapter or careful soldering), no (soldered BGA, locked firmware or proprietary). how_to_reuse: one sentence, e.g. \"wire to an ESP32 ADC pin\". hazard: e.g. \"lithium battery: don't puncture\", or \"\".
- teardown: difficulty (easy/moderate/hard/very hard), tools, warnings, steps (4 to 10 short steps to open it safely).
- ideas: 3 short project ideas that reuse the salvageable parts.",
    );
    p
}

// ───────────────────────── Ollama ─────────────────────────

/// Ask for JSON that follows a schema; older Ollama versions only know "json", so fall back to that.
async fn ollama_json(model: &str, messages: Value, schema: Value, predict: u32) -> Result<Value, String> {
    let c = reqwest::Client::builder().connect_timeout(Duration::from_secs(3)).timeout(Duration::from_secs(300)).build().map_err(|e| e.to_string())?;
    for format in [schema, json!("json")] {
        let body = json!({ "model": model, "messages": messages, "stream": false, "format": format, "keep_alive": "15m", "options": { "temperature": 0.1, "num_predict": predict, "num_ctx": 8192 } });
        let r = c.post(format!("{OLLAMA}/api/chat")).json(&body).send().await.map_err(|_| "Ollama isn't running. Start it and try again.".to_string())?;
        let status = r.status();
        if status.as_u16() == 404 {
            return Err(format!("The model {model} isn't downloaded. Pick or download it in Settings → Assistant."));
        }
        if status.as_u16() == 400 || status.as_u16() == 500 {
            continue; // probably the schema format; try plain json
        }
        if !status.is_success() {
            return Err(format!("Ollama said {status}"));
        }
        let v: Value = r.json().await.map_err(|e| e.to_string())?;
        let text = v["message"]["content"].as_str().unwrap_or("");
        return brain::parse_json_loose(text).ok_or_else(|| "The model's answer wasn't usable. Try again, or a clearer picture.".into());
    }
    Err("Ollama couldn't produce structured output with this model.".into())
}

// ───────────────────────── iFixit ─────────────────────────

fn http() -> reqwest::Client {
    reqwest::Client::builder().connect_timeout(Duration::from_secs(4)).timeout(Duration::from_secs(15)).user_agent("Murmur/0.1 (desktop assistant; hardware scan)").build().unwrap_or_default()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub id: u64,
    pub title: String,
    pub url: String,
    pub kind: String,
    pub difficulty: String,
    pub category: String,
}

pub fn parse_search(v: &Value) -> Vec<Hit> {
    v["results"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|r| r["dataType"] == "guide")
                .filter_map(|r| {
                    Some(Hit {
                        id: r["guideid"].as_u64()?,
                        title: r["title"].as_str()?.to_string(),
                        url: r["url"].as_str().unwrap_or("").to_string(),
                        kind: r["type"].as_str().unwrap_or("").to_string(),
                        difficulty: r["difficulty"].as_str().unwrap_or("").to_string(),
                        category: r["category"].as_str().unwrap_or("").to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn words(s: &str) -> Vec<String> {
    s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| w.len() > 1).map(String::from).collect()
}

/// Best guides first: teardowns and full disassemblies of the same device, then part replacements.
pub fn rank(hits: &[Hit], name: &str) -> Vec<Hit> {
    let want = words(name);
    let mut scored: Vec<(i32, Hit)> = hits
        .iter()
        .map(|h| {
            let t = words(&format!("{} {}", h.title, h.category));
            let overlap = want.iter().filter(|w| t.contains(w)).count() as i32;
            let kind = match h.kind.as_str() {
                "teardown" => 6,
                "disassembly" => 5,
                "replacement" => 2,
                _ => 0,
            };
            let chip = if h.title.to_lowercase().contains("chip id") { 4 } else { 0 };
            (overlap * 3 + kind + chip, h.clone())
        })
        .filter(|(s, _)| *s >= 6)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored.into_iter().map(|(_, h)| h).collect()
}

/// Steps, tools and parts of one guide as plain text.
pub fn guide_text(v: &Value) -> (String, Vec<String>, Vec<String>) {
    let mut out = String::new();
    if let Some(i) = v["introduction_raw"].as_str() {
        out.push_str(i);
        out.push('\n');
    }
    if let Some(steps) = v["steps"].as_array() {
        for (n, s) in steps.iter().enumerate() {
            let title = s["title"].as_str().unwrap_or("");
            let lines: Vec<String> = s["lines"].as_array().map(|l| l.iter().filter_map(|x| x["text_raw"].as_str()).map(clean_markup).collect()).unwrap_or_default();
            out.push_str(&format!("Step {}{}: {}\n", n + 1, if title.is_empty() { String::new() } else { format!(" ({title})") }, lines.join(" ")));
        }
    }
    let list = |k: &str| -> Vec<String> { v[k].as_array().map(|a| a.iter().filter_map(|t| t["text"].as_str().map(String::from)).collect()).unwrap_or_default() };
    (out, list("tools"), list("parts"))
}

/// "[product|IF145-020|tweezers]" → "tweezers", "[link|url|text]" → "text".
fn clean_markup(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(a) = rest.find('[') {
        out.push_str(&rest[..a]);
        match rest[a..].find(']') {
            Some(b) => {
                let inner = &rest[a + 1..a + b];
                out.push_str(inner.rsplit('|').next().unwrap_or(inner));
                rest = &rest[a + b + 1..];
            }
            None => {
                rest = &rest[a..];
                break;
            }
        }
    }
    out.push_str(rest);
    out.replace("''", "").replace("**", "")
}

async fn lookup(name: &str) -> (Vec<GuideRef>, String) {
    let c = http();
    let mut hits = Vec::new();
    for q in [format!("{name} teardown"), name.to_string()] {
        let url = format!("https://www.ifixit.com/api/2.0/search/{}?filter=guide&limit=12", crate::intent::url_encode(&q));
        if let Ok(r) = c.get(&url).send().await {
            if let Ok(v) = r.json::<Value>().await {
                for h in parse_search(&v) {
                    if !hits.iter().any(|x: &Hit| x.id == h.id) {
                        hits.push(h);
                    }
                }
            }
        }
    }
    let ranked = rank(&hits, name);
    let mut guides = Vec::new();
    let mut text = String::new();
    for h in ranked.iter().take(3) {
        let Ok(r) = c.get(format!("https://www.ifixit.com/api/2.0/guides/{}", h.id)).send().await else { continue };
        let Ok(v) = r.json::<Value>().await else { continue };
        let (t, tools, parts) = guide_text(&v);
        if text.len() < 14_000 {
            text.push_str(&format!("=== {} ({}) ===\n", h.title, h.kind));
            text.push_str(&t.chars().take(14_000 - text.len().min(14_000)).collect::<String>());
            text.push('\n');
        }
        guides.push(GuideRef { title: h.title.clone(), url: h.url.clone(), kind: h.kind.clone(), difficulty: h.difficulty.clone(), tools, parts });
    }
    (guides, text)
}

// ───────────────────────── grounding ─────────────────────────

fn norm_pn(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

/// A component is "confirmed" only if the teardown text (or the markings) really mention it.
pub fn ground(components: &mut [Component], guide_text: &str, markings: &[String]) {
    let text = guide_text.to_lowercase();
    let squashed = norm_pn(guide_text);
    let marks: Vec<String> = markings.iter().map(|m| norm_pn(m)).collect();
    for c in components.iter_mut() {
        let pn = norm_pn(&c.part_number);
        let pn_ok = pn.len() >= 4 && (squashed.contains(&pn) || marks.iter().any(|m| m.contains(&pn)));
        if !c.part_number.is_empty() && !pn_ok {
            // a part number nobody can back up is dropped, not shown as fact
            c.part_number.clear();
        }
        let key: Vec<String> = words(&c.name).into_iter().filter(|w| w.len() > 3 && !["with", "module", "board", "small", "main"].contains(&w.as_str())).collect();
        let hits = key.iter().filter(|w| text.contains(w.as_str())).count();
        let name_ok = !text.is_empty() && !key.is_empty() && hits * 2 >= key.len().max(1) && hits >= 1;
        c.confirmed = pn_ok || name_ok;
        if !["easy", "possible", "no"].contains(&c.reuse.as_str()) {
            c.reuse = "possible".into();
        }
        if c.group.is_empty() {
            c.group = "other".into();
        }
    }
}

pub fn tidy_identity(v: &Value) -> Identity {
    let mut id: Identity = serde_json::from_value(v.clone()).unwrap_or_default();
    id.confidence = id.confidence.clamp(0.0, 1.0);
    if id.name.trim().is_empty() {
        id.name = "Unknown device".into();
    }
    id.markings.retain(|m| !m.trim().is_empty());
    id.markings.truncate(20);
    id.visible.truncate(20);
    id
}

pub fn tidy_internals(v: &Value) -> (Vec<Component>, Teardown, Vec<String>) {
    let comps: Vec<Component> = v["components"].as_array().map(|a| a.iter().filter_map(|c| serde_json::from_value::<Component>(c.clone()).ok()).filter(|c| !c.name.trim().is_empty()).take(30).collect()).unwrap_or_default();
    let td: Teardown = serde_json::from_value(v["teardown"].clone()).unwrap_or_default();
    let ideas: Vec<String> = v["ideas"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).take(5).collect()).unwrap_or_default();
    (comps, td, ideas)
}

// ───────────────────────── the whole scan ─────────────────────────

pub async fn run(app: AppHandle, id: String, images: Vec<String>, hint: String) {
    let s = app.state::<crate::App>().store.settings();
    let agent = brain::agent_start(&app, "vision", "Hardware scan");
    let fail = |msg: String| {
        emit(&app, &id, "error", msg.clone(), None);
        brain::agent_end(&app, &agent, false, &msg);
    };
    let imgs: Vec<String> = images.into_iter().take(4).map(|i| i.split_once(',').map(|(_, d)| d.to_string()).unwrap_or(i)).collect();
    if imgs.is_empty() {
        return fail("No picture to scan.".into());
    }

    // 1. identify
    emit(&app, &id, "identify", "Identifying it and reading the markings…", None);
    let mut prompt = IDENTIFY_PROMPT.to_string();
    if !hint.trim().is_empty() {
        prompt.push_str(&format!("\nThe user says: {hint}"));
    }
    let msgs = json!([{ "role": "user", "content": prompt, "images": imgs }]);
    let identity = match ollama_json(&s.vision_model, msgs, identify_schema(), 600).await {
        Ok(v) => tidy_identity(&v),
        Err(e) => return fail(e),
    };
    let mut scan = Scan { identity: identity.clone(), ..Default::default() };
    brain::agent_update(&app, &agent, 0.3, &identity.name);
    emit(&app, &id, "lookup", format!("Looking up teardowns of {}…", identity.name), Some(&scan));

    // 2. teardown lookup
    let query = if !identity.brand.is_empty() && !identity.name.to_lowercase().contains(&identity.brand.to_lowercase()) { format!("{} {}", identity.brand, identity.name) } else { identity.name.clone() };
    let (guides, text) = lookup(&query).await;
    scan.grounded = !text.is_empty();
    scan.guides = guides;
    brain::agent_update(&app, &agent, 0.55, if scan.grounded { "Teardown found" } else { "No teardown; using general knowledge" });
    emit(&app, &id, "internals", if scan.grounded { "Reading the teardown and listing the parts…".to_string() } else { "No teardown online — listing typical parts…".to_string() }, Some(&scan));

    // 3. internals
    let msgs = json!([
        { "role": "system", "content": "You are a precise hardware engineer who does teardowns. Be factual. Never make up part numbers." },
        { "role": "user", "content": internals_prompt(&identity, &text, &hint) }
    ]);
    match ollama_json(&s.chat_model, msgs, internals_schema(), 2200).await {
        Ok(v) => {
            let (mut comps, mut td, ideas) = tidy_internals(&v);
            ground(&mut comps, &text, &identity.markings);
            comps.sort_by_key(|c| !c.confirmed);
            // real tools from the guides first
            let mut tools: Vec<String> = scan.guides.iter().flat_map(|g| g.tools.clone()).collect();
            for t in td.tools.drain(..) {
                if !tools.iter().any(|x| x.eq_ignore_ascii_case(&t)) {
                    tools.push(t);
                }
            }
            td.tools = tools;
            if let Some(g) = scan.guides.first() {
                if !g.difficulty.is_empty() {
                    td.difficulty = g.difficulty.clone();
                }
            }
            scan.components = comps;
            scan.teardown = td;
            scan.ideas = ideas;
        }
        Err(e) => {
            emit(&app, &id, "done", format!("Identified it, but couldn't list the parts: {e}"), Some(&scan));
            brain::agent_end(&app, &agent, false, &e);
            return;
        }
    }
    let n = scan.components.len();
    let c = scan.components.iter().filter(|c| c.confirmed).count();
    emit(&app, &id, "done", format!("{n} parts, {c} confirmed by a teardown."), Some(&scan));
    brain::agent_end(&app, &agent, true, &format!("{}: {n} parts", scan.identity.name));
    crate::log(format!("hwscan: {} → {n} parts ({c} confirmed, {} guides)", scan.identity.name, scan.guides.len()));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn search_json() -> Value {
        json!({ "results": [
            { "dataType": "guide", "guideid": 169183, "title": "Meta Quest 2 Controller Joystick Replacement", "url": "https://www.ifixit.com/Guide/x/169183", "type": "replacement", "difficulty": "Moderate", "category": "Meta Quest 2" },
            { "dataType": "guide", "guideid": 147947, "title": "Oculus Quest 2 Controller Disassembly", "url": "https://www.ifixit.com/Guide/y/147947", "type": "disassembly", "difficulty": "Moderate", "category": "Meta Quest 2" },
            { "dataType": "guide", "guideid": 1, "title": "iPhone 12 Battery Replacement", "url": "u", "type": "replacement", "difficulty": "Easy", "category": "iPhone 12" },
            { "dataType": "wiki", "title": "Meta Quest 2" }
        ]})
    }

    #[test]
    fn search_and_rank() {
        let hits = parse_search(&search_json());
        assert_eq!(hits.len(), 3);
        let r = rank(&hits, "Meta Quest 2 Touch controller");
        assert_eq!(r[0].id, 147947, "disassembly beats a part replacement");
        assert!(r.iter().all(|h| h.id != 1), "unrelated guides are dropped");
    }

    #[test]
    fn guide_text_and_markup() {
        let g = json!({
            "introduction_raw": "Open the controller.",
            "tools": [{ "text": "T5 Torx Screwdriver" }, { "text": "Spudger" }],
            "parts": [{ "text": "Joystick" }],
            "steps": [
                { "title": "Battery", "lines": [{ "text_raw": "Remove the AA battery using [product|IF145-020|tweezers]." }] },
                { "title": "", "lines": [{ "text_raw": "Disconnect the thumbstick ribbon cable." }, { "text_raw": "The haptic LRA motor is glued." }] }
            ]
        });
        let (t, tools, parts) = guide_text(&g);
        assert!(t.contains("using tweezers."), "{t}");
        assert!(t.contains("Step 2: Disconnect the thumbstick ribbon cable. The haptic LRA motor is glued."));
        assert_eq!(tools, vec!["T5 Torx Screwdriver", "Spudger"]);
        assert_eq!(parts, vec!["Joystick"]);
    }

    #[test]
    fn grounding_marks_only_what_the_teardown_backs() {
        let text = "Step 3: Disconnect the thumbstick ribbon cable. The haptic motor is glued. The Nordic nRF52832 handles Bluetooth.";
        let mut c = vec![
            Component { name: "Analog thumbstick".into(), group: "input".into(), reuse: "easy".into(), ..Default::default() },
            Component { name: "Bluetooth SoC".into(), part_number: "nRF52832".into(), group: "connectivity".into(), reuse: "no".into(), ..Default::default() },
            Component { name: "Haptic motor".into(), group: "output".into(), reuse: "weird".into(), ..Default::default() },
            Component { name: "Capacitive touch controller".into(), part_number: "XYZ9000".into(), group: "".into(), reuse: "no".into(), ..Default::default() },
        ];
        ground(&mut c, text, &[]);
        assert!(c[0].confirmed);
        assert!(c[1].confirmed);
        assert!(c[2].confirmed);
        assert_eq!(c[2].reuse, "possible");
        assert!(!c[3].confirmed, "invented part");
        assert_eq!(c[3].part_number, "", "unbacked part numbers are removed");
        assert_eq!(c[3].group, "other");
        let mut d = vec![Component { name: "Main chip".into(), part_number: "ESP32-D0WD".into(), reuse: "no".into(), ..Default::default() }];
        ground(&mut d, "", &["ESP32-D0WDQ6 V3".into()]);
        assert!(d[0].confirmed, "part number read off the board counts");
        let mut e = vec![Component { name: "Thumbstick".into(), reuse: "easy".into(), ..Default::default() }];
        ground(&mut e, "", &[]);
        assert!(!e[0].confirmed, "no guide → nothing is confirmed");
    }

    #[test]
    fn tidies_model_output() {
        let id = tidy_identity(&json!({ "name": "", "confidence": 3.0, "markings": ["", "FCC ID 2AGOZ"], "visible": [] }));
        assert_eq!(id.name, "Unknown device");
        assert_eq!(id.confidence, 1.0);
        assert_eq!(id.markings, vec!["FCC ID 2AGOZ"]);
        let (c, td, ideas) = tidy_internals(&json!({ "components": [{ "name": "Joystick", "group": "input", "function": "x", "reuse": "easy" }, { "name": "" }, "junk"], "teardown": { "difficulty": "moderate", "tools": ["T5"] }, "ideas": ["a", 3] }));
        assert_eq!(c.len(), 1);
        assert_eq!(td.tools, vec!["T5"]);
        assert_eq!(ideas, vec!["a"]);
    }

    #[test]
    fn prompt_mentions_guide_or_fallback() {
        let id = Identity { name: "Quest 2 controller".into(), category: "controller".into(), ..Default::default() };
        assert!(internals_prompt(&id, "", "").contains("No teardown guide was found"));
        assert!(internals_prompt(&id, "Step 1: open", "it's the left one").contains("The user says: it's the left one"));
    }
}
