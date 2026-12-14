//! Voice identity: a small "voiceprint" (the average shape of your voice's spectrum, as
//! MFCC statistics) to tell your voice from other people's. Good enough to stop a guest or a
//! video from running risky commands; it is NOT a password and can be fooled by a recording.

use std::f32::consts::PI;
use std::sync::Mutex;

const RATE: f32 = 16_000.0;
const FRAME: usize = 400; // 25 ms
const HOP: usize = 160; // 10 ms
const NFFT: usize = 512;
const MELS: usize = 26;
const CEPS: usize = 13;

fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let ang = -2.0 * PI / len as f32;
        for start in (0..n).step_by(len) {
            for k in 0..len / 2 {
                let (wr, wi) = ((ang * k as f32).cos(), (ang * k as f32).sin());
                let (a, b) = (start + k, start + k + len / 2);
                let (xr, xi) = (re[b] * wr - im[b] * wi, re[b] * wi + im[b] * wr);
                re[b] = re[a] - xr;
                im[b] = im[a] - xi;
                re[a] += xr;
                im[a] += xi;
            }
        }
        len <<= 1;
    }
}

fn mel(f: f32) -> f32 {
    2595.0 * (1.0 + f / 700.0).log10()
}

fn mel_inv(m: f32) -> f32 {
    700.0 * (10f32.powf(m / 2595.0) - 1.0)
}

fn filterbank() -> Vec<Vec<(usize, f32)>> {
    let (lo, hi) = (mel(100.0), mel(7600.0));
    let pts: Vec<f32> = (0..MELS + 2).map(|i| mel_inv(lo + (hi - lo) * i as f32 / (MELS + 1) as f32)).collect();
    let bin = |f: f32| ((NFFT as f32 + 1.0) * f / RATE).floor() as usize;
    (0..MELS)
        .map(|m| {
            let (a, b, c) = (bin(pts[m]), bin(pts[m + 1]), bin(pts[m + 2]).min(NFFT / 2));
            let mut w = Vec::new();
            for k in a..=c {
                let v = if k <= b { (k - a) as f32 / (b - a).max(1) as f32 } else { (c - k) as f32 / (c - b).max(1) as f32 };
                if v > 0.0 {
                    w.push((k, v));
                }
            }
            w
        })
        .collect()
}

/// MFCC frames of the louder (voiced) part of the clip.
fn mfcc(samples: &[f32]) -> Vec<[f32; CEPS]> {
    if samples.len() < FRAME * 10 {
        return vec![];
    }
    let fb = filterbank();
    let win: Vec<f32> = (0..FRAME).map(|i| 0.54 - 0.46 * (2.0 * PI * i as f32 / (FRAME - 1) as f32).cos()).collect();
    let mut frames = Vec::new();
    let mut energies = Vec::new();
    let mut i = 0;
    while i + FRAME <= samples.len() {
        let mut re = vec![0f32; NFFT];
        let mut im = vec![0f32; NFFT];
        let mut e = 0.0;
        for k in 0..FRAME {
            // pre-emphasis lifts the high frequencies where speakers differ most
            let x = samples[i + k] - if i + k > 0 { 0.97 * samples[i + k - 1] } else { 0.0 };
            re[k] = x * win[k];
            e += x * x;
        }
        fft(&mut re, &mut im);
        let pow: Vec<f32> = (0..=NFFT / 2).map(|k| (re[k] * re[k] + im[k] * im[k]) / NFFT as f32).collect();
        let logmel: Vec<f32> = fb.iter().map(|f| (f.iter().map(|(k, w)| pow[*k] * w).sum::<f32>() + 1e-10).ln()).collect();
        let mut c = [0f32; CEPS];
        for (n, cn) in c.iter_mut().enumerate() {
            *cn = logmel.iter().enumerate().map(|(m, v)| v * (PI * n as f32 * (m as f32 + 0.5) / MELS as f32).cos()).sum();
        }
        frames.push(c);
        energies.push(e);
        i += HOP;
    }
    // keep the loudest 60% of frames (drops silence between words)
    let mut sorted = energies.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let cut = sorted[(sorted.len() as f32 * 0.4) as usize];
    let loud = sorted[sorted.len() - 1];
    if loud < 1e-4 {
        return vec![];
    }
    frames.into_iter().zip(energies).filter(|(_, e)| *e >= cut && *e > 1e-6).map(|(c, _)| c).collect()
}

/// A voiceprint for one clip (16 kHz mono): mean and spread of MFCC 1–12. None if too quiet or short.
pub fn embed(samples: &[f32]) -> Option<Vec<f32>> {
    let f = mfcc(samples);
    if f.len() < 40 {
        return None;
    }
    let n = f.len() as f32;
    let mut mean = [0f32; CEPS];
    for c in &f {
        for k in 0..CEPS {
            mean[k] += c[k] / n;
        }
    }
    let mut sd = [0f32; CEPS];
    for c in &f {
        for k in 0..CEPS {
            sd[k] += (c[k] - mean[k]).powi(2) / n;
        }
    }
    let mut v: Vec<f32> = (1..CEPS).map(|k| mean[k] / 10.0).collect();
    v.extend((1..CEPS).map(|k| sd[k].sqrt() / 10.0));
    Some(v)
}

