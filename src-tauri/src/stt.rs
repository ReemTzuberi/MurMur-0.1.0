//! Speech to text with whisper.cpp (through whisper-rs). Runs entirely on this machine.

use std::path::Path;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

pub fn load(model_path: &Path) -> Result<WhisperContext, String> {
    let p = model_path.to_str().ok_or("Model path is not valid text")?;
    WhisperContext::new_with_params(p, WhisperContextParameters::default())
        .map_err(|e| format!("Could not load the speech model: {e}"))
}

/// True when the recording is basically silence. Whisper tends to invent text
/// ("Thank you.") for silent audio, so we never send it.
pub fn is_silent(samples: &[f32]) -> bool {
    let win = 480; // 30 ms at 16 kHz
    let loudest = samples
        .chunks(win)
        .map(|c| (c.iter().map(|x| x * x).sum::<f32>() / c.len() as f32).sqrt())
        .fold(0f32, f32::max);
    loudest < 0.006
}

pub fn transcribe(ctx: &WhisperContext, samples: &[f32], english_only: bool) -> Result<String, String> {
    if samples.len() < 16_000 / 3 || is_silent(samples) {
        return Ok(String::new());
    }
    let mut state = ctx.create_state().map_err(|e| format!("Speech engine error: {e}"))?;
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(8) as i32;
    params.set_n_threads(threads);
    params.set_language(if english_only { Some("en") } else { None });
    params.set_translate(false);
    params.set_no_context(true);
    params.set_suppress_blank(true);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);

    // pad a little silence on each side; Whisper clips very short audio otherwise
    let mut padded = vec![0f32; 3200];
    padded.extend_from_slice(samples);
    padded.extend(std::iter::repeat(0f32).take(3200));

    // Whisper normally encodes a full 30 s window. For short dictation, encode only what was
    // spoken (50 frames per second plus a margin): several times faster, same text.
    let secs = padded.len() as f32 / 16_000.0;
    if secs < 28.0 {
        // A generous margin (and a floor) keeps accuracy and avoids repetition loops.
        let ctx = ((((secs * 50.0) as i32 + 256).max(512) + 63) / 64 * 64).min(1500);
        params.set_audio_ctx(ctx);
        params.set_single_segment(true);
        // People say about 3 words a second. Capping output stops a stuck decoder from
        // repeating itself for tens of seconds.
        params.set_max_tokens(((secs * 8.0) as i32 + 24).min(224));
    }
    params.set_no_timestamps(true);
    params.set_temperature_inc(0.0); // no slow retry passes

    state.full(params, &padded).map_err(|e| format!("Transcription failed: {e}"))?;
    let n = state.full_n_segments().map_err(|e| e.to_string())?;
    let mut out = String::new();
    for i in 0..n {
        out.push_str(&state.full_get_segment_text(i).map_err(|e| e.to_string())?);
    }
    Ok(out.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_is_detected() {
        assert!(is_silent(&vec![0.0; 16_000]));
        assert!(is_silent(&vec![0.001; 16_000]));
        let mut loud = vec![0.0; 16_000];
        for (i, s) in loud.iter_mut().enumerate().skip(4000).take(2000) {
            *s = if i % 2 == 0 { 0.2 } else { -0.2 };
        }
        assert!(!is_silent(&loud));
    }
}
