#!/usr/bin/env python3
"""Parity input: the page's noisy full-band VCTK clip (samples/playground/audio-samples/noisy-vctk-fullband-48k.wav), first 10 s, as raw float32 at 48 kHz
(/tmp/parity/in48.f32) and resampled to 16 kHz and 8 kHz (in16.f32, in8.f32, scipy resample_poly), shared by the Python references and the JS parity tool."""
import numpy as np, soundfile as sf, scipy.signal, os
os.makedirs('/tmp/parity', exist_ok=True)
x, sr = sf.read(os.path.join(os.path.dirname(__file__), '../../../samples/playground/audio-samples/noisy-vctk-fullband-48k.wav'), dtype='float32'); assert sr == 48000
x = x[:480000]; x.astype(np.float32).tofile('/tmp/parity/in48.f32')
scipy.signal.resample_poly(x, 1, 3).astype(np.float32).tofile('/tmp/parity/in16.f32')
scipy.signal.resample_poly(x, 1, 6).astype(np.float32).tofile('/tmp/parity/in8.f32')
print('ok', len(x))
