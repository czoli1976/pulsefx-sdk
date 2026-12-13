#!/usr/bin/env python3
"""Local build patch for the sonos/tract pixel-lab checkout. Not pushed upstream.

- Fixed-size segmenters load a gzip Tract NNEF archive (.nnef.tgz).
- RVM stays on ONNX: its camera size and downsample ratio are specialised per call.
- `--features full` also links the audio crate (face ABI + pulsed audio) with wasm-bindgen.
"""
import sys
from pathlib import Path

root = Path(sys.argv[1]).resolve()
repo = Path(__file__).resolve().parents[1]
audio = repo / "sdk/pulsefx-audio/tract-pulse-wasm"
glue = repo / "build/rust/pulsefx-full/src/glue.rs"
cargo = root / "examples/pixel-lab/web/Cargo.toml"
lib = root / "examples/pixel-lab/web/src/lib.rs"
ws = root / "Cargo.toml"

text = cargo.read_text()
if '"flate2"' not in text:
    text = text.replace(
        '  "onnx",\n  "profile",',
        '  "onnx",\n  "flate2",\n  "profile",',
        1,
    )
if "fx-tract-pulse-wasm" not in text:
    text = text.rstrip() + """

# PulseFX local build only. Optional so the segmenter wasm stays free of the audio ABI.
fx-tract-pulse-wasm = { path = "%s", optional = true, default-features = false }

[features]
full = ["dep:fx-tract-pulse-wasm"]
"""
    cargo.write_text(text.replace("%s", audio.as_posix()) + "\n")
else:
    cargo.write_text(text)

src = lib.read_text()
old = """        console_error_panic_hook::set_once();
        tract::wgpu::init().await.map_err(js_error)?;
        let options = OnnxOptions::new().ignore_value_info(true);
        let mut inference = tract::onnx()
            .map_err(js_error)?
            .load_buffer_with_options(&model, options)
            .map_err(js_error)?;
        inference
            .set_input_fact(0, format!("1,3,{height},{width},f32").as_str())
            .map_err(js_error)?;
        inference.set_output_fact(0, ()).map_err(js_error)?;
        let mut model = inference.into_model().map_err(js_error)?;
"""
new = """        console_error_panic_hook::set_once();
        tract::wgpu::init().await.map_err(js_error)?;
        let mut model = if model.len() >= 2 && model[0] == 0x1f && model[1] == 0x8b {
            // Prebuilt Tract NNEF (.nnef.tgz) from scripts/convert-models.sh. Shapes are already concrete.
            tract::nnef().map_err(js_error)?.load_buffer(&model).map_err(js_error)?
        } else {
            // RVM is not one concretised archive: width, height and downsample ratio are fixed per call.
            let options = OnnxOptions::new().ignore_value_info(true);
            let mut inference = tract::onnx()
                .map_err(js_error)?
                .load_buffer_with_options(&model, options)
                .map_err(js_error)?;
            inference
                .set_input_fact(0, format!("1,3,{height},{width},f32").as_str())
                .map_err(js_error)?;
            inference.set_output_fact(0, ()).map_err(js_error)?;
            inference.into_model().map_err(js_error)?
        };
"""
if old in src:
    src = src.replace(old, new, 1)
elif "Prebuilt Tract NNEF" not in src:
    sys.exit("pixel-lab create() loader was not found; patch not applied")
knob = '''
/// Set one Tract knob before the device is created or a model is prepared.
/// `value` is the string the knob parser accepts (`true`, `false`, or an integer).
#[wasm_bindgen]
pub fn set_tract_knob(name: &str, value: &str) -> Result<(), JsValue> {
    set_config_global(name, value).map_err(|error| JsValue::from_str(&format!("{error:#}")))
}
'''
if "fn set_tract_knob" not in src:
    marker = "pub fn use_cooperative_matrices()"
    at = src.find(marker)
    if at < 0:
        sys.exit("pixel-lab use_cooperative_matrices was not found; knob export not applied")
    # Insert after the function that follows the marker's closing brace.
    end = src.find("\n}\n", at)
    if end < 0:
        sys.exit("pixel-lab use_cooperative_matrices was not closed; knob export not applied")
    src = src[: end + 3] + knob + src[end + 3 :]

if "mod pulsefx_glue" not in src:
    src += f"""
#[cfg(feature = "full")]
#[path = "{glue.as_posix()}"]
mod pulsefx_glue;
"""
lib.write_text(src)

workspace = ws.read_text()
patch = """
# PulseFX local build only (scripts/patch-pixel-lab-nnef.py). Not pushed.
# The audio crate's git tract deps resolve to this checkout, so one tract-core is linked.
[patch."https://github.com/sonos/tract"]
tract-core = { path = "core" }
tract-nnef = { path = "nnef" }
tract-pulse = { path = "pulse" }
"""
if 'patch."https://github.com/sonos/tract"' not in workspace:
    ws.write_text(workspace.rstrip() + "\n" + patch)
print("patched", root)
