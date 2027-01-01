//! PulseFX Native Audio SDK.
//!
//! Currently ships DeepFilterNet3 (48 kHz, 10 ms / 480-sample hop) backed by Tract pulse
//! and Tract's streaming `PulsedIstft` op.

pub mod dfn3;

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Context, Result};
use parking_lot::Mutex;
use pulsefx_core::{
    AudioFxStats, Dfn3Config, Dfn3Params, Effect, find_audio_model, load_verified_bytes,
};

pub use dfn3::Dfn3Engine;
pub use pulsefx_core::{Backend, BackendChoice, BackendInfo};

/// Backends audio can use on this platform. Only the CPU today.
pub fn audio_backends() -> Vec<BackendInfo> {
    pulsefx_tract::list_backends(Effect::Audio)
}

/// The backend [`BackendChoice::Auto`] picks for audio on this machine.
pub fn default_audio_backend() -> Result<Backend> {
    pulsefx_tract::default_backend(Effect::Audio)
}

pub struct PulseFxAudioConfig {
    pub model_id: String,
    pub weights_dir: std::path::PathBuf,
    pub verify_sha256: bool,
}

/// Shared, thread-safe live control handle for [`PulseFxAudio`].
#[derive(Clone)]
pub struct PulseFxAudioHandle {
    enabled: Arc<AtomicBool>,
    params: Arc<Mutex<Dfn3Params>>,
    stats: Arc<Mutex<AudioFxStats>>,
}

impl PulseFxAudioHandle {
    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn set_params(&self, params: Dfn3Params) {
        *self.params.lock() = params;
    }

    pub fn params(&self) -> Dfn3Params {
        *self.params.lock()
    }

    pub fn stats(&self) -> AudioFxStats {
        let mut st = self.stats.lock().clone();
        st.enabled = self.enabled.load(Ordering::Relaxed);
        st
    }
}

pub struct PulseFxAudio {
    engine: Dfn3Engine,
    enabled: Arc<AtomicBool>,
    params: Arc<Mutex<Dfn3Params>>,
    stats: Arc<Mutex<AudioFxStats>>,
    was_enabled: bool,
    hops_processed: u64,
    scratch_out: Vec<f32>,
}

impl PulseFxAudio {
    /// [`Self::from_weights_dir_on`] with the default backend.
    pub fn from_weights_dir(
        weights_dir: &Path,
        model_id: &str,
        verify_sha256: bool,
    ) -> Result<Self> {
        Self::from_weights_dir_on(weights_dir, model_id, verify_sha256, BackendChoice::Auto)
    }

    /// Load the model on `backend`, chosen apart from the video one. Fails when audio cannot run
    /// on it, see [`audio_backends`].
    pub fn from_weights_dir_on(
        weights_dir: &Path,
        model_id: &str,
        verify_sha256: bool,
        backend: impl Into<BackendChoice>,
    ) -> Result<Self> {
        // The engine below is the CPU one, the only backend `candidates` lets through for audio.
        let backend = pulsefx_tract::candidates(Effect::Audio, backend.into())?[0];
        let def = find_audio_model(model_id)?;
        if def.id != "dfn3-48k" || def.files.len() != 3 || def.dfn3.is_none() {
            anyhow::bail!(
                "Native audio currently runs DeepFilterNet3 only (dfn3-48k); {model_id} is listed in the shared catalogue for the web SDK"
            );
        }
        let cfg: Dfn3Config = def.dfn3.unwrap_or_default();
        let default_params: Dfn3Params = def.params.unwrap_or_default();

        if verify_sha256 && def.sha256.len() != def.files.len() {
            anyhow::bail!("audio model {model_id} missing sha256 entries for verification");
        }
        let enc_sha = if verify_sha256 {
            def.sha256.first().map(String::as_str)
        } else {
            None
        };
        let erb_sha = if verify_sha256 {
            def.sha256.get(1).map(String::as_str)
        } else {
            None
        };
        let df_sha = if verify_sha256 {
            def.sha256.get(2).map(String::as_str)
        } else {
            None
        };

        let enc = load_verified_bytes(&weights_dir.join(&def.files[0]), enc_sha)
            .context("loading DFN3 encoder")?;
        let erb = load_verified_bytes(&weights_dir.join(&def.files[1]), erb_sha)
            .context("loading DFN3 ERB decoder")?;
        let df = load_verified_bytes(&weights_dir.join(&def.files[2]), df_sha)
            .context("loading DFN3 DF decoder")?;

        let engine = Dfn3Engine::load(cfg, default_params, &enc, &erb, &df)?;
        let hop = engine.hop_size();
        let stats = AudioFxStats {
            enabled: true,
            model_id: model_id.to_string(),
            inference_backend: Some(backend),
            ..Default::default()
        };
        Ok(Self {
            engine,
            enabled: Arc::new(AtomicBool::new(true)),
            params: Arc::new(Mutex::new(default_params)),
            stats: Arc::new(Mutex::new(stats)),
            was_enabled: true,
            hops_processed: 0,
            scratch_out: vec![0.0; hop],
        })
    }

    pub fn handle(&self) -> PulseFxAudioHandle {
        PulseFxAudioHandle {
            enabled: Arc::clone(&self.enabled),
            params: Arc::clone(&self.params),
            stats: Arc::clone(&self.stats),
        }
    }

