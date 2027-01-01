//! Logo overlay placement. Matches `web/sdk/pulsefx-compositor/overlay.mjs`.

use anyhow::{Result, bail};

pub const MAX_SIDE: u32 = 2048;
pub const MIN_PX: u32 = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverlayAnchor {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
    Top,
    Bottom,
    Left,
    Right,
    Center,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverlayBlend {
    Alpha,
    Multiply,
    SoftLight,
}

impl OverlayBlend {
    pub fn as_u32(self) -> u32 {
        match self {
            Self::Alpha => 0,
            Self::Multiply => 1,
            Self::SoftLight => 2,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum OverlaySize {
    WidthFraction {
        width: f32,
        relative_to: OverlayRelative,
    },
    WidthPx(f32),
    HeightPx(f32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverlayRelative {
    Width,
    Height,
    Shorter,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OverlayOptions {
    pub anchor: OverlayAnchor,
    pub offset: [f32; 2],
    pub size: OverlaySize,
    pub opacity: f32,
    pub blend: OverlayBlend,
    pub enabled: bool,
}

impl Default for OverlayOptions {
    fn default() -> Self {
        Self {
            anchor: OverlayAnchor::BottomLeft,
            offset: [16.0, 16.0],
            size: OverlaySize::HeightPx(48.0),
            opacity: 1.0,
            blend: OverlayBlend::Alpha,
            enabled: true,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OverlayRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

pub fn overlay_rect(
    frame_width: u32,
    frame_height: u32,
    logo_width: u32,
    logo_height: u32,
    options: OverlayOptions,
) -> Result<OverlayRect> {
    if frame_width == 0 || frame_height == 0 || logo_width == 0 || logo_height == 0 {
        bail!("overlay needs frame and logo sizes");
    }
    let aspect = logo_width as f32 / logo_height as f32;
    let (mut w, mut h) = match options.size {
        OverlaySize::WidthPx(width) => (width, width / aspect),
        OverlaySize::HeightPx(height) => (height * aspect, height),
        OverlaySize::WidthFraction { width, relative_to } => {
            let base = match relative_to {
                OverlayRelative::Height => frame_height as f32,
                OverlayRelative::Shorter => frame_width.min(frame_height) as f32,
                OverlayRelative::Width => frame_width as f32,
            };
            let w = width * base;
            (w, w / aspect)
        }
    };
    let fit = (frame_width as f32 / w)
        .min(frame_height as f32 / h)
        .min(1.0);
    w = (w * fit).round().max(MIN_PX as f32).min(frame_width as f32);
    h = (h * fit)
        .round()
        .max(MIN_PX as f32)
        .min(frame_height as f32);
    let px = |v: f32, total: u32| {
        if v > 0.0 && v < 1.0 {
            (v * total as f32).round()
        } else {
            v.round()
        }
    };
    let ox = px(options.offset[0], frame_width);
    let oy = px(options.offset[1], frame_height);
    let mut x = match options.anchor {
        OverlayAnchor::TopLeft | OverlayAnchor::BottomLeft | OverlayAnchor::Left => ox,
        OverlayAnchor::TopRight | OverlayAnchor::BottomRight | OverlayAnchor::Right => {
            frame_width as f32 - w - ox
        }
        OverlayAnchor::Top | OverlayAnchor::Bottom | OverlayAnchor::Center => {
            ((frame_width as f32 - w) / 2.0).round()
        }
    };
    let mut y = match options.anchor {
        OverlayAnchor::TopLeft | OverlayAnchor::TopRight | OverlayAnchor::Top => oy,
        OverlayAnchor::BottomLeft | OverlayAnchor::BottomRight | OverlayAnchor::Bottom => {
            frame_height as f32 - h - oy
        }
        OverlayAnchor::Left | OverlayAnchor::Right | OverlayAnchor::Center => {
            ((frame_height as f32 - h) / 2.0).round()
        }
    };
    x = x.max(0.0).min(frame_width as f32 - w);
    y = y.max(0.0).min(frame_height as f32 - h);
    Ok(OverlayRect {
        x: x as u32,
        y: y as u32,
        width: w as u32,
        height: h as u32,
    })
}

pub fn decode_logo(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32)> {
    let image = image::load_from_memory(bytes)?.to_rgba8();
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        bail!("the logo has no pixels");
    }
    if width.max(height) > MAX_SIDE {
        bail!("the logo is {width}×{height}; its longer side is capped at {MAX_SIDE} px");
    }
    Ok((image.into_raw(), width, height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_logo_sits_bottom_left() {
        let rect = overlay_rect(1280, 720, 96, 48, OverlayOptions::default()).unwrap();
        assert_eq!(rect.height, 48);
        assert_eq!(rect.width, 96);
        assert_eq!(rect.x, 16);
        assert_eq!(rect.y, 720 - 48 - 16);
    }
}
