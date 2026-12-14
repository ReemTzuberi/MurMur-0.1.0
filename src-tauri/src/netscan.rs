//! Finds the devices on the local network (IPv4 /24) for the Network Radar.
//!
//! How: touch every address once (a UDP packet and quick TCP connects to a few common
//! ports) so Windows fills its ARP table, then read `arp -a`. Open ports, a reverse-DNS
//! name and the MAC address are used to guess what each device is. Nothing is sent outside
//! the local network except one connect to 1.1.1.1 to measure internet latency.

use regex::Regex;
use serde::Serialize;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, UdpSocket};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Device {
    pub ip: String,
    pub mac: String,
    pub name: String,
    pub kind: String,
    pub ports: Vec<u16>,
    pub latency_ms: Option<u32>,
    pub is_gateway: bool,
    pub is_me: bool,
    /// Phones and tablets use random "private" MAC addresses.
    pub private_mac: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct ScanResult {
    pub local_ip: String,
    pub gateway: Option<String>,
    pub gateway_ms: Option<u32>,
    pub internet_ms: Option<u32>,
    pub devices: Vec<Device>,
    pub took_ms: u64,
}

const PORTS: &[u16] = &[80, 443, 445, 22, 62078, 8008, 554, 1883];

static ARP_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\s+((?:[0-9a-f]{2}[-:]){5}[0-9a-f]{2})").unwrap()
});
static ARP_IFACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\S.*?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\s+---").unwrap());

/// Parses `arp -a` output, keeping only the section for `local_ip` when sections exist.
pub fn parse_arp(output: &str, local_ip: &str) -> Vec<(String, String)> {
    let mut in_section = !output.lines().any(|l| ARP_IFACE.is_match(l));
    let mut out = Vec::new();
    for line in output.lines() {
        if let Some(c) = ARP_IFACE.captures(line) {
            in_section = &c[1] == local_ip;
            continue;
        }
        if !in_section {
            continue;
        }
        if let Some(c) = ARP_LINE.captures(line) {
            let ip = c[1].to_string();
            let mac = c[2].to_lowercase().replace('-', ":");
            let first: u8 = ip.split('.').next().and_then(|o| o.parse().ok()).unwrap_or(0);
            let broadcast = ip.ends_with(".255") || mac == "ff:ff:ff:ff:ff:ff" || mac.starts_with("01:00:5e") || (224..=239).contains(&first);
            if !broadcast {
                out.push((ip, mac));
            }
        }
    }
    out
}

/// Default gateway from `route print -4` (or `ip route` on Linux).
pub fn parse_gateway(output: &str) -> Option<String> {
    static ROUTE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?m)^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})").unwrap()
    });
    static LINUX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"default via (\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})").unwrap());
    ROUTE.captures(output).or_else(|| LINUX.captures(output)).map(|c| c[1].to_string())
}

pub fn is_private_mac(mac: &str) -> bool {
    // The "locally administered" bit: second hex digit is 2, 6, A or E.
    mac.chars().nth(1).is_some_and(|c| matches!(c.to_ascii_lowercase(), '2' | '6' | 'a' | 'e'))
}

/// A best guess at what a device is, from its ports, name and MAC.
pub fn classify(ports: &[u16], name: &str, mac: &str, is_gateway: bool, is_me: bool) -> String {
    let n = name.to_lowercase();
    let has = |p: u16| ports.contains(&p);
    let pi_ouis = ["b8:27:eb", "dc:a6:32", "e4:5f:01", "d8:3a:dd", "2c:cf:67"];
    if is_me {
        return "This PC".into();
    }
    if is_gateway {
        return "Router".into();
    }
    if has(62078) || n.contains("iphone") || n.contains("ipad") {
        return if n.contains("ipad") { "iPad".into() } else { "iPhone".into() };
    }
    if n.contains("android") || n.contains("galaxy") || n.contains("pixel") || n.contains("redmi") {
        return "Android phone".into();
    }
    if has(8008) || n.contains("chromecast") || n.contains("google-tv") || n.contains("nest") {
        return "Google Cast device".into();
    }
    if n.contains("tv") || n.contains("bravia") || n.contains("webos") || n.contains("tizen") {
        return "Smart TV".into();
    }
    if has(554) || n.contains("cam") {
        return "Camera".into();
    }
    if has(1883) || n.contains("hue") || n.contains("home") || n.contains("echo") || n.contains("alexa") {
        return "Smart home".into();
    }
    if pi_ouis.iter().any(|o| mac.starts_with(o)) {
        return "Raspberry Pi".into();
    }
    if n.contains("printer") || n.contains("epson") || n.contains("hp") && n.contains("print") {
        return "Printer".into();
    }
    if has(445) || n.starts_with("desktop-") || n.starts_with("laptop-") || n.contains("pc") {
        return "Computer".into();
    }
    if has(22) {
        return "Linux device".into();
    }
    if is_private_mac(mac) {
        return "Phone or tablet".into();
    }
    "Device".into()
}

