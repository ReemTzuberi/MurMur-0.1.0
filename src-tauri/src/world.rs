//! Live data for the World view (and the VR globe): earthquakes (USGS), natural events
//! (NASA EONET: wildfires, volcanoes, storms, ice, floods…), planes (adsb.lol nearby,
//! OpenSky worldwide), country news and incident headlines (Google News), and satellite
//! close-ups (Esri World Imagery). All free and keyless; answers are cached so the
//! services are asked rarely.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Quake { pub lat: f64, pub lon: f64, pub mag: f64, pub depth_km: f64, pub place: String, pub time: i64, pub url: String }

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Event { pub id: String, pub kind: String, pub title: String, pub lat: f64, pub lon: f64, pub date: String, pub url: String }

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Plane { pub id: String, pub call: String, pub lat: f64, pub lon: f64, pub alt_ft: f64, pub speed_kt: f64, pub heading: f64, pub model: String, pub origin: String }

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct News { pub title: String, pub source: String, pub link: String, pub published: String }

#[derive(Debug, Clone, Serialize)]
pub struct Feed { pub quakes: Vec<Quake>, pub events: Vec<Event>, pub incidents: Vec<News>, pub errors: Vec<String> }

static CACHE: Mutex<Option<HashMap<String, (Instant, String)>>> = Mutex::new(None);

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Murmur/1.0")
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| e.to_string())
}

/// GET with a cache: the same URL within `max_age` is answered from memory.
async fn cached_text(url: &str, max_age: Duration) -> Result<String, String> {
    if let Some((t, body)) = CACHE.lock().unwrap().get_or_insert_with(HashMap::new).get(url) {
        if t.elapsed() < max_age {
            return Ok(body.clone());
        }
    }
    let r = client()?.get(url).send().await.map_err(|e| format!("{}: {e}", host(url)))?;
    if !r.status().is_success() {
        return Err(format!("{} answered {}", host(url), r.status()));
    }
    let body = r.text().await.map_err(|e| e.to_string())?;
    CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(url.to_string(), (Instant::now(), body.clone()));
    Ok(body)
}
fn host(url: &str) -> &str { url.split('/').nth(2).unwrap_or(url) }

// ───────── parsers (pure, tested) ─────────

pub fn parse_quakes(json: &str) -> Vec<Quake> {
    let Ok(v) = serde_json::from_str::<Value>(json) else { return vec![] };
    v["features"].as_array().map(|fs| fs.iter().filter_map(|f| {
        let c = f["geometry"]["coordinates"].as_array()?;
        let p = &f["properties"];
        Some(Quake {
            lon: c.first()?.as_f64()?, lat: c.get(1)?.as_f64()?, depth_km: c.get(2).and_then(|d| d.as_f64()).unwrap_or(0.0),
            mag: p["mag"].as_f64().unwrap_or(0.0), place: p["place"].as_str().unwrap_or("").to_string(),
            time: p["time"].as_i64().unwrap_or(0), url: p["url"].as_str().unwrap_or("").to_string(),
        })
    }).collect()).unwrap_or_default()
}

/// The latest position of each open natural event (a point, or the first corner of an area).
pub fn parse_events(json: &str) -> Vec<Event> {
    let Ok(v) = serde_json::from_str::<Value>(json) else { return vec![] };
    v["events"].as_array().map(|es| es.iter().filter_map(|e| {
        let g = e["geometry"].as_array()?.last()?;
        let c = &g["coordinates"];
        let (lon, lat) = if c[0].is_number() { (c[0].as_f64()?, c[1].as_f64()?) } else { (c[0][0][0].as_f64()?, c[0][0][1].as_f64()?) };
        Some(Event {
            id: e["id"].as_str().unwrap_or("").to_string(),
            kind: e["categories"][0]["id"].as_str().unwrap_or("other").to_string(),
            title: e["title"].as_str().unwrap_or("").to_string(),
            lat, lon, date: g["date"].as_str().unwrap_or("").to_string(),
            url: e["sources"][0]["url"].as_str().unwrap_or("").to_string(),
        })
    }).collect()).unwrap_or_default()
}

/// adsb.lol / airplanes.live "ac" list (nearby planes).
pub fn parse_adsb(json: &str) -> Vec<Plane> {
    let Ok(v) = serde_json::from_str::<Value>(json) else { return vec![] };
    v["ac"].as_array().map(|a| a.iter().filter_map(|p| {
        let alt = p["alt_baro"].as_f64().or_else(|| p["alt_geom"].as_f64()).unwrap_or(0.0);
        Some(Plane {
            id: p["hex"].as_str()?.to_string(), call: p["flight"].as_str().unwrap_or("").trim().to_string(),
            lat: p["lat"].as_f64()?, lon: p["lon"].as_f64()?, alt_ft: alt, speed_kt: p["gs"].as_f64().unwrap_or(0.0),
            heading: p["track"].as_f64().or_else(|| p["true_heading"].as_f64()).unwrap_or(0.0),
            model: p["t"].as_str().unwrap_or("").to_string(), origin: p["r"].as_str().unwrap_or("").to_string(),
        })
    }).collect()).unwrap_or_default()
}

