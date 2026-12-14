//! Smart home: Home Assistant (which covers most brands: lights, plugs, air conditioners,
//! fans, blinds…) and your own devices behind simple web links (an ESP32, a Shelly, an IR
//! blaster), switched on and off by voice or from the Command tab.

use crate::brain::{Device, Home};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Entity {
    pub id: String,
    pub name: String,
    pub domain: String,
    pub state: String,
    /// Target temperature for climate devices, brightness 0-100 for lights.
    pub level: Option<f64>,
    /// "ha" or "webhook"
    pub source: String,
}

const DOMAINS: &[&str] = &["light", "switch", "climate", "fan", "cover", "media_player", "lock", "vacuum", "humidifier", "input_boolean", "scene", "script"];

fn client() -> reqwest::Client {
    reqwest::Client::builder().connect_timeout(Duration::from_secs(3)).timeout(Duration::from_secs(10)).build().unwrap_or_default()
}

pub fn parse_states(v: &Value) -> Vec<Entity> {
    let mut out: Vec<Entity> = v
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|e| {
                    let id = e["entity_id"].as_str()?.to_string();
                    let domain = id.split('.').next()?.to_string();
                    if !DOMAINS.contains(&domain.as_str()) {
                        return None;
                    }
                    let attrs = &e["attributes"];
                    let level = match domain.as_str() {
                        "climate" => attrs["temperature"].as_f64(),
                        "light" => attrs["brightness"].as_f64().map(|b| (b / 255.0 * 100.0).round()),
                        _ => None,
                    };
                    Some(Entity { name: attrs["friendly_name"].as_str().unwrap_or(&id).to_string(), id, domain, state: e["state"].as_str().unwrap_or("").to_string(), level, source: "ha".into() })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| a.domain.cmp(&b.domain).then(a.name.cmp(&b.name)));
    out
}

pub async fn states(h: &Home) -> Result<Vec<Entity>, String> {
    let mut out: Vec<Entity> = h
        .devices
        .iter()
        .filter(|d| d.kind != "ha")
        .map(|d| Entity { id: d.id.clone(), name: d.name.clone(), domain: "switch".into(), state: "unknown".into(), level: None, source: "webhook".into() })
        .collect();
    if !h.ha_url.is_empty() && !h.ha_token.is_empty() {
        let r = client().get(format!("{}/api/states", h.ha_url)).bearer_auth(&h.ha_token).send().await.map_err(|_| format!("Can't reach Home Assistant at {}.", h.ha_url))?;
        if r.status().as_u16() == 401 {
            return Err("Home Assistant refused the token. Make a new long-lived token in your HA profile.".into());
        }
        let v: Value = r.json().await.map_err(|e| e.to_string())?;
        out.extend(parse_states(&v));
    }
    Ok(out)
}

fn service_for(domain: &str, on: bool) -> &'static str {
    match (domain, on) {
        ("cover", true) => "open_cover",
        ("cover", false) => "close_cover",
        ("lock", true) => "lock",
        ("lock", false) => "unlock",
        ("vacuum", true) => "start",
        ("vacuum", false) => "return_to_base",
        ("scene", _) | ("script", _) => "turn_on",
        (_, true) => "turn_on",
        (_, false) => "turn_off",
    }
}

/// Switch something on/off, and/or set a level (°C for climate, % for lights).
pub async fn set(h: &Home, id: &str, on: Option<bool>, level: Option<f64>) -> Result<String, String> {
    if let Some(d) = h.devices.iter().find(|d| d.id == id && d.kind != "ha") {
        return webhook(d, on.unwrap_or(true)).await;
    }
    if h.ha_url.is_empty() {
        return Err("Home Assistant isn't set up yet.".into());
    }
    let domain = id.split('.').next().unwrap_or("");
    let c = client();
    let call = |svc: String, body: Value| {
        let c = c.clone();
        let url = format!("{}/api/services/{}/{}", h.ha_url, domain, svc);
        let tok = h.ha_token.clone();
        async move {
            let r = c.post(url).bearer_auth(tok).json(&body).send().await.map_err(|e| e.to_string())?;
            if r.status().is_success() {
                Ok(())
            } else {
                Err(format!("Home Assistant said {}", r.status()))
            }
        }
    };
    if let Some(on) = on {
        call(service_for(domain, on).into(), json!({ "entity_id": id })).await?;
    }
    if let Some(l) = level {
        match domain {
            "climate" => call("set_temperature".into(), json!({ "entity_id": id, "temperature": l })).await?,
            "light" => call("turn_on".into(), json!({ "entity_id": id, "brightness_pct": l.clamp(1.0, 100.0) })).await?,
            "fan" => call("set_percentage".into(), json!({ "entity_id": id, "percentage": l.clamp(0.0, 100.0) })).await?,
            _ => {}
        }
    }
    Ok("Done.".into())
}

async fn webhook(d: &Device, on: bool) -> Result<String, String> {
    let url = if on { &d.on_url } else { &d.off_url };
    if url.is_empty() {
        return Err(format!("{} has no {} link set.", d.name, if on { "on" } else { "off" }));
    }
    let c = client();
    let r = if d.method.eq_ignore_ascii_case("get") { c.get(url).send().await } else { c.post(url).send().await };
    match r {
        Ok(r) if r.status().is_success() => Ok("Done.".into()),
        Ok(r) => Err(format!("{} answered {}", d.name, r.status())),
        Err(_) => Err(format!("Can't reach {}.", d.name)),
    }
}

