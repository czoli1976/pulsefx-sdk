#!/usr/bin/env python3
"""Reproduce the derived ONNX weights from their public upstream files.

RVM fp16 is the official v1.0.0 graph plus the two Casts in tract's
examples/pixel-lab/web/prepare-models.py (cast_rvm). The face models are
MediaPipe TFLite converted with tf2onnx 1.17.0, opset 17, batch fixed to 1,
and float32 initializers (--dequantize), as in samples/playground/weights/face/PROVENANCE.md.
Folded Silero is delegated to sdk/pulsefx-audio/tools/fold-silero-sr.py.

`python3 scripts/derive_assets.py --only face_landmarks.onnx` converts just
that landmarker. fetch-assets.py uses it for the FETCH.json derive entry.
"""
import hashlib
import re
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

from onnx import TensorProto, helper, load, numpy_helper, save

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path("/tmp/fx-derived-src")
VENV_PYTHON = Path(sys.executable)

RVM_URL = "https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp16.onnx"
RVM_OFFICIAL_SHA = "6a0d5ce6cc17702613be548559879b4521ed424cfe14ddc48d1acaa44d616f64"
RVM_SHA = "84c01698359a946d2167152f378d27e59eaebc86666190ffd9b5642aba7e4e98"

SILERO_URL = (
    "https://raw.githubusercontent.com/snakers4/silero-vad/"
    "446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad_16k_op15.onnx"
)
SILERO_UPSTREAM_SHA = "59892301a48e373121ff29ef512598b4e5ff7ebba1a461e05d490fb3c21b354b"
SILERO_SHA = "81243e7cc94cb532d94b5bb5395e38451576db85bf10f8642f19b61bae8b05c9"

FACE = (
    {
        "name": "blaze_face_short_range.onnx",
        "url": "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
        "upstream_sha": "b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f",
        "member": None,
        "member_sha": None,
        "shape": [1, 128, 128, 3],
        "expect": "1f1bc962270509699689c8717292da85f29ae241bee7790f2c36ca64e8215fd5",
        "dest": ROOT / "samples/playground/weights/face/blaze_face_short_range.onnx",
    },
    {
        "name": "face_landmarks.onnx",
        "url": "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "upstream_sha": "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
        "member": "face_landmarks_detector.tflite",
        "member_sha": "c7d54204ce0448474c7f3fa9af494787c0965cbdd6f20fc72867e43046bd43d5",
        "shape": [1, 256, 256, 3],
        # Stable bytes after stabilize_onnx. tf2onnx 1.17.0 does not assign
        # const_fold_opt / new_shape / unk ids the same way twice, and the older
        # recorded digest 42687f85… was not reproduced. See PROVENANCE.md.
        "expect": "7068ad13ae0f1d28caebcf44f39fa2007b82d9a07dc8bed9b06690113608f966",
        "stabilize": True,
        "dest": ROOT / "samples/playground/weights/face/face_landmarks.onnx",
    },
    {
        "name": "face_landmark_192.onnx",
        "url": "https://storage.googleapis.com/mediapipe-assets/face_landmark.tflite",
        "upstream_sha": "1055cb9d4a9ca8b8c688902a3a5194311138ba256bcc94e336d8373a5f30c814",
        "member": None,
        "member_sha": None,
        "shape": [1, 192, 192, 3],
        "expect": "dca219306974cc9a798caae8a81f78536daa8e9d0e1127275091e38f870e58ec",
        "dest": ROOT / "samples/playground/weights/face/face_landmark_192.onnx",
    },
)


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(url, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(url, headers={"User-Agent": "fx-sdk-playground-derive/1.0"})
    with urllib.request.urlopen(request) as response, open(path, "wb") as handle:
        while True:
            chunk = response.read(1 << 20)
            if not chunk:
                break
            handle.write(chunk)


def require_sha(path, digest, label):
    got = sha256(path)
    if got != digest:
        raise SystemExit(f"{label}: sha256 {got} != expected upstream {digest}")
    print(f"  upstream ok  {label}  {got}")


def cast_rvm(source, destination):
    model = load(source)
    graph = model.graph
    for node in graph.node:
        for index, name in enumerate(node.input):
            if name == "src":
                node.input[index] = "src_f16"
        for index, name in enumerate(node.output):
            if name == "pha":
                node.output[index] = "pha_f16"
    for value in graph.input:
        if value.name == "src":
            value.type.tensor_type.elem_type = TensorProto.FLOAT
    for value in graph.output:
        if value.name == "pha":
            value.type.tensor_type.elem_type = TensorProto.FLOAT
    graph.node.insert(0, helper.make_node("Cast", ["src"], ["src_f16"], name="src_f32_to_f16", to=TensorProto.FLOAT16))
    graph.node.append(helper.make_node("Cast", ["pha_f16"], ["pha"], name="pha_f16_to_f32", to=TensorProto.FLOAT))
    destination.parent.mkdir(parents=True, exist_ok=True)
    save(model, destination)


def tflite_input_name(path):
    import tensorflow as tf
    interpreter = tf.lite.Interpreter(model_path=str(path))
    details = interpreter.get_input_details()
    if len(details) != 1:
        raise SystemExit(f"{path.name}: expected 1 input, got {[d['name'] for d in details]}")
    return details[0]["name"]


def convert_face(tflite, destination, shape):
    name = tflite_input_name(tflite)
    spec = f"{name}[{','.join(str(dim) for dim in shape)}]"
    destination.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        str(VENV_PYTHON), "-m", "tf2onnx.convert",
        "--tflite", str(tflite),
        "--output", str(destination),
        "--opset", "17",
        "--dequantize",
        "--inputs", spec,
    ]
    print("  ", " ".join(cmd))
    subprocess.run(cmd, check=True)