/// OpenSky "states" rows (worldwide): only planes in the air with a position.
pub fn parse_opensky(json: &str, max: usize) -> Vec<Plane> {
    let Ok(v) = serde_json::from_str::<Value>(json) else { return vec![] };
    let mut out: Vec<Plane> = v["states"].as_array().map(|s| s.iter().filter_map(|r| {
        if r[8].as_bool().unwrap_or(true) { return None; }
        Some(Plane {
            id: r[0].as_str()?.to_string(), call: r[1].as_str().unwrap_or("").trim().to_string(),
            lon: r[5].as_f64()?, lat: r[6].as_f64()?, alt_ft: r[7].as_f64().unwrap_or(0.0) * 3.28084,
            speed_kt: r[9].as_f64().unwrap_or(0.0) * 1.94384, heading: r[10].as_f64().unwrap_or(0.0),
            model: String::new(), origin: r[2].as_str().unwrap_or("").to_string(),
        })
    }).collect()).unwrap_or_default();
    if out.len() > max {
        // keep an even spread rather than the first rows
        let step = out.len() as f64 / max as f64;
        out = (0..max).map(|i| out[(i as f64 * step) as usize].clone()).collect();
    }
    out
}

fn xml_unescape(s: &str) -> String {
    s.replace("<![CDATA[", "").replace("]]>", "").replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&apos;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ")
}
fn tag<'a>(block: &'a str, name: &str) -> Option<&'a str> {
    let open = block.find(&format!("<{name}"))?;
    let start = block[open..].find('>')? + open + 1;
    let end = block[start..].find(&format!("</{name}>"))? + start;
    Some(&block[start..end])
}

/// Google News RSS items. Titles come as "Headline - Source"; the source part is dropped.
pub fn parse_rss(xml: &str, max: usize) -> Vec<News> {
    let mut out = Vec::new();
    for item in xml.split("<item>").skip(1).take(max) {
        let source = tag(item, "source").map(xml_unescape).unwrap_or_default();
        let mut title = tag(item, "title").map(xml_unescape).unwrap_or_default();
        if !source.is_empty() {
            if let Some(t) = title.strip_suffix(&format!(" - {source}")) { title = t.to_string(); }
        }
        if title.is_empty() { continue; }
        out.push(News { title, source, link: tag(item, "link").map(xml_unescape).unwrap_or_default(), published: tag(item, "pubDate").unwrap_or("").to_string() });
    }
    out
}

// ───────── fetches ─────────

pub async fn feed() -> Feed {
    let mut errors = Vec::new();
    let quakes = match cached_text("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson", Duration::from_secs(120)).await {
        Ok(t) => parse_quakes(&t),
        Err(e) => { errors.push(format!("earthquakes: {e}")); vec![] }
    };
    let mut events = match cached_text("https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=45", Duration::from_secs(900)).await {
        Ok(t) => parse_events(&t),
        Err(e) => { errors.push(format!("natural events: {e}")); vec![] }
    };
    events.truncate(600);
    let incidents = match cached_text(
        "https://news.google.com/rss/search?q=accident+OR+crash+OR+explosion+OR+derailment+OR+collapse+OR+wildfire+when:1d&hl=en-US&gl=US&ceid=US:en",
        Duration::from_secs(900),
    ).await {
        Ok(t) => parse_rss(&t, 60),
        Err(e) => { errors.push(format!("incidents: {e}")); vec![] }
    };
    Feed { quakes, events, incidents, errors }
}

/// Planes near a point (up to 250 nautical miles), or a worldwide sample.
pub async fn planes(lat: f64, lon: f64, global: bool) -> Result<Vec<Plane>, String> {
    if global {
        let t = cached_text("https://opensky-network.org/api/states/all", Duration::from_secs(300)).await?;
        return Ok(parse_opensky(&t, 3500));
    }
    let url = format!("https://api.adsb.lol/v2/lat/{:.2}/lon/{:.2}/dist/250", lat.clamp(-90.0, 90.0), ((lon + 540.0) % 360.0) - 180.0);
    Ok(parse_adsb(&cached_text(&url, Duration::from_secs(12)).await?))
}

pub async fn news(query: &str) -> Result<Vec<News>, String> {
    let q: String = query.chars().filter(|c| c.is_alphanumeric() || *c == ' ' || *c == '-').collect();
    let url = format!("https://news.google.com/rss/search?q={}+when:2d&hl=en-US&gl=US&ceid=US:en", q.trim().replace(' ', "+"));
    Ok(parse_rss(&cached_text(&url, Duration::from_secs(600)).await?, 20))
}

