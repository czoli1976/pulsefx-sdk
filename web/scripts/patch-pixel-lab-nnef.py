#!/usr/bin/env python3
"""Local build patch for the sonos/tract pixel-lab checkout. Not pushed upstream.

- Fixed-size segmenters load a gzip Tract NNEF archive (.nnef.tgz), including the
  reload inside Segmenter::rebind (build_still).
- RVM loads a gzip Tract NNEF archive when the bytes start with the gzip magic.
  One archive keeps H, W and the downsample ratio; build_rvm folds the ratio
  and binds the symbols for the camera size. ONNX bytes still build.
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
old = """fn build_still(
    model: &[u8],
    width: u32,
    height: u32,
    f16_body: bool,
) -> Result<(tract::Runnable, String), JsValue> {
    let options = OnnxOptions::new().ignore_value_info(true);
    let mut inference = tract::onnx()
        .map_err(js_error)?
        .load_buffer_with_options(model, options)
        .map_err(js_error)?;
    inference.set_input_fact(0, format!("1,3,{height},{width},f32").as_str()).map_err(js_error)?;
    inference.set_output_fact(0, ()).map_err(js_error)?;
    let mut model = inference.into_model().map_err(js_error)?;
"""
new = """fn build_still(
    model: &[u8],
    width: u32,
    height: u32,
    f16_body: bool,
) -> Result<(tract::Runnable, String), JsValue> {
    let mut model = if model.len() >= 2 && model[0] == 0x1f && model[1] == 0x8b {
        // Prebuilt Tract NNEF (.nnef.tgz) from scripts/convert-models.sh. Shapes are already concrete.
        tract::nnef().map_err(js_error)?.load_buffer(model).map_err(js_error)?
    } else {
        // Still ONNX graphs. RVM does not come through here; its size and ratio stay in build_rvm.
        let options = OnnxOptions::new().ignore_value_info(true);
        let mut inference = tract::onnx()
            .map_err(js_error)?
            .load_buffer_with_options(model, options)
            .map_err(js_error)?;
        inference.set_input_fact(0, format!("1,3,{height},{width},f32").as_str()).map_err(js_error)?;
        inference.set_output_fact(0, ()).map_err(js_error)?;
        inference.into_model().map_err(js_error)?
    };
"""
rvm_old = """fn build_rvm(model: &[u8], width: u32, height: u32, ratio: f32) -> Result<RvmReady, JsValue> {
    let shapes = rvm_states(width, height, ratio)?;
"""
rvm_new = r'''fn build_rvm_nnef(model: &[u8], width: u32, height: u32, ratio: f32) -> Result<RvmReady, JsValue> {
    if !(ratio > 0.0 && ratio <= 1.0) {
        return Err(JsValue::from_str("RVM scale must be in (0, 1]"));
    }
    let mut loaded = tract::nnef().map_err(js_error)?.load_buffer(model).map_err(js_error)?;
    loaded.plug_const_f32("downsample_ratio", &[ratio]).map_err(js_error)?;
    let down_h = (height as f32 * ratio) as i64;
    let down_w = (width as f32 * ratio) as i64;
    if down_h <= 0 || down_w <= 0 {
        return Err(JsValue::from_str("RVM scale collapses the camera frame"));
    }
    let spec = format!(
        "{{\"name\":\"set_symbols\",\"values\":{{\"H\":{height},\"W\":{width},\"resize\":{down_h},\"resize_0\":{down_w}}}}}"
    );
    loaded.transform(spec).map_err(js_error)?;
    let expected_in = ["src", "r1i", "r2i", "r3i", "r4i"];
    let input_count = loaded.input_count().map_err(js_error)?;
    if input_count != expected_in.len() {
        return Err(JsValue::from_str(&format!(
            "RVM should have {} inputs after fixing its scale, found {input_count}",
            expected_in.len()
        )));
    }
    for (i, name) in expected_in.iter().enumerate() {
        let actual = loaded.input_name(i).map_err(js_error)?;
        if actual != *name {
            return Err(JsValue::from_str(&format!("RVM input {i} is {actual}, expected {name}")));
        }
    }
    let mut recurrent_dt = None;
    for i in 1..expected_in.len() {
        let dt = fact_dtype(&loaded.input_fact(i).map_err(js_error)?.to_string())?;
        if recurrent_dt.is_some_and(|prev| prev != dt) {
            return Err(JsValue::from_str("RVM recurrent inputs disagree on float type"));
        }
        recurrent_dt = Some(dt);
    }
    let recurrent_dt = recurrent_dt.unwrap();
    let down_hu = down_h as usize;
    let down_wu = down_w as usize;
    let shapes = [(16usize, 2usize), (20, 4), (40, 8), (64, 16)].map(|(channels, stride)| {
        [1, channels, down_hu.div_ceil(stride), down_wu.div_ceil(stride)]
    });
    if loaded.output_count().map_err(js_error)? != 6 {
        return Err(JsValue::from_str("RVM should have 6 outputs"));
    }
    let mut expected = vec![
        format!("1,3,{height},{width},{recurrent_dt}"),
        format!("1,1,{height},{width},f32"),
    ];
    for shape in &shapes {
        expected.push(format!(
            "{},{},{},{},{recurrent_dt}",
            shape[0], shape[1], shape[2], shape[3]
        ));
    }
    for (i, shape) in expected.iter().enumerate() {
        let actual = loaded.output_fact(i).map_err(js_error)?.to_string();
        if actual != *shape {
            return Err(JsValue::from_str(&format!(
                "RVM output {i} is {actual}, expected {shape}"
            )));
        }
    }
    let runnable = tract::runtime_for_name("wgpu")
        .map_err(js_error)?
        .prepare(loaded)
        .map_err(js_error)?;
    let graph = runnable.cost_json().map_err(js_error)?;
    Ok(RvmReady {
        ratio,
        runnable,
        shapes,
        recurrent_f16: recurrent_dt == "f16",
        graph,
    })
}

fn build_rvm(model: &[u8], width: u32, height: u32, ratio: f32) -> Result<RvmReady, JsValue> {
    if model.len() >= 2 && model[0] == 0x1f && model[1] == 0x8b {
        return build_rvm_nnef(model, width, height, ratio);
    }
    let shapes = rvm_states(width, height, ratio)?;
'''
if rvm_old in src:
    src = src.replace(rvm_old, rvm_new, 1)
elif "fn build_rvm_nnef" not in src:
    sys.exit("pixel-lab build_rvm was not found; RVM NNEF patch not applied")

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

compile = '''
    /// Compiles this model's shaders concurrently and resolves when they are ready.
    /// The run is not used: recurrent memory is restored afterwards.
    pub async fn compile_pipelines(&self, canvas: web_sys::OffscreenCanvas) -> Result<(), JsValue> {
        let recurrent = self.recurrent.borrow().clone();
        let compiled = tract::wgpu::compile_pipelines(|| {
            self.run(canvas).map_err(|error| {
                anyhow::anyhow!("{}", error.as_string().unwrap_or_else(|| "shader compile failed".into()))
            })
        })
        .await
        .map_err(js_error);
        *self.recurrent.borrow_mut() = recurrent;
        compiled
    }
'''
if "fn compile_pipelines" not in src:
    marker = "    pub fn warm_up(&self, canvas: web_sys::OffscreenCanvas) -> Result<(), JsValue> {"
    at = src.find(marker)
    if at < 0:
        sys.exit("pixel-lab warm_up was not found; compile_pipelines export not applied")
    end = src.find("\n    }\n", at)
    if end < 0:
        sys.exit("pixel-lab warm_up was not closed; compile_pipelines export not applied")
    src = src[: end + 7] + compile + src[end + 7 :]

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
