//! Live system vitals for the HUD: CPU, memory, disk, network throughput, battery-free.

use serde::Serialize;
use std::sync::Mutex;
use std::time::Instant;
use sysinfo::{Disks, Networks, System};

pub struct Monitor {
    inner: Mutex<(Option<System>, Option<Networks>, Instant)>,
}

impl Default for Monitor {
    fn default() -> Self {
        let mut sys = System::new().ok();
        if let Some(s) = sys.as_mut() {
            s.refresh_cpu_usage();
            s.refresh_memory();
        }
        Self { inner: Mutex::new((sys, Networks::new_with_refreshed_list().ok(), Instant::now())) }
    }
}

#[derive(Serialize)]
pub struct Stats {
    pub cpu: f32,
    pub cores: usize,
    pub mem_used_gb: f64,
    pub mem_total_gb: f64,
    pub disk_used_gb: f64,
    pub disk_total_gb: f64,
    pub net_down_kbps: f64,
    pub net_up_kbps: f64,
    pub uptime_s: u64,
    pub host: String,
    pub os: String,
}

const GB: f64 = 1024.0 * 1024.0 * 1024.0;

impl Monitor {
    pub fn sample(&self) -> Stats {
        let mut g = self.inner.lock().unwrap();
        let (sys, nets, last) = &mut *g;
        if let Some(s) = sys.as_mut() {
            s.refresh_cpu_usage();
            s.refresh_memory();
        }
        let secs = last.elapsed().as_secs_f64().max(0.2);
        *last = Instant::now();
        let (rx, tx) = match nets.as_mut() {
            Some(n) => {
                n.refresh(true);
                n.iter().fold((0u64, 0u64), |(r, t), (_, d)| (r + d.received(), t + d.transmitted()))
            }
            None => (0, 0),
        };
        let (total, avail) = Disks::new_with_refreshed_list()
            .map(|d| d.iter().fold((0u64, 0u64), |(t, a), d| (t + d.total_space(), a + d.available_space())))
            .unwrap_or((0, 0));
        let (cpu, cores, used, tot) = sys.as_ref().map_or((0.0, 0, 0, 0), |s| (s.global_cpu_usage(), s.cpus().len(), s.used_memory(), s.total_memory()));
        Stats {
            cpu,
            cores,
            mem_used_gb: used as f64 / GB,
            mem_total_gb: tot as f64 / GB,
            disk_used_gb: total.saturating_sub(avail) as f64 / GB,
            disk_total_gb: total as f64 / GB,
            net_down_kbps: rx as f64 * 8.0 / 1000.0 / secs,
            net_up_kbps: tx as f64 * 8.0 / 1000.0 / secs,
            uptime_s: System::uptime().unwrap_or(0),
            host: System::host_name().unwrap_or_default(),
            os: System::long_os_version().unwrap_or_default(),
        }
    }
}

/// One spoken sentence summarising the machine's state.
pub fn spoken(s: &Stats, sir: &str) -> String {
    let mem = if s.mem_total_gb > 0.0 { s.mem_used_gb / s.mem_total_gb * 100.0 } else { 0.0 };
    let disk_free = s.disk_total_gb - s.disk_used_gb;
    let mood = if s.cpu > 85.0 || mem > 90.0 { "She's working hard" } else if s.cpu > 50.0 { "Running steadily" } else { "All systems nominal" };
    format!(
        "{mood}{sir}. Processor at {:.0}%, memory at {:.0}%, and {:.0} gigabytes of disk free.",
        s.cpu, mem, disk_free
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn samples_and_speaks() {
        let m = Monitor::default();
        let s = m.sample();
        assert!(s.mem_total_gb > 0.0);
        let line = spoken(&s, ", sir");
        assert!(line.contains("Processor at"));
    }
}