/// A satellite photo of a lat/lon box, in plain latitude/longitude projection (so it lays
/// straight onto the globe). JPEG bytes.
pub async fn image(s: f64, w: f64, n: f64, e: f64, px: u32) -> Result<Vec<u8>, String> {
    let px = px.clamp(256, 2048);
    let (wd, ht) = { let ratio = ((e - w) / (n - s).max(0.01)).clamp(0.25, 4.0); if ratio >= 1.0 { (px, (px as f64 / ratio) as u32) } else { ((px as f64 * ratio) as u32, px) } };
    let url = format!(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox={w:.4},{s:.4},{e:.4},{n:.4}&bboxSR=4326&imageSR=4326&size={wd},{ht}&format=jpg&f=image"
    );
    let r = client()?.get(&url).send().await.map_err(|e| format!("satellite image: {e}"))?;
    if !r.status().is_success() { return Err(format!("satellite image: {}", r.status())); }
    Ok(r.bytes().await.map_err(|e| e.to_string())?.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_usgs_quakes() {
        let j = r#"{"features":[{"properties":{"mag":4.7,"place":"10 km E of Pāhala, Hawaii","time":1797160297940,"url":"https://x"},"geometry":{"type":"Point","coordinates":[-155.3,19.2,31.5]}}]}"#;
        let q = parse_quakes(j);
        assert_eq!(q.len(), 1);
        assert_eq!((q[0].lat, q[0].lon, q[0].mag, q[0].depth_km), (19.2, -155.3, 4.7, 31.5));
        assert_eq!(q[0].place, "10 km E of Pāhala, Hawaii");
    }

    #[test]
    fn reads_eonet_points_and_areas() {
        let j = r#"{"events":[
          {"id":"E1","title":"Iceberg A85","categories":[{"id":"seaLakeIce"}],"sources":[{"url":"https://u"}],"geometry":[{"date":"2025-02-21T00:00:00Z","type":"Point","coordinates":[-48.5,-77.5]},{"date":"2025-03-06T00:00:00Z","type":"Point","coordinates":[-49.4,-76.9]}]},
          {"id":"E2","title":"Fire","categories":[{"id":"wildfires"}],"sources":[],"geometry":[{"date":"2026-12-10T00:00:00Z","type":"Polygon","coordinates":[[[150.1,-33.2],[150.2,-33.3]]]}]}]}"#;
        let e = parse_events(j);
        assert_eq!(e.len(), 2);
        assert_eq!((e[0].lat, e[0].lon, e[0].kind.as_str()), (-76.9, -49.4, "seaLakeIce"));
        assert_eq!((e[1].lat, e[1].lon, e[1].kind.as_str()), (-33.2, 150.1, "wildfires"));
    }

    #[test]
    fn reads_planes_from_both_sources() {
        let a = r#"{"ac":[{"hex":"06a2fe","flight":"QTR92J  ","r":"A7-BIA","t":"B789","alt_baro":39000,"gs":500.2,"track":151.59,"lat":30.89,"lon":33.43},{"hex":"x","alt_baro":"ground","lat":32.0,"lon":34.8},{"hex":"nopos"}]}"#;
        let p = parse_adsb(a);
        assert_eq!(p.len(), 2);
        assert_eq!((p[0].call.as_str(), p[0].model.as_str(), p[0].alt_ft), ("QTR92J", "B789", 39000.0));
        let o = r#"{"time":1,"states":[["4a3121","AIZ779  ","Romania",1,1,31.79,33.27,10972.8,false,197.8,301.17,-0.33,null,11094.72,"4143",false,0],["73805e","ELY5137 ","Israel",1,1,34.89,31.99,null,true,1.29,19.69,null,null,null,null,false,0]]}"#;
        let p = parse_opensky(o, 100);
        assert_eq!(p.len(), 1, "planes on the ground are left out");
        assert_eq!((p[0].call.as_str(), p[0].lat, p[0].lon), ("AIZ779", 33.27, 31.79));
        assert!((p[0].alt_ft - 36000.0).abs() < 10.0);
    }

    #[test]
    fn reads_google_news() {
        let x = r#"<rss><channel><title>x</title><item><title>Train derails near Osaka &amp; 3 hurt - NHK WORLD</title><link>https://news.google.com/a</link><pubDate>Sun, 13 Dec 2026 10:00:00 GMT</pubDate><source url="https://nhk.or.jp">NHK WORLD</source></item><item><title>Second</title><link>l</link></item></channel></rss>"#;
        let n = parse_rss(x, 10);
        assert_eq!(n.len(), 2);
        assert_eq!(n[0].title, "Train derails near Osaka & 3 hurt");
        assert_eq!(n[0].source, "NHK WORLD");
        assert_eq!(n[0].link, "https://news.google.com/a");
    }
}
