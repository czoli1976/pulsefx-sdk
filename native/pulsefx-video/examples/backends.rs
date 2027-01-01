//! Lists the video backends and times each one on the same 720p frame.
//!
//! `cargo run --release -p pulsefx-video --example backends -- [model id] [frames]`

use std::path::Path;

use anyhow::{Context, Result};
use pulsefx_video::{
    BackendChoice, BackgroundMode, PulseFxVideo, VideoFxSettings, default_video_backend,
    video_backends,
};

const W: u32 = 1280;
const H: u32 = 720;

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let model = args.next().unwrap_or_else(|| "mediapipe-landscape".into());
    let frames: usize = args
        .next()
        .map_or(Ok(200), |n| n.parse())
        .context("frames")?;

    for info in video_backends() {
        println!("{info:?}");
    }
    println!("default: {}", default_video_backend()?);

    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let still = image::open(repo.join("web/sdk/public/fixtures/still.jpg"))?.to_rgb8();
    let still = image::imageops::resize(&still, W, H, image::imageops::FilterType::Triangle);
    let luma = |p: &image::Rgb<u8>| {
        ((66 * p[0] as u32 + 129 * p[1] as u32 + 25 * p[2] as u32 + 128) / 256 + 16) as u8
    };
    let y: Vec<u8> = still.pixels().map(luma).collect();
    let chroma = vec![128u8; (W * H / 4) as usize];
    let (mut oy, mut ou, mut ov) = (y.clone(), chroma.clone(), chroma.clone());

    for info in video_backends().iter().filter(|info| info.available) {
        let settings = VideoFxSettings {
            enabled: true,
            backend: BackendChoice::Explicit(info.backend),
            model_id: model.clone(),
            background: BackgroundMode::Blur { strength: 32.0 },
            ..Default::default()
        };
        let mut fx =
            PulseFxVideo::new(repo.join("web/samples/playground/weights"), settings, false);
        let (mut infer, mut total) = (Vec::new(), Vec::new());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
        let mut processed = 0usize;
        while processed < frames.saturating_add(10) {
            let half = W / 2;
            if !fx.process_i420(
                &y, W, &chroma, half, &chroma, half, W, H, &mut oy, &mut ou, &mut ov,
            )? {
                anyhow::ensure!(
                    std::time::Instant::now() < deadline,
                    "model loading timed out"
                );
                std::thread::sleep(std::time::Duration::from_millis(10));
                continue;
            }
            if processed >= 10 && frames > 0 {
                let stats = fx.stats();
                infer.push(stats.infer_ms);
                total.push(stats.total_ms);
            }
            processed += 1;
        }
        if infer.is_empty() {
            println!("{model} on {}: no measured frames", fx.stats().backend);
            continue;
        }
        infer.sort_by(f32::total_cmp);
        total.sort_by(f32::total_cmp);
        println!(
            "{model} on {}: inference {:.2} ms, whole frame {:.2} ms (medians), {:.2} ms (95th)",
            fx.stats().backend,
            infer[infer.len() / 2],
            total[total.len() / 2],
            total[total.len() * 95 / 100],
        );
    }
    Ok(())
}
