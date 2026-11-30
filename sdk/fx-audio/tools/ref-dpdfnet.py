#!/usr/bin/env python3
"""Reference output of the OFFICIAL dpdfnet package (Ceva-IP/DPDFNet, PyPI dpdfnet 0.6.0, Apache-2.0): its StreamEnhancer, onnxruntime, on the
exact ONNX files the page serves. usage: ref-dpdfnet.py OUTDIR MODEL_ONNX [MODEL_ONNX ...]   (needs /tmp/parity/in{8,16,48}.f32 from make-parity-input.py)
Writes OUTDIR/<name>.ref.f32 = the committed output stream at the model's native rate (output[q] ~ input[q - 4 hops])."""
import sys, os, numpy as np, onnxruntime as ort
from dpdfnet import StreamEnhancer
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
for path in sys.argv[2:]:
    name = os.path.basename(path)[:-5]
    so = ort.SessionOptions(); so.intra_op_num_threads = 1
    e = StreamEnhancer(model=name)      # the package resolves/downloads its own copy from the official HF repo; sha256 compared below
    sr = e._model_sr
    import hashlib; own = e._runtime.session._model_path if hasattr(e._runtime.session, '_model_path') else None
    if own: print('  package copy sha256 == served file:', hashlib.sha256(open(own, 'rb').read()).hexdigest() == hashlib.sha256(open(path, 'rb').read()).hexdigest())
    x = np.fromfile('/tmp/parity/in%d.f32' % {8000: 8, 16000: 16, 48000: 48}[sr], np.float32)
    ys = [e.process(x[i:i + 1000]) for i in range(0, len(x), 1000)]
    y = np.concatenate(ys).astype(np.float32); y.tofile(os.path.join(out, name + '.ref.f32'))
    print(name, 'sr', sr, 'win', e._win_len, 'hop', e._hop_size, 'in', len(x), 'out', len(y))