    /// Process one 10 ms mono 48 kHz frame (480 samples) in-place.
    pub fn process_frame_in_place(&mut self, samples: &mut [f32]) -> Result<()> {
        let on = self.enabled.load(Ordering::Relaxed);
        if !on {
            self.was_enabled = false;
            if let Some(mut st) = self.stats.try_lock() {
                st.enabled = false;
            }
            return Ok(());
        }
        if !self.was_enabled {
            self.engine.reset()?;
            self.was_enabled = true;
        }
        if let Some(p) = self.params.try_lock()
            && *p != self.engine.params()
        {
            self.engine.set_params(*p);
        }
        anyhow::ensure!(
            samples.len() == self.engine.hop_size(),
            "expected {} samples per frame, got {}",
            self.engine.hop_size(),
            samples.len()
        );
        self.engine.process_hop(samples, &mut self.scratch_out)?;
        samples.copy_from_slice(&self.scratch_out);
        self.hops_processed += 1;

        if let Some(mut st) = self.stats.try_lock() {
            st.enabled = true;
            st.hop_ms = self.engine.last_ms;
            if self.engine.last_ms > st.max_hop_ms {
                st.max_hop_ms = self.engine.last_ms;
            }
            st.last_lsnr_db = self.engine.last_lsnr_db;
            st.last_stage = self.engine.last_stage;
            st.hops_processed = self.hops_processed;
            st.stage_zero = self.engine.stage_zero;
            st.stage_none = self.engine.stage_none;
            st.stage_erb = self.engine.stage_erb;
            st.stage_erbdf = self.engine.stage_erbdf;
            st.stage_silent = self.engine.stage_silent;
        }
        Ok(())
    }

    pub fn stats(&self) -> AudioFxStats {
        let mut st = self.stats.lock().clone();
        st.enabled = self.enabled.load(Ordering::Relaxed);
        st
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn erb_filterbank_covers_all_bins() {
        let erb = dfn3::erb_fb(48_000, 960, 32, 2);
        assert_eq!(erb.len(), 32);
        assert_eq!(erb.iter().sum::<usize>(), 481);
        assert!(erb.iter().all(|&n| n >= 2));
    }

    #[test]
    fn audio_backend_is_chosen_apart_from_video() {
        let list = audio_backends();
        assert_eq!(list.len(), 1);
        assert!(list[0].is_default && list[0].backend == Backend::Cpu);
        let error =
            PulseFxAudio::from_weights_dir_on(Path::new(""), "dfn3-48k", false, Backend::Wgpu)
                .err()
                .expect("audio has no wgpu engine");
        assert!(error.to_string().contains("cannot run audio"), "{error}");
    }

    #[test]
    fn native_audio_rejects_web_only_models() {
        let error = PulseFxAudio::from_weights_dir(Path::new(""), "gtcrn-16k", false)
            .err()
            .expect("native audio is dfn3-48k only");
        assert!(error.to_string().contains("DeepFilterNet3 only"), "{error}");
    }

    #[test]
    fn dfn3_processes_noisy_speech_wav() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let weights = repo.join("web/samples/playground/weights/audio");
        let wav_path = repo.join("web/samples/playground/audio-samples/noisy-speech-48k.wav");
        if !weights.join("dfn3_enc.nnef.tgz").exists() || !wav_path.exists() {
            eprintln!("skipping dfn3 wav test: assets missing");
            return;
        }

        let mut reader = hound::WavReader::open(&wav_path).expect("open wav");
        let spec = reader.spec();
        assert_eq!(spec.sample_rate, 48_000);
        let samples: Vec<f32> = match spec.sample_format {
            hound::SampleFormat::Int => reader
                .samples::<i16>()
                .map(|s| s.unwrap() as f32 / 32768.0)
                .collect(),
            hound::SampleFormat::Float => reader.samples::<f32>().map(|s| s.unwrap()).collect(),
        };
        let mono: Vec<f32> = if spec.channels > 1 {
            samples
                .chunks_exact(spec.channels as usize)
                .map(|c| c[0])
                .collect()
        } else {
            samples
        };

        let mut fx =
            PulseFxAudio::from_weights_dir(&weights, "dfn3-48k", false).expect("load DFN3");
        let mut hop_times = Vec::new();
        let mut out_energy = 0.0f64;
        let mut in_energy = 0.0f64;
        let mut buf = vec![0.0f32; 480];

        for chunk in mono.chunks_exact(480).take(200) {
            buf.copy_from_slice(chunk);
            in_energy += chunk.iter().map(|&s| (s as f64) * (s as f64)).sum::<f64>();
            let t0 = std::time::Instant::now();
            fx.process_frame_in_place(&mut buf).expect("process hop");
            hop_times.push(t0.elapsed().as_secs_f32() * 1000.0);
            assert!(
                buf.iter().all(|s| s.is_finite()),
                "non-finite sample produced"
            );
            out_energy += buf.iter().map(|&s| (s as f64) * (s as f64)).sum::<f64>();
        }

        hop_times.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let p95 = hop_times[(hop_times.len() as f32 * 0.95) as usize];
        let stats = fx.stats();
        println!(
            "DFN3 200 hops: in_e={in_energy:.2}, out_e={out_energy:.2}, p95={p95:.2}ms, max={:.2}ms, stages(erbdf={}, erb={}, zero={}, silent={})",
            stats.max_hop_ms,
            stats.stage_erbdf,
            stats.stage_erb,
            stats.stage_zero,
            stats.stage_silent
        );
        assert!(out_energy > 0.0, "output should not be completely silent");
        assert!(
            p95 < 10.0,
            "p95 hop time {p95:.2}ms exceeded 10ms real-time budget"
        );
    }
}
