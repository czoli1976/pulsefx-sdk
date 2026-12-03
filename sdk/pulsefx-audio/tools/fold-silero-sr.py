"""Fold Silero VAD's `sr` input to a constant (16000) as silero-vad.md 1.5 recommends.
Input: official silero_vad_16k_op15.onnx (snakers4/silero-vad @446da2a, MIT). Output: same graph with the
`sr` graph input replaced by an int64 initializer. No weights are changed. Usage: python fold-silero-sr.py in.onnx out.onnx"""
import sys, onnx, numpy as np
from onnx import numpy_helper
m = onnx.load(sys.argv[1]); g = m.graph
srs = [i for i in g.input if i.name == 'sr']; assert srs, 'no sr input'
g.input.remove(srs[0])
g.initializer.append(numpy_helper.from_array(np.array(16000, dtype=np.int64), 'sr'))
onnx.checker.check_model(m); onnx.save(m, sys.argv[2]); print('ok', [i.name for i in g.input])