pub fn similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let dot: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let na: f32 = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let nb: f32 = b.iter().map(|x| x * x).sum::<f32>().sqrt();
    if na == 0.0 || nb == 0.0 {
        0.0
    } else {
        dot / (na * nb)
    }
}

/// Average several clips into one print, and pick a match threshold from how alike they were.
pub fn enroll(clips: &[Vec<f32>]) -> Option<(Vec<f32>, f32)> {
    if clips.len() < 2 || clips.iter().any(|c| c.len() != clips[0].len()) {
        return None;
    }
    let n = clips.len() as f32;
    let print: Vec<f32> = (0..clips[0].len()).map(|k| clips.iter().map(|c| c[k]).sum::<f32>() / n).collect();
    let worst = clips.iter().map(|c| similarity(c, &print)).fold(1.0f32, f32::min);
    Some((print, (worst - 0.06).clamp(0.6, 0.95)))
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct Verdict {
    /// "you" | "someone else" | "not set up" | "typed"
    pub who: &'static str,
    pub score: f32,
    pub at: u64,
}

static LAST: Mutex<Option<Verdict>> = Mutex::new(None);

pub fn last() -> Option<Verdict> {
    *LAST.lock().unwrap()
}

pub fn set_last(v: Verdict) {
    *LAST.lock().unwrap() = Some(v);
}

/// Check a spoken request against the saved print and remember the result for the command it carries.
pub fn note(print: &[f32], threshold: f32, samples: &[f32], now: u64) -> Verdict {
    let v = if print.is_empty() {
        Verdict { who: "not set up", score: 0.0, at: now }
    } else {
        match embed(samples) {
            Some(e) => {
                let s = similarity(&e, print);
                Verdict { who: if s >= threshold { "you" } else { "someone else" }, score: s, at: now }
            }
            None => Verdict { who: "someone else", score: 0.0, at: now },
        }
    };
    set_last(v);
    v
}

/// May a risky command run? Typed requests and a matching voice in the last half minute may.
pub fn allowed(lock_on: bool, now: u64) -> bool {
    if !lock_on {
        return true;
    }
    matches!(last(), Some(v) if (v.who == "you" || v.who == "typed") && now.saturating_sub(v.at) < 30_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A crude "voice": a buzzing source at some pitch through two formant-like resonances,
    /// with syllable-like loudness changes.
    fn voice(pitch: f32, f1: f32, f2: f32, seed: u32, secs: f32) -> Vec<f32> {
        let n = (RATE * secs) as usize;
        let mut rng = seed;
        let mut out = Vec::with_capacity(n);
        for i in 0..n {
            let t = i as f32 / RATE;
            let vib = 1.0 + 0.03 * (2.0 * PI * 5.0 * t + seed as f32).sin();
            let mut x = 0.0;
            for h in 1..40 {
                let f = pitch * vib * h as f32;
                if f > 7800.0 {
                    break;
                }
                let g = 1.0 / (1.0 + ((f - f1) / 120.0).powi(2)) + 0.7 / (1.0 + ((f - f2) / 180.0).powi(2)) + 0.02;
                x += g * (2.0 * PI * f * t).sin() / h as f32;
            }
            rng = rng.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            let noise = ((rng >> 16) as f32 / 65_536.0 - 0.5) * 0.01;
            let env = (0.5 + 0.5 * (2.0 * PI * 3.0 * t + seed as f32 * 0.7).sin()).max(0.05);
            out.push(x * env * 0.2 + noise);
        }
        out
    }

    #[test]
    fn same_voice_matches_other_voice_does_not() {
        let me: Vec<Vec<f32>> = (0..3).map(|s| embed(&voice(120.0, 650.0, 1200.0, s + 1, 3.0)).unwrap()).collect();
        let (print, thr) = enroll(&me).unwrap();
        // (similarity directly: note() writes the shared "last verdict" the gate test uses)
        let again = similarity(&embed(&voice(122.0, 660.0, 1190.0, 9, 3.0)).unwrap(), &print);
        assert!(again >= thr, "score {again} thr {thr}");
        let other = similarity(&embed(&voice(210.0, 400.0, 2400.0, 4, 3.0)).unwrap(), &print);
        assert!(other < thr, "score {other} thr {thr}");
    }

    #[test]
    fn silence_and_gate() {
        assert!(embed(&vec![0.0; 48_000]).is_none());
        assert!(embed(&vec![0.1; 1000]).is_none());
        assert_eq!(note(&[], 0.8, &vec![0.0; 16_000], 5).who, "not set up");
        assert!(allowed(false, 0));
        set_last(Verdict { who: "someone else", score: 0.1, at: 100 });
        assert!(!allowed(true, 200));
        set_last(Verdict { who: "you", score: 0.95, at: 100 });
        assert!(allowed(true, 200));
        assert!(!allowed(true, 100 + 31_000));
    }
}
