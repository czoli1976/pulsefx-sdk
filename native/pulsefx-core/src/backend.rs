//! Inference backend names, the caller's choice, and what a machine offers.
//!
//! Video and audio are separate: each effect has its own list, its own default and its own
//! override. The probing lives in `pulsefx-tract`, which links the runtimes.

use std::fmt;
use std::str::FromStr;

use anyhow::bail;
use serde::{Deserialize, Serialize};

/// Which effect a backend runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effect {
    Video,
    Audio,
}

impl fmt::Display for Effect {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Video => "video",
            Self::Audio => "audio",
        })
    }
}

/// An inference backend. All of them are Tract runtimes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum Backend {
    /// Tract's own Metal kernels, without wgpu. iOS and macOS only.
    Metal,
    /// Tract on wgpu: Vulkan, Direct3D 12 or Metal underneath.
    Wgpu,
    /// Tract on the CPU.
    Cpu,
}

const IS_APPLE: bool = cfg!(any(target_os = "ios", target_os = "macos"));

impl Backend {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Metal => "metal",
            Self::Wgpu => "wgpu",
            Self::Cpu => "cpu",
        }
    }

    /// Backends this build can run `effect` on, in the order `Auto` tries them.
    pub const fn supported(effect: Effect) -> &'static [Backend] {
        match effect {
            Effect::Video if IS_APPLE => &[Self::Metal, Self::Wgpu],
            Effect::Video => &[Self::Wgpu],
            Effect::Audio => &[Self::Cpu],
        }
    }
}

impl fmt::Display for Backend {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Backend {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.to_ascii_lowercase().as_str() {
            "metal" => Ok(Self::Metal),
            "wgpu" => Ok(Self::Wgpu),
            "cpu" => Ok(Self::Cpu),
            _ => bail!("unknown backend {s:?}: expected metal, wgpu or cpu"),
        }
    }
}

/// What the caller asks for.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub enum BackendChoice {
    /// The default for this platform, or the next one in the list if it cannot run.
    #[default]
    Auto,
    /// This backend or an error. Never replaced by another one.
    Explicit(Backend),
}

impl From<Backend> for BackendChoice {
    fn from(backend: Backend) -> Self {
        Self::Explicit(backend)
    }
}

impl From<BackendChoice> for String {
    fn from(choice: BackendChoice) -> Self {
        match choice {
            BackendChoice::Auto => "auto".to_string(),
            BackendChoice::Explicit(backend) => backend.as_str().to_string(),
        }
    }
}

impl TryFrom<String> for BackendChoice {
    type Error = anyhow::Error;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        value.parse()
    }
}

impl FromStr for BackendChoice {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        if s.eq_ignore_ascii_case("auto") { Ok(Self::Auto) } else { Ok(Self::Explicit(s.parse()?)) }
    }
}

/// One backend of the list a developer can choose from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackendInfo {
    pub backend: Backend,
    /// Whether it can run on this machine now.
    pub available: bool,
    /// Whether `Auto` picks it on this machine. At most one entry of a list is the default.
    pub is_default: bool,
    /// Device name, when the backend is available and has one.
    pub device: Option<String>,
    /// Graphics API underneath (`"Metal"`, `"Vulkan"`, `"Dx12"`).
    pub graphics_api: Option<String>,
    /// Why it is not available.
    pub unavailable_reason: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_round_trip() {
        for backend in [Backend::Metal, Backend::Wgpu, Backend::Cpu] {
            assert_eq!(backend.as_str().parse::<Backend>().unwrap(), backend);
            let choice: BackendChoice = backend.as_str().parse().unwrap();
            assert_eq!(choice, BackendChoice::Explicit(backend));
        }
        assert_eq!("auto".parse::<BackendChoice>().unwrap(), BackendChoice::Auto);
        assert!("webgl".parse::<BackendChoice>().is_err());
    }

    #[test]
    fn backend_choice_serde_uses_string_names() {
        for (choice, name) in [
            (BackendChoice::Auto, "auto"),
            (BackendChoice::Explicit(Backend::Metal), "metal"),
            (BackendChoice::Explicit(Backend::Wgpu), "wgpu"),
            (BackendChoice::Explicit(Backend::Cpu), "cpu"),
        ] {
            let json = serde_json::to_string(&choice).unwrap();
            assert_eq!(json, serde_json::to_string(name).unwrap());
            assert_eq!(serde_json::from_str::<BackendChoice>(&json).unwrap(), choice);
        }
        assert!(serde_json::from_str::<BackendChoice>("\"webgl\"").is_err());
    }

    #[test]
    fn platform_order() {
        let video = Backend::supported(Effect::Video);
        if IS_APPLE {
            assert_eq!(video, [Backend::Metal, Backend::Wgpu]);
        } else {
            assert_eq!(video, [Backend::Wgpu]);
        }
        assert_eq!(Backend::supported(Effect::Audio), [Backend::Cpu]);
    }
}
