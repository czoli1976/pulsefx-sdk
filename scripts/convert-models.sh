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
( cd "$CRATE" && cargo build --release )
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
# Face. Fixed NHWC sizes used by face-session.mjs.
# The face wasm loads NNEF only, including the 256 px landmarker.
run "$W/face/blaze_face_short_range.onnx" "1,128,128,3"
run "$W/face/face_landmark_192.onnx" "1,192,192,3"
run "$W/face/face_landmarks.onnx" "1,256,256,3"
# Video models with a fixed input. RVM follows the camera and a downsample
# ratio, so it is not a single concretised graph; convert-models leaves it ONNX.
if [[ -f "$W/pp_humanseg_v2.onnx" ]]; then
  run "$W/pp_humanseg_v2.onnx" "1,3,144,256"
fi
echo "done"