#[derive(Debug, PartialEq, Clone)]
pub struct HomeCmd {
    pub name: String,
    pub on: Option<bool>,
    pub level: Option<f64>,
}

fn norm(s: &str) -> String {
    s.to_lowercase().chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '.' { c } else { ' ' }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// "turn on the living room light", "switch the fan off", "set the AC to 22", "turn the bedroom lights to 40 percent".
pub fn parse(text: &str) -> Option<HomeCmd> {
    let n = norm(text);
    let strip = |s: &str| -> String {
        let mut s = s.trim().to_string();
        for p in ["the ", "my ", "all "] {
            if let Some(r) = s.strip_prefix(p) {
                s = r.to_string();
            }
        }
        s.trim().to_string()
    };
    for (lead, on) in [("turn on ", true), ("switch on ", true), ("turn off ", false), ("switch off ", false), ("open the ", true), ("close the ", false), ("lock the ", true), ("unlock the ", false)] {
        if let Some(rest) = n.strip_prefix(lead) {
            let name = if lead.ends_with("the ") { rest.to_string() } else { strip(rest) };
            if name.is_empty() || name == "it" || name == "volume" {
                return None;
            }
            return Some(HomeCmd { name, on: Some(on), level: None });
        }
    }
    for lead in ["turn ", "switch ", "put "] {
        if let Some(rest) = n.strip_prefix(lead) {
            if let Some(name) = rest.strip_suffix(" on") {
                return Some(HomeCmd { name: strip(name), on: Some(true), level: None }).filter(|c| !c.name.is_empty() && c.name != "it");
            }
            if let Some(name) = rest.strip_suffix(" off") {
                return Some(HomeCmd { name: strip(name), on: Some(false), level: None }).filter(|c| !c.name.is_empty() && c.name != "it");
            }
        }
    }
    // "set the ac to 22 degrees", "turn the lights to 40 percent"
    for lead in ["set ", "turn ", "make "] {
        if let Some(rest) = n.strip_prefix(lead) {
            if let Some(i) = rest.rfind(" to ") {
                let name = strip(&rest[..i]);
                let num: String = rest[i + 4..].chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
                if let Ok(l) = num.parse::<f64>() {
                    if !name.is_empty() && name != "volume" && name != "the volume" && name != "timer" && !name.contains("timer") {
                        return Some(HomeCmd { name, on: None, level: Some(l) });
                    }
                }
            }
        }
    }
    None
}

/// The device whose name best matches what was said.
pub fn find<'a>(said: &str, list: &'a [Entity]) -> Option<&'a Entity> {
    let mut s = norm(said);
    for p in ["the ", "my ", "all the ", "all "] {
        if let Some(r) = s.strip_prefix(p) {
            s = r.to_string();
        }
    }
    let alias = |x: &str| x.replace("air conditioner", "ac").replace("aircon", "ac").replace("a c", "ac").replace("lights", "light");
    let s2 = alias(&s);
    list.iter()
        .filter_map(|e| {
            let name = alias(&norm(&e.name));
            let score = if name == s2 {
                100
            } else if name.contains(&s2) || s2.contains(&name) {
                70 + name.len().min(20) as i32
            } else if s2.split(' ').filter(|w| w.len() > 1).all(|w| name.contains(w)) {
                50
            } else if e.domain == "climate" && (s2 == "ac" || s2.contains("heating") || s2.contains("thermostat")) {
                40
            } else {
                0
            };
            (score > 0).then_some((score, e))
        })
        .max_by_key(|(s, _)| *s)
        .map(|(_, e)| e)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_commands() {
        assert_eq!(parse("Turn on the living room light"), Some(HomeCmd { name: "living room light".into(), on: Some(true), level: None }));
        assert_eq!(parse("switch the fan off"), Some(HomeCmd { name: "fan".into(), on: Some(false), level: None }));
        assert_eq!(parse("set the AC to 22 degrees"), Some(HomeCmd { name: "ac".into(), on: None, level: Some(22.0) }));
        assert_eq!(parse("turn it up"), None);
        assert_eq!(parse("set the volume to 20"), None);
        assert_eq!(parse("set a timer to 5 minutes"), None);
        assert_eq!(parse("what's the weather"), None);
    }

    #[test]
    fn reads_home_assistant_and_matches_names() {
        let v = json!([
            {"entity_id": "light.living_room", "state": "on", "attributes": {"friendly_name": "Living Room Lights", "brightness": 128}},
            {"entity_id": "climate.electra", "state": "cool", "attributes": {"friendly_name": "Bedroom Air Conditioner", "temperature": 24}},
            {"entity_id": "sensor.temp", "state": "21", "attributes": {"friendly_name": "Temp"}}
        ]);
        let e = parse_states(&v);
        assert_eq!(e.len(), 2);
        assert_eq!(e[0].domain, "climate");
        assert_eq!(e[0].level, Some(24.0));
        assert_eq!(e[1].level, Some(50.0));
        assert_eq!(find("the AC", &e).unwrap().id, "climate.electra");
        assert_eq!(find("living room light", &e).unwrap().id, "light.living_room");
        assert!(find("garage door", &e).is_none());
        assert_eq!(service_for("cover", false), "close_cover");
    }
}
