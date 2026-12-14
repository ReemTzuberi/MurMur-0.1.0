//! VR link: a small HTTPS server on the home network so a headset's browser (Meta Quest,
//! Pico, or any WebXR browser) can open the Holo Globe in VR. WebXR only runs on secure
//! pages, so the server makes its own certificate once (kept in Murmur's folder); the
//! headset shows a one-time warning to accept. A short code in the link keeps other devices
//! on the network from using the data endpoints.

use std::io::Cursor;
use std::sync::{Arc, Mutex};
use tauri::AppHandle;
use tiny_http::{Header, Request, Response, Server, SslConfig};

pub const PORT: u16 = 7443;

#[derive(Clone, serde::Serialize)]
pub struct VrInfo { pub running: bool, pub url: String, pub ip: String, pub code: String }

struct Running { server: Arc<Server>, info: VrInfo }
static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

fn cert(dir: &std::path::Path, ip: &str) -> Result<(Vec<u8>, Vec<u8>), String> {
    let (cp, kp) = (dir.join("vr-cert.pem"), dir.join("vr-key.pem"));
    let ip_file = dir.join("vr-cert-ip.txt");
    if let (Ok(c), Ok(k), Ok(old)) = (std::fs::read(&cp), std::fs::read(&kp), std::fs::read_to_string(&ip_file)) {
        if old.trim() == ip { return Ok((c, k)); }
    }
    let ck = rcgen::generate_simple_self_signed(vec![ip.to_string(), "murmur.local".into(), "localhost".into()]).map_err(|e| e.to_string())?;
    let (c, k) = (ck.cert.pem().into_bytes(), ck.key_pair.serialize_pem().into_bytes());
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(&cp, &c);
    let _ = std::fs::write(&kp, &k);
    let _ = std::fs::write(&ip_file, ip);
    Ok((c, k))
}

fn code() -> String {
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(7) as u64;
    let mut x = n ^ 0x9E37_79B9_7F4A_7C15;
    (0..6).map(|_| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[(x % 32) as usize] as char }).collect()
}

pub fn status() -> VrInfo {
    RUNNING.lock().unwrap().as_ref().map(|r| r.info.clone()).unwrap_or(VrInfo { running: false, url: String::new(), ip: String::new(), code: String::new() })
}

pub fn stop() {
    if let Some(r) = RUNNING.lock().unwrap().take() { r.server.unblock(); }
}

pub fn start(app: &AppHandle) -> Result<VrInfo, String> {
    if let Some(r) = RUNNING.lock().unwrap().as_ref() { return Ok(r.info.clone()); }
    let ip = crate::netscan::local_ipv4().ok_or("This PC isn't on a network")?.to_string();
    let (c, k) = cert(&crate::data_dir(), &ip)?;
    let server = Arc::new(Server::https(("0.0.0.0", PORT), SslConfig { certificate: c, private_key: k }).map_err(|e| format!("Couldn't open port {PORT}: {e}"))?);
    let code = code();
    let info = VrInfo { running: true, url: format!("https://{ip}:{PORT}/vr.html#{code}"), ip, code: code.clone() };
    *RUNNING.lock().unwrap() = Some(Running { server: server.clone(), info: info.clone() });
    let app = app.clone();
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            let app = app.clone();
            let code = code.clone();
            // each request on its own thread: a slow fetch mustn't block the page's files
            std::thread::spawn(move || handle(&app, req, &code));
        }
        crate::log("vr link stopped");
    });
    crate::log(format!("vr link on {}", info.url));
    Ok(info)
}

fn header(k: &str, v: &str) -> Header { Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap() }

fn respond(req: Request, status: u16, mime: &str, body: Vec<u8>) {
    let len = body.len();
    let r = Response::new(status.into(), vec![header("Content-Type", mime), header("Cache-Control", "no-store"), header("Access-Control-Allow-Origin", "*")], Cursor::new(body), Some(len), None);
    let _ = req.respond(r);
}

fn query(url: &str) -> std::collections::HashMap<String, String> {
    url.split_once('?').map(|(_, q)| q.split('&').filter_map(|kv| { let (k, v) = kv.split_once('=')?; Some((k.to_string(), v.replace('+', " ").replace("%20", " "))) }).collect()).unwrap_or_default()
}

fn handle(app: &AppHandle, req: Request, code: &str) {
    let url = req.url().to_string();
    let path = url.split('?').next().unwrap_or("/").to_string();
    if path.starts_with("/api/") {
        let q = query(&url);
        if q.get("k").map(String::as_str) != Some(code) { return respond(req, 403, "text/plain", b"wrong code".to_vec()); }
        let num = |k: &str| q.get(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
        let rt = tauri::async_runtime::block_on(async {
            match path.as_str() {
                "/api/world" => Ok(("application/json", serde_json::to_vec(&crate::world::feed().await).unwrap_or_default())),
                "/api/planes" => crate::world::planes(num("lat"), num("lon"), q.get("global").is_some()).await.map(|p| ("application/json", serde_json::to_vec(&p).unwrap_or_default())),
                "/api/news" => crate::world::news(q.get("q").map(String::as_str).unwrap_or("")).await.map(|n| ("application/json", serde_json::to_vec(&n).unwrap_or_default())),
                "/api/image" => crate::world::image(num("s"), num("w"), num("n"), num("e"), num("px") as u32).await.map(|b| ("image/jpeg", b)),
                _ => Err("unknown".into()),
            }
        });
        return match rt { Ok((mime, body)) => respond(req, 200, mime, body), Err(e) => respond(req, 502, "text/plain", e.into_bytes()) };
    }
    // the page itself and its scripts come straight from the app's built-in files
    let p = if path == "/" { "/vr.html".to_string() } else { path };
    match app.asset_resolver().get(p.clone()) {
        Some(a) => respond(req, 200, &a.mime_type, a.bytes.to_vec()),
        None => respond(req, 404, "text/plain", format!("not found: {p}").into_bytes()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_over_https_with_its_own_certificate() {
        let dir = std::env::temp_dir().join(format!("murmur-vr-test-{}", std::process::id()));
        let (c, k) = cert(&dir, "127.0.0.1").unwrap();
        // the certificate is reused while the address stays the same
        assert_eq!(cert(&dir, "127.0.0.1").unwrap().0, c);
        let server = Server::https("127.0.0.1:0", SslConfig { certificate: c, private_key: k }).unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || { if let Ok(req) = server.recv() { respond(req, 200, "text/plain", b"hello headset".to_vec()); } });
        let body = tauri::async_runtime::block_on(async move {
            reqwest::Client::builder().danger_accept_invalid_certs(true).build().unwrap()
                .get(format!("https://127.0.0.1:{port}/vr.html")).send().await.unwrap().text().await.unwrap()
        });
        assert_eq!(body, "hello headset");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn codes_are_six_easy_characters() {
        let c = code();
        assert_eq!(c.len(), 6);
        assert!(c.chars().all(|ch| "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains(ch)));
    }
}
