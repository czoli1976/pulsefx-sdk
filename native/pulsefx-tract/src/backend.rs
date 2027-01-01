//! Lists, probes and activates the inference backends.
//!
//! `tract-gpu` keeps one device context per process, and both `tract-metal` and `tract-wgpu`
//! allocate through it. [`enter`] puts the right one in place around each use, so a process can
//! change backend, or run Metal inference next to the wgpu compositor.

use anyhow::{Context, Result, bail};
use parking_lot::{Condvar, Mutex};
use pulsefx_core::{Backend, BackendChoice, BackendInfo, Effect};
#[cfg(any(target_os = "ios", target_os = "macos"))]
use tract_gpu::device::{DEVICE_CONTEXT, get_context};
use tract_gpu::device::{DeviceContext, replace_context};
use tract_wgpu::WgpuContext;

/// Backends `effect` can use on this platform, best first, each with whether it runs on this
/// machine and whether it is the default. This probes the devices: call it to fill a menu, not
/// once per frame.
pub fn list_backends(effect: Effect) -> Vec<BackendInfo> {
    let mut list: Vec<BackendInfo> =
        Backend::supported(effect).iter().map(|&backend| probe(backend)).collect();
    if let Some(first) = list.iter_mut().find(|info| info.available) {
        first.is_default = true;
    }
    list
}

/// The backend `Auto` picks for `effect` on this machine.
pub fn default_backend(effect: Effect) -> Result<Backend> {
    Ok(candidates(effect, BackendChoice::Auto)?[0])
}

/// Backends to try for `choice`, in order. An explicit choice gives that backend alone, or an
/// error naming why it cannot be used.
pub fn candidates(effect: Effect, choice: BackendChoice) -> Result<Vec<Backend>> {
    let supported = Backend::supported(effect);
    match choice {
        BackendChoice::Explicit(backend) => {
            if !supported.contains(&backend) {
                let names: Vec<&str> = supported.iter().map(|b| b.as_str()).collect();
                bail!(
                    "backend {backend} cannot run {effect} on this platform (supported: {})",
                    names.join(", ")
                );
            }
            let info = probe(backend);
            if let Some(reason) = info.unavailable_reason {
                bail!("backend {backend} is unavailable: {reason}");
            }
            Ok(vec![backend])
        }
        BackendChoice::Auto => {
            let (usable, missing): (Vec<_>, Vec<_>) =
                supported.iter().map(|&b| probe(b)).partition(|info| info.available);
            if usable.is_empty() {
                let reasons: Vec<String> = missing
                    .iter()
                    .map(|i| {
                        format!("{}: {}", i.backend, i.unavailable_reason.as_deref().unwrap_or("?"))
                    })
                    .collect();
                bail!("no {effect} backend is available ({})", reasons.join("; "));
            }
            Ok(usable.into_iter().map(|info| info.backend).collect())
        }
    }
}

fn probe(backend: Backend) -> BackendInfo {
    let found = match backend {
        Backend::Cpu => Ok((None, None)),
        Backend::Metal => probe_metal(),
        Backend::Wgpu => probe_wgpu(),
        other => Err(format!("{other} is not built in")),
    };
    let mut info = BackendInfo {
        backend,
        available: found.is_ok(),
        is_default: false,
        device: None,
        graphics_api: None,
        unavailable_reason: None,
    };
    match found {
        Ok((device, api)) => {
            info.device = device;
            info.graphics_api = api;
        }
        Err(reason) => info.unavailable_reason = Some(reason),
    }
    info
}

type Probed = std::result::Result<(Option<String>, Option<String>), String>;

#[cfg(any(target_os = "ios", target_os = "macos"))]
fn probe_metal() -> Probed {
    match metal::Device::system_default() {
        Some(device) => Ok((Some(device.name().to_string()), Some("Metal".into()))),
        None => Err("no Metal device".into()),
    }
}

#[cfg(not(any(target_os = "ios", target_os = "macos")))]
fn probe_metal() -> Probed {
    Err("Metal needs iOS or macOS".into())
}

