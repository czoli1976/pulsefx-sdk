// Native reference for the wasm wrapper: earshot 2.0.0 Detector over raw f32 16 kHz frames. usage: earshot-native-ref in.f32 out.f32
use earshot::Detector; use std::{env, fs};
fn main() {
    let a: Vec<String> = env::args().collect(); let b = fs::read(&a[1]).unwrap();
    let x: Vec<f32> = b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let mut d = Detector::default(); let mut out = Vec::new();
    for f in x.chunks_exact(256) { out.extend_from_slice(&d.predict(f).as_f32().to_le_bytes()); }
    fs::write(&a[2], out).unwrap();
}