pub fn local_ipv4() -> Option<Ipv4Addr> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("8.8.8.8:80").ok()?; // picks the outgoing interface; nothing is sent
    match s.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() => Some(ip),
        _ => None,
    }
}

fn connect_ms(ip: Ipv4Addr, port: u16, timeout: Duration) -> Option<u32> {
    let t = Instant::now();
    TcpStream::connect_timeout(&SocketAddr::new(IpAddr::V4(ip), port), timeout)
        .ok()
        .map(|_| t.elapsed().as_millis().max(1) as u32)
}

fn run_hidden(cmd: &str, args: &[&str]) -> String {
    let mut c = std::process::Command::new(cmd);
    c.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // no console window
    }
    c.output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
}

fn reverse_name(ip: Ipv4Addr) -> String {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(dns_lookup::lookup_addr(&IpAddr::V4(ip)).ok());
    });
    match rx.recv_timeout(Duration::from_millis(1200)) {
        Ok(Some(n)) if n != ip.to_string() => n.trim_end_matches(".lan").trim_end_matches(".local").trim_end_matches(".home").to_string(),
        _ => String::new(),
    }
}

pub fn scan() -> Result<ScanResult, String> {
    let t0 = Instant::now();
    let me = local_ipv4().ok_or("You don't seem to be connected to a network.")?;
    let [a, b, c, _] = me.octets();

    // 1. Touch every address so the ARP table fills, and note open ports.
    let open: std::sync::Mutex<HashMap<Ipv4Addr, (Vec<u16>, Option<u32>)>> = Default::default();
    let udp = UdpSocket::bind("0.0.0.0:0").ok();
    let hosts: Vec<u8> = (1u8..=254).collect();
    std::thread::scope(|s| {
        for chunk in hosts.chunks(16) {
            let open = &open;
            let udp = udp.as_ref();
            s.spawn(move || {
                for &d in chunk {
                    let ip = Ipv4Addr::new(a, b, c, d);
                    if let Some(u) = udp {
                        let _ = u.send_to(&[0u8], SocketAddr::new(IpAddr::V4(ip), 9));
                    }
                    for &p in PORTS {
                        if let Some(ms) = connect_ms(ip, p, Duration::from_millis(180)) {
                            let mut m = open.lock().unwrap();
                            let e = m.entry(ip).or_insert((vec![], None));
                            e.0.push(p);
                            e.1 = Some(e.1.map_or(ms, |x: u32| x.min(ms)));
                        }
                    }
                }
            });
        }
    });
    std::thread::sleep(Duration::from_millis(400));

    // 2. Read the ARP table and the default gateway.
    let arp = parse_arp(&run_hidden("arp", &["-a"]), &me.to_string());
    let gateway = if cfg!(windows) { parse_gateway(&run_hidden("route", &["print", "-4"])) } else { parse_gateway(&run_hidden("ip", &["route"])) };
    let open = open.into_inner().unwrap();

    let mut seen: HashMap<String, Device> = HashMap::new();
    let add = |seen: &mut HashMap<String, Device>, ip: String, mac: String| {
        let addr: Ipv4Addr = match ip.parse() { Ok(x) => x, Err(_) => return };
        if addr.octets()[..3] != [a, b, c] {
            return;
        }
        let (ports, latency) = open.get(&addr).cloned().unwrap_or_default();
        let is_gw = gateway.as_deref() == Some(ip.as_str());
        let is_me = addr == me;
        seen.insert(ip.clone(), Device { ip, private_mac: is_private_mac(&mac), mac, name: String::new(), kind: String::new(), ports, latency_ms: latency, is_gateway: is_gw, is_me });
    };
    for (ip, mac) in arp {
        add(&mut seen, ip, mac);
    }
    for ip in open.keys() {
        if !seen.contains_key(&ip.to_string()) {
            add(&mut seen, ip.to_string(), String::new());
        }
    }
    if !seen.contains_key(&me.to_string()) {
        add(&mut seen, me.to_string(), String::new());
    }

    // 3. Names (in parallel, capped) and a best guess at each device type.
    let mut devices: Vec<Device> = seen.into_values().collect();
    std::thread::scope(|s| {
        for d in devices.iter_mut() {
            s.spawn(move || {
                d.name = reverse_name(d.ip.parse().unwrap());
                d.kind = classify(&d.ports, &d.name, &d.mac, d.is_gateway, d.is_me);
            });
        }
    });
    devices.sort_by_key(|d| d.ip.rsplit('.').next().and_then(|x| x.parse::<u8>().ok()).unwrap_or(0));

    let gw_addr: Option<Ipv4Addr> = gateway.as_deref().and_then(|g| g.parse().ok());
    let gateway_ms = gw_addr.and_then(|g| [80, 443, 53].iter().find_map(|&p| connect_ms(g, p, Duration::from_millis(500))));
    let internet_ms = connect_ms(Ipv4Addr::new(1, 1, 1, 1), 443, Duration::from_millis(1500));

    Ok(ScanResult { local_ip: me.to_string(), gateway, gateway_ms, internet_ms, devices, took_ms: t0.elapsed().as_millis() as u64 })
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIN_ARP: &str = "
Interface: 192.168.1.23 --- 0xb
  Internet Address      Physical Address      Type
  192.168.1.1           a4-2b-b0-11-22-33     dynamic
  192.168.1.40          b8-27-eb-aa-bb-cc     dynamic
  192.168.1.55          5a-12-34-56-78-9a     dynamic
  192.168.1.255         ff-ff-ff-ff-ff-ff     static
  224.0.0.22            01-00-5e-00-00-16     static

Interface: 172.20.0.1 --- 0x14
  Internet Address      Physical Address      Type
  172.20.0.9            00-15-5d-00-00-01     dynamic
";

    #[test]
    fn arp_keeps_only_our_interface_and_real_devices() {
        let v = parse_arp(WIN_ARP, "192.168.1.23");
        assert_eq!(v.len(), 3);
        assert_eq!(v[0], ("192.168.1.1".into(), "a4:2b:b0:11:22:33".into()));
        assert!(v.iter().all(|(ip, _)| ip.starts_with("192.168.1.")));
    }

    #[test]
    fn gateway_from_route_print() {
        let r = "Network Destination        Netmask          Gateway       Interface  Metric\n          0.0.0.0          0.0.0.0      192.168.1.1     192.168.1.23     35\n";
        assert_eq!(parse_gateway(r).as_deref(), Some("192.168.1.1"));
        assert_eq!(parse_gateway("default via 10.0.0.1 dev wlan0").as_deref(), Some("10.0.0.1"));
    }

    #[test]
    fn device_guesses() {
        assert_eq!(classify(&[], "", "", true, false), "Router");
        assert_eq!(classify(&[62078], "", "5a:00:00:00:00:00", false, false), "iPhone");
        assert_eq!(classify(&[], "", "b8:27:eb:00:00:01", false, false), "Raspberry Pi");
        assert_eq!(classify(&[8008], "", "", false, false), "Google Cast device");
        assert_eq!(classify(&[445], "DESKTOP-ABC", "", false, false), "Computer");
        assert_eq!(classify(&[], "", "5a:12:34:56:78:9a", false, false), "Phone or tablet");
        assert!(is_private_mac("da:00:00:00:00:00"));
        assert!(!is_private_mac("a4:2b:b0:11:22:33"));
    }
}