/// Asks for the adapter with the options `tract-wgpu` uses, so the answer names the device it
/// would run on.
fn probe_wgpu() -> Probed {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
    let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
        power_preference: wgpu::PowerPreference::HighPerformance,
        compatible_surface: None,
        force_fallback_adapter: false,
        ..Default::default()
    }))
    .map_err(|e| format!("no wgpu adapter: {e}"))?;
    let info = adapter.get_info();
    if info.backend == wgpu::Backend::Gl {
        return Err("only OpenGL was found; Vulkan, Metal or Direct3D 12 is needed".into());
    }
    Ok((Some(info.name), Some(format!("{:?}", info.backend))))
}

struct Active {
    backend: Option<Backend>,
    users: usize,
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    metal: Option<Box<dyn DeviceContext>>,
}

static ACTIVE: Mutex<Active> = Mutex::new(Active {
    backend: None,
    users: 0,
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    metal: None,
});
static RELEASED: Condvar = Condvar::new();

/// Keeps a backend's device context in place until dropped. Do not enter another GPU backend
/// on the same thread while holding one: it would wait for itself.
#[must_use]
pub(crate) struct Entered(bool);

impl Drop for Entered {
    fn drop(&mut self) {
        if self.0 {
            ACTIVE.lock().users -= 1;
            RELEASED.notify_all();
        }
    }
}

/// Make `backend` the one `tract-gpu` allocates on. Several threads can hold the same backend;
/// a different one waits for them.
pub(crate) fn enter(backend: Backend) -> Result<Entered> {
    if backend == Backend::Cpu {
        return Ok(Entered(false));
    }
    let mut active = ACTIVE.lock();
    while active.users > 0 && active.backend != Some(backend) {
        RELEASED.wait(&mut active);
    }
    if active.backend != Some(backend) {
        // Unset while switching, so that a failure here is not taken for a valid context.
        active.backend = None;
        let context: Box<dyn DeviceContext> = match backend {
            Backend::Wgpu => {
                Box::new(tract_wgpu::try_wgpu_context().context("initializing tract-wgpu")?)
            }
            #[cfg(any(target_os = "ios", target_os = "macos"))]
            Backend::Metal => metal_context(&mut active)?,
            other => bail!("{other} has no GPU context"),
        };
        replace_context(context)?;
        active.backend = Some(backend);
    }
    active.users += 1;
    Ok(Entered(true))
}

/// `tract-metal` installs its context on first use and panics if the slot is taken, so empty the
/// slot for it once, then keep a copy.
#[cfg(any(target_os = "ios", target_os = "macos"))]
fn metal_context(active: &mut Active) -> Result<Box<dyn DeviceContext>> {
    if active.metal.is_none() {
        probe_metal().map_err(anyhow::Error::msg)?;
        *DEVICE_CONTEXT.lock().unwrap() = None;
        tract_metal::with_metal_stream(|_| Ok(())).context("initializing tract-metal")?;
        active.metal = Some(get_context()?);
    }
    Ok(active.metal.clone().unwrap())
}

/// The wgpu device shared by `tract-wgpu` and the compositor. Use this rather than
/// `tract_wgpu::try_wgpu_context`, which could take the context slot while Metal starts.
pub fn shared_wgpu_context() -> Result<WgpuContext> {
    let _wgpu = enter(Backend::Wgpu)?;
    tract_wgpu::try_wgpu_context()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_has_one_default_and_explains_the_rest() {
        for effect in [Effect::Video, Effect::Audio] {
            let list = list_backends(effect);
            assert_eq!(
                list.iter().map(|i| i.backend).collect::<Vec<_>>(),
                Backend::supported(effect)
            );
            let any = list.iter().any(|i| i.available);
            assert_eq!(list.iter().filter(|i| i.is_default).count(), usize::from(any));
            for info in &list {
                assert_eq!(info.available, info.unavailable_reason.is_none());
            }
            let first = list.iter().find(|i| i.is_default).map(|i| i.backend);
            assert_eq!(default_backend(effect).ok(), first);
        }
    }

    #[test]
    fn explicit_never_falls_back() {
        let error = candidates(Effect::Audio, Backend::Wgpu.into()).unwrap_err().to_string();
        assert!(error.contains("cannot run audio"), "{error}");
        let error = candidates(Effect::Video, Backend::Cpu.into()).unwrap_err().to_string();
        assert!(error.contains("cannot run video"), "{error}");
        assert_eq!(candidates(Effect::Audio, Backend::Cpu.into()).unwrap(), [Backend::Cpu]);
    }
}
