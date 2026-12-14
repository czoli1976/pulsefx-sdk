#!/usr/bin/env bash
# Turn fetched ONNX weights into Tract NNEF (.nnef.tgz): concretise shapes,
# declutter, optimise, and for DeepFilterNet3 pulsify S at length 1 first.
# Reads the ONNX files fetch-assets.sh downloaded. Writes the .nnef.tgz next
# to them and prints MAX_ABS against the ONNX plan. Does not push anywhere.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="${HOME}/.cargo/bin:/usr/local/cargo/bin:${PATH:-}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
CRATE="$ROOT/build/rust/nnef-export"
# Dependencies of tract f370faa need rustc >= 1.95. 1.100.1 is the toolchain that built the release wasm.
if rustup run 1.100.1 rustc --version >/dev/null 2>&1; then
  ( cd "$CRATE" && rustup run 1.100.1 cargo build --release )
else
  ( cd "$CRATE" && cargo build --release )
fi
BIN="$CRATE/target/release/nnef-export"
W="$ROOT/samples/playground/weights"
run() {
  local src="$1" spec="${2:-}"
  if [[ ! -f "$src" ]]; then echo "skip missing $src"; return 0; fi
  local dest="${src%.onnx}.nnef.tgz"
  echo "convert $src"
  if [[ -n "$spec" ]]; then "$BIN" "$src" "$dest" "$spec" || echo "FAIL $src"
  else "$BIN" "$src" "$dest" || echo "FAIL $src"
  fi
}
# Audio. Shapes are the models.json facts. DFN3 specs are the pulsed S=1 plans.
run "$W/audio/fastenhancer_t_spec_48k.onnx" "1,513,1,2;1,24,20;1,24,20"
run "$W/audio/fastenhancer_b_spec_48k.onnx" "1,513,1,2;1,36,36;1,36,36;1,36,36"
run "$W/audio/gtcrn_simple.onnx" "1,257,1,2;2,1,16,16,33;2,3,1,1,16;2,1,33,16"
run "$W/audio/ulunas_stream_simple.onnx" "1,257,1,2;1,5358;1,402;1,1056"
run "$W/audio/dfn3_enc.onnx" "1,1,S,32;1,2,S,96"
run "$W/audio/dfn3_erb_dec.onnx" "1,S,512;1,64,S,8;1,64,S,8;1,64,S,16;1,64,S,32"
run "$W/audio/dfn3_df_dec.onnx" "1,S,512;1,64,S,96"
run "$W/audio/silero_vad_16k_op15_sr16k.onnx" "1,576;2,1,128"
run "$W/audio/dtln_model_1.onnx" "1,1,257;1,2,128,2"
run "$W/audio/dtln_model_2.onnx" "1,1,512;1,2,128,2"
run "$W/audio/baseline.onnx" "1,1,161,2;38256"
run "$W/audio/dpdfnet2.onnx" "1,1,161,2;45424"
run "$W/audio/dpdfnet4.onnx" "1,1,161,2;52592"
run "$W/audio/dpdfnet8.onnx" "1,1,161,2;66928"
run "$W/audio/dpdfnet2_48khz_hr.onnx" "1,1,481,2;56436"
run "$W/audio/dpdfnet8_48khz_hr.onnx" "1,1,481,2;90228"
run "$W/audio/dpdfnet2_8khz.onnx" "1,1,81,2;37860"
run "$W/audio/dpdfnet8_8khz.onnx" "1,1,81,2;57060"
# Face. Fixed NHWC sizes used by face-session.mjs.
# The face wasm loads NNEF only, including the 256 px landmarker.
run "$W/face/blaze_face_short_range.onnx" "1,128,128,3"
run "$W/face/face_landmark_192.onnx" "1,192,192,3"
run "$W/face/face_landmarks.onnx" "1,256,256,3"
# Video models with a fixed NCHW input. The segmenter wasm loads a gzip NNEF
# archive when the bytes start with the gzip magic, and ONNX otherwise.
run "$W/pp_humanseg_v2.onnx" "1,3,144,256"
run "$W/modnet_webcam.onnx" "1,3,288,512"
run "$W/mediapipe_selfie_256.onnx" "1,3,256,256"
run "$W/mediapipe_selfie_landscape.onnx" "1,3,144,256"
run "$W/selfie_multiclass.onnx" "1,3,256,256"
run "$W/lp_xs.onnx" "1,3,240,384"
run "$W/lp_small.onnx" "1,3,224,384"
run "$W/lp_medium.onnx" "1,3,320,512"
run "$W/lp_large.onnx" "1,3,400,640"
run "$W/lp_xl.onnx" "1,3,768,1280"
# RVM: one archive, H/W and downsample_ratio symbolic. The loader folds the ratio.
run_rvm() {
  local src="$1" dest="$2"
  if [[ ! -f "$src" ]]; then echo "skip missing $src"; return 0; fi
  echo "convert $src"
  "$BIN" "$src" "$dest" "rvm:var" "320x180,640x360,1280x720,1920x1080" || echo "FAIL $src"
}
run_rvm "$W/rvm_mobilenetv3_fp16.onnx" "$W/rvm_mobilenetv3_fp16.nnef.tgz"
run_rvm "$W/rvm_mobilenetv3_fp32.onnx" "$W/rvm_mobilenetv3_fp32.nnef.tgz"
echo "done"
