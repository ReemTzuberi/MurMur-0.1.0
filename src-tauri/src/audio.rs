//! Microphone capture. cpal streams are not Send, so each recording lives on its own thread.
//! Output is always 16 kHz mono f32, which is what Whisper wants.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, SizedSample};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const TARGET_RATE: u32 = 16_000;

pub struct Recorder {
    stop: Sender<()>,
    handle: JoinHandle<Vec<f32>>,
}

impl Recorder {
    /// Starts capturing. `on_level` is called ~30x/second with a 0..1 loudness value.
    /// Errors (no mic, permission denied) come back synchronously.
    pub fn start(on_level: impl Fn(f32) + Send + 'static) -> Result<Recorder, String> {
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();

        let handle = std::thread::spawn(move || {
            let buf: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
            let built = build_stream(buf.clone(), on_level);
            let (stream, rate) = match built {
                Ok(v) => v,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return Vec::new();
                }
            };
            if let Err(e) = stream.play() {
                let _ = ready_tx.send(Err(format!("Could not start the microphone: {e}")));
                return Vec::new();
            }
            let _ = ready_tx.send(Ok(()));
            let _ = stop_rx.recv();
            drop(stream);
            let raw = std::mem::take(&mut *buf.lock().unwrap());
            resample_linear(&raw, rate, TARGET_RATE)
        });

        match ready_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(Recorder { stop: stop_tx, handle }),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("The microphone took too long to start.".into()),
        }
    }

    pub fn finish(self) -> Vec<f32> {
        let _ = self.stop.send(());
        self.handle.join().unwrap_or_default()
    }
}

fn build_stream(
    buf: Arc<Mutex<Vec<f32>>>,
    on_level: impl Fn(f32) + Send + 'static,
) -> Result<(cpal::Stream, u32), String> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or("No microphone found. Plug one in or check Windows sound settings.")?;
    let cfg = device
        .default_input_config()
        .map_err(|e| format!("Microphone unavailable: {e}"))?;
    let rate = cfg.sample_rate().0;
    let channels = cfg.channels() as usize;
    let fmt = cfg.sample_format();
    let cfg: cpal::StreamConfig = cfg.into();

    match fmt {
        SampleFormat::F32 => make::<f32>(&device, &cfg, channels, buf, on_level),
        SampleFormat::I16 => make::<i16>(&device, &cfg, channels, buf, on_level),
        SampleFormat::U16 => make::<u16>(&device, &cfg, channels, buf, on_level),
        other => Err(format!("Unsupported microphone format: {other:?}")),
    }
    .map(|s| (s, rate))
}

fn make<T>(
    device: &cpal::Device,
    cfg: &cpal::StreamConfig,
    channels: usize,
    buf: Arc<Mutex<Vec<f32>>>,
    on_level: impl Fn(f32) + Send + 'static,
) -> Result<cpal::Stream, String>
where
    T: SizedSample + 'static,
    f32: cpal::FromSample<T>,
{
    let mut last_emit = Instant::now();
    let mut peak = 0f32;
    device
        .build_input_stream(
            cfg,
            move |data: &[T], _| {
                let mut mono = Vec::with_capacity(data.len() / channels.max(1));
                for frame in data.chunks(channels.max(1)) {
                    let sum: f32 = frame.iter().map(|s| f32::from_sample_(*s)).sum();
                    mono.push(sum / frame.len() as f32);
                }
                let rms = (mono.iter().map(|x| x * x).sum::<f32>() / mono.len().max(1) as f32).sqrt();
                peak = peak.max(rms);
                if last_emit.elapsed() >= Duration::from_millis(33) {
                    // gentle curve so quiet speech still moves the orb
                    on_level((peak * 7.0).sqrt().min(1.0));
                    peak = 0.0;
                    last_emit = Instant::now();
                }
                if let Ok(mut b) = buf.lock() {
                    b.extend_from_slice(&mono);
                }
            },
            |e| eprintln!("microphone stream error: {e}"),
            None,
        )
        .map_err(|e| format!("Could not open the microphone: {e}"))
}

trait FromSampleExt<T> {
    fn from_sample_(s: T) -> f32;
}
impl<T> FromSampleExt<T> for f32
where
    f32: cpal::FromSample<T>,
{
    fn from_sample_(s: T) -> f32 {
        <f32 as cpal::FromSample<T>>::from_sample_(s)
    }
}

pub fn resample_linear(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if input.is_empty() || from == to {
        return input.to_vec();
    }
    let ratio = from as f64 / to as f64;
    let n = (input.len() as f64 / ratio) as usize;
    (0..n)
        .map(|i| {
            let pos = i as f64 * ratio;
            let i0 = pos as usize;
            let i1 = (i0 + 1).min(input.len() - 1);
            let f = (pos - i0 as f64) as f32;
            input[i0] * (1.0 - f) + input[i1] * f
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resample_length_and_identity() {
        let one_sec_48k = vec![0.5f32; 48_000];
        assert_eq!(resample_linear(&one_sec_48k, 48_000, 16_000).len(), 16_000);
        assert_eq!(resample_linear(&[0.1, 0.2], 16_000, 16_000), vec![0.1, 0.2]);
        assert!(resample_linear(&[], 44_100, 16_000).is_empty());
    }
}

// ───────────── continuous capture (wake word) ─────────────

/// Opens the default microphone and calls `on_chunk` with mono samples at the device rate.
/// Returns the stream (keep it alive on the calling thread) and the device sample rate.
pub fn open_stream(on_chunk: impl FnMut(&[f32]) + Send + 'static) -> Result<(cpal::Stream, u32), String> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or("No microphone found.")?;
    let cfg = device.default_input_config().map_err(|e| format!("Microphone unavailable: {e}"))?;
    let rate = cfg.sample_rate().0;
    let channels = cfg.channels() as usize;
    let fmt = cfg.sample_format();
    let cfg: cpal::StreamConfig = cfg.into();
    let stream = match fmt {
        SampleFormat::F32 => make_stream::<f32>(&device, &cfg, channels, on_chunk),
        SampleFormat::I16 => make_stream::<i16>(&device, &cfg, channels, on_chunk),
        SampleFormat::U16 => make_stream::<u16>(&device, &cfg, channels, on_chunk),
        other => Err(format!("Unsupported microphone format: {other:?}")),
    }?;
    stream.play().map_err(|e| format!("Could not start the microphone: {e}"))?;
    Ok((stream, rate))
}

fn make_stream<T>(
    device: &cpal::Device,
    cfg: &cpal::StreamConfig,
    channels: usize,
    mut on_chunk: impl FnMut(&[f32]) + Send + 'static,
) -> Result<cpal::Stream, String>
where
    T: SizedSample + 'static,
    f32: cpal::FromSample<T>,
{
    device
        .build_input_stream(
            cfg,
            move |data: &[T], _| {
                let mono: Vec<f32> = data
                    .chunks(channels.max(1))
                    .map(|f| f.iter().map(|s| f32::from_sample_(*s)).sum::<f32>() / f.len() as f32)
                    .collect();
                on_chunk(&mono);
            },
            |e| eprintln!("microphone stream error: {e}"),
            None,
        )
        .map_err(|e| format!("Could not open the microphone: {e}"))
}

pub fn rms(frame: &[f32]) -> f32 {
    (frame.iter().map(|x| x * x).sum::<f32>() / frame.len().max(1) as f32).sqrt()
}
