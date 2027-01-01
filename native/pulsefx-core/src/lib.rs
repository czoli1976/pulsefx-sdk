//! Shared model manifest types, SHA-256 verification, and telemetry structs
//! for PulseFX Native SDK.

mod backend;

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub use backend::{Backend, BackendChoice, BackendInfo, Effect};

/// Canonical video model manifest embedded from `shared/manifests/video-models.json`.
pub const VIDEO_MANIFEST_JSON: &str = include_str!("../../../shared/manifests/video-models.json");

/// Canonical audio model manifest embedded from `shared/manifests/audio-models.json`.
pub const AUDIO_MANIFEST_JSON: &str = include_str!("../../../shared/manifests/audio-models.json");

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct VideoManifest {
    pub schema: u32,
    pub models: Vec<VideoModelDef>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoModelDef {
    pub id: String,
    pub name: String,
    pub file: String,
    pub bytes: u64,
    pub sha256: String,
    pub input_mode: String,
    pub input: VideoModelInput,
    pub mean: [f32; 3],
    pub std: [f32; 3],
    pub precision: String,
    #[serde(default)]
    pub default: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum VideoModelInput {
    Fixed { width: u32, height: u32 },
    Camera(String),
}

impl VideoModelDef {
    pub fn is_rvm(&self) -> bool {
        self.input_mode == "camera"
    }

    pub fn fixed_dims(&self) -> Option<(u32, u32)> {
        match self.input {
            VideoModelInput::Fixed { width, height } => Some((width, height)),
            VideoModelInput::Camera(_) => None,
        }
    }

    /// Resolve the model archive path inside `weights_dir`.
    pub fn weight_path(&self, weights_dir: &Path) -> PathBuf {
        weights_dir.join(&self.file)
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AudioManifest {
    pub schema: u32,
    pub models: Vec<AudioModelDef>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioModelDef {
    pub id: String,
    #[serde(rename = "type")]
    pub model_type: String,
    pub label: String,
    pub rate: u32,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub sha256: Vec<String>,
    #[serde(default)]
    pub dfn3: Option<Dfn3Config>,
    #[serde(default)]
    pub params: Option<Dfn3Params>,
    #[serde(default)]
    pub default: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dfn3Config {
    pub sr: u32,
    pub fft_size: usize,
    pub hop_size: usize,
    pub nb_erb: usize,
    pub nb_df: usize,
    pub df_order: usize,
    pub conv_lookahead: usize,
    pub df_lookahead: usize,
    pub conv_ch: usize,
    pub min_nb_erb_freqs: usize,
    pub norm_tau: f32,
}

impl Default for Dfn3Config {
    fn default() -> Self {
        Self {
            sr: 48_000,
            fft_size: 960,
            hop_size: 480,
            nb_erb: 32,
            nb_df: 96,
            df_order: 5,
            conv_lookahead: 2,
            df_lookahead: 2,
            conv_ch: 64,
            min_nb_erb_freqs: 2,
            norm_tau: 1.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dfn3Params {
    pub atten_lim_db: f32,
    pub post_filter_beta: f32,
    pub min_db_thresh: f32,
    pub max_db_erb_thresh: f32,
    pub max_db_df_thresh: f32,
    #[serde(default)]
    pub silence_skip_frames: u32,
}

impl Default for Dfn3Params {
    fn default() -> Self {
        Self {
            atten_lim_db: 100.0,
            post_filter_beta: 0.0,
            min_db_thresh: -15.0,
            max_db_erb_thresh: 35.0,
            max_db_df_thresh: 35.0,
            silence_skip_frames: 0,
        }
    }
}

pub fn load_video_manifest() -> Result<VideoManifest> {
    serde_json::from_str(VIDEO_MANIFEST_JSON).context("parsing embedded video-models.json")
}

pub fn load_audio_manifest() -> Result<AudioManifest> {
    serde_json::from_str(AUDIO_MANIFEST_JSON).context("parsing embedded audio-models.json")
}

pub fn find_video_model(id: &str) -> Result<VideoModelDef> {
    let manifest = load_video_manifest()?;
    manifest
        .models
        .into_iter()
        .find(|m| m.id == id)
        .with_context(|| format!("unknown video model id: {id}"))
}

pub fn find_audio_model(id: &str) -> Result<AudioModelDef> {
    let manifest = load_audio_manifest()?;
    manifest
        .models
        .into_iter()
        .find(|m| m.id == id)
        .with_context(|| format!("unknown audio model id: {id}"))
}

/// Compute lowercase hex SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Read a weight archive from disk and optionally verify its SHA-256 digest.
pub fn load_verified_bytes(path: &Path, expected_sha256: Option<&str>) -> Result<Vec<u8>> {
    let bytes =
        fs::read(path).with_context(|| format!("reading weight file {}", path.display()))?;
    if let Some(expected) = expected_sha256 {
        let actual = sha256_hex(&bytes);
        if !actual.eq_ignore_ascii_case(expected) {
            bail!(
                "SHA-256 mismatch for {}: expected {expected}, got {actual}",
                path.display()
            );
        }
    }
    Ok(bytes)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VideoFxStats {
    pub enabled: bool,
    #[serde(default)]
    pub loading: bool,
    #[serde(default)]
    pub loading_model_id: String,
    pub model_id: String,
    /// Label of what ran the last frame, for display.
    pub backend: String,
    /// Inference backend in use, or `None` before the first frame and with Apple Vision.
    pub inference_backend: Option<Backend>,
    /// Why `Auto` is not on the platform's first choice.
    pub backend_fallback: Option<String>,
    pub width: u32,
    pub height: u32,
    pub infer_ms: f32,
    pub composite_ms: f32,
    pub readback_ms: f32,
    pub total_ms: f32,
    pub frames_processed: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum Dfn3Stage {
    #[default]
    None,
    Silent,
    Zero,
    Erb,
    ErbDf,
}

impl Dfn3Stage {
    pub fn as_str(self) -> &'static str {
        match self {
            Dfn3Stage::None => "none",
            Dfn3Stage::Silent => "silent",
            Dfn3Stage::Zero => "zero",
            Dfn3Stage::Erb => "erb",
            Dfn3Stage::ErbDf => "erbdf",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AudioFxStats {
    pub enabled: bool,
    pub model_id: String,
    pub inference_backend: Option<Backend>,
    pub hop_ms: f32,
    pub max_hop_ms: f32,
    pub last_lsnr_db: Option<f32>,
    pub last_stage: Dfn3Stage,
    pub hops_processed: u64,
    pub stage_zero: u64,
    pub stage_none: u64,
    pub stage_erb: u64,
    pub stage_erbdf: u64,
    pub stage_silent: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_manifests_parse() {
        let vm = load_video_manifest().expect("video manifest");
        assert!(vm.models.iter().any(|m| m.id == "mediapipe-landscape"));
        assert!(vm.models.iter().any(|m| m.id == "rvm"));
        assert!(vm.models.iter().any(|m| m.default && m.id == "rvm"));

        let am = load_audio_manifest().expect("audio manifest");
        let dfn3 = am
            .models
            .iter()
            .find(|m| m.id == "dfn3-48k")
            .expect("dfn3-48k");
        assert_eq!(dfn3.rate, 48_000);
        assert_eq!(dfn3.files.len(), 3);
        assert!(am.models.iter().any(|m| m.id == "gtcrn-16k"));
    }

    #[test]
    fn sha256_matches_known_value() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }
}