_GENERATED_INIT = re.compile(r"^(?P<prefix>const_fold_opt|new_shape)__\d+$")


def _weight_key(array):
    import numpy as np
    data = np.ascontiguousarray(array)
    return (str(data.dtype), tuple(int(dim) for dim in data.shape), hashlib.sha256(data.tobytes()).hexdigest())


def stabilize_onnx(path):
    """Make one tf2onnx graph into stable bytes without changing its weights.

    tf2onnx 1.17.0 numbers const_fold_opt, new_shape, and the symbolic batch
    name differently on each run, and it writes the local tflite path into the
    graph doc string. Generated initializers are renamed in weight order, that
    doc string is cleared, and a symbolic batch dimension is fixed to 1 (the
    shape passed to --inputs).
    """
    model = load(path)
    graph = model.graph
    arrays = {init.name: numpy_helper.to_array(init) for init in graph.initializer}
    first_use = {}
    for node_index, node in enumerate(graph.node):
        for slot, name in enumerate(node.input):
            if name in arrays and name not in first_use:
                first_use[name] = (node_index, slot)
    grouped = {}
    for name in arrays:
        match = _GENERATED_INIT.match(name)
        if match:
            grouped.setdefault(match.group("prefix"), []).append(name)
    rename = {}
    for prefix, names in grouped.items():
        names.sort(key=lambda name: (_weight_key(arrays[name]), first_use.get(name, (10**9, 0))))
        for index, old in enumerate(names):
            rename[old] = f"{prefix}__{index:04d}"
    for node in graph.node:
        for index, name in enumerate(node.input):
            if name in rename:
                node.input[index] = rename[name]
    for init in graph.initializer:
        if init.name in rename:
            init.name = rename[init.name]
    ordered = sorted(graph.initializer, key=lambda tensor: tensor.name)
    del graph.initializer[:]
    graph.initializer.extend(ordered)
    del graph.value_info[:]
    graph.doc_string = ""
    model.doc_string = ""
    model.producer_name = "tf2onnx"
    model.producer_version = "1.17.0"

    def fix_batch(value):
        for dim in value.type.tensor_type.shape.dim:
            if dim.dim_param:
                dim.ClearField("dim_param")
                dim.dim_value = 1

    for value in list(graph.input) + list(graph.output):
        fix_batch(value)
    save(model, path)


def report(path, expect):
    got = sha256(path)
    size = path.stat().st_size
    ok = got == expect
    print(f"{'MATCH' if ok else 'MISMATCH'}  {path.relative_to(ROOT)}")
    print(f"  bytes {size}")
    print(f"  sha256 {got}")
    if not ok:
        print(f"  expected {expect}")
    return ok


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    only = None
    if argv:
        if argv[:1] != ["--only"] or len(argv) != 2:
            raise SystemExit("usage: derive_assets.py [--only NAME]")
        only = argv[1]
    CACHE.mkdir(parents=True, exist_ok=True)
    results = []
    if only:
        face = [spec for spec in FACE if spec["name"] == only]
        if not face:
            raise SystemExit(f"unknown derived asset {only}")
    else:
        face = list(FACE)

    if not only:
        print("RVM fp16")
        official = CACHE / "rvm_mobilenetv3_fp16.official.onnx"
        fetch(RVM_URL, official)
        require_sha(official, RVM_OFFICIAL_SHA, "official RVM fp16")
        rvm_out = ROOT / "samples/playground/weights/rvm_mobilenetv3_fp16.onnx"
        cast_rvm(official, rvm_out)
        results.append(report(rvm_out, RVM_SHA))

        print("Silero VAD")
        silero_in = CACHE / "silero_vad_16k_op15.onnx"
        fetch(SILERO_URL, silero_in)
        require_sha(silero_in, SILERO_UPSTREAM_SHA, "upstream Silero")
        silero_out = ROOT / "samples/playground/weights/audio/silero_vad_16k_op15_sr16k.onnx"
        silero_out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [str(VENV_PYTHON), str(ROOT / "sdk/pulsefx-audio/tools/fold-silero-sr.py"), str(silero_in), str(silero_out)],
            check=True,
        )
        results.append(report(silero_out, SILERO_SHA))

    for spec in face:
        print(spec["name"])
        downloaded = CACHE / Path(spec["url"]).name
        fetch(spec["url"], downloaded)
        require_sha(downloaded, spec["upstream_sha"], spec["name"] + " upstream")
        tflite = downloaded
        if spec["member"]:
            with zipfile.ZipFile(downloaded) as archive:
                tflite = CACHE / spec["member"]
                tflite.write_bytes(archive.read(spec["member"]))
            require_sha(tflite, spec["member_sha"], spec["member"])
        convert_face(tflite, spec["dest"], spec["shape"])
        if spec.get("stabilize"):
            stabilize_onnx(spec["dest"])
        results.append(report(spec["dest"], spec["expect"]))

    print("---")
    if all(results):
        print(f"all {len(results)} derived outputs match")
        return 0
    print(f"{results.count(False)} of {len(results)} derived outputs do not match")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
