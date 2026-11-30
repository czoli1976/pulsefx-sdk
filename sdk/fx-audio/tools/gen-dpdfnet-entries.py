#!/usr/bin/env python3
"""Builds the models.json entries for the DPDFNet variants from the ONNX files' own metadata (sample rate, FFT size, hop, bins, state size and the
non-zero initial state `erb_norm_init` / `spec_norm_init`). usage: gen-dpdfnet-entries.py WEIGHTS_DIR [name ...] > /tmp/dpdf.json"""
import onnx, json, sys, hashlib, os
W = sys.argv[1]; REV = 'dd6818d00f50c836fed43a6243ebe49116de5964'
rows = [('baseline', 'DPDFNet baseline 16 kHz (no DPRNN)', False), ('dpdfnet2', 'DPDFNet-2 16 kHz', False), ('dpdfnet4', 'DPDFNet-4 16 kHz', False), ('dpdfnet8', 'DPDFNet-8 16 kHz', True),
        ('dpdfnet2_48khz_hr', 'DPDFNet-2 48 kHz HR', True), ('dpdfnet8_48khz_hr', 'DPDFNet-8 48 kHz HR', True),
        ('dpdfnet2_8khz', 'DPDFNet-2 8 kHz', False), ('dpdfnet8_8khz', 'DPDFNet-8 8 kHz', True)]
only = set(sys.argv[2:])
rows = [r for r in rows if not only or r[0] in only]
out = []
for name, label, heavy in rows:
    f = os.path.join(W, name + '.onnx'); m = onnx.load(f, load_external_data=False); d = {p.key: p.value for p in m.metadata_props}
    sr, N, H, F, S = int(d['sample_rate']), int(d['n_fft']), int(d['hop_length']), int(d['freq_bins']), int(d['state_size'])
    assert int(d['window_length']) == N and d['window_type'] == 'vorbis' and H * 2 == N and F == N // 2 + 1
    erb = [float(v) for v in d['erb_norm_init'].split(',')]; spec = [float(v) for v in d['spec_norm_init'].split(',')]
    assert len(erb) == int(d['erb_norm_state_size']) and len(spec) == int(d['spec_norm_state_size'])
    e = {'id': name.replace('_', '-') .replace('dpdfnet', 'dpdfnet-') .replace('dpdfnet--', 'dpdfnet-') + ('' if sr == 48000 else '-16k') if False else None}
    mid = {'baseline': 'dpdfnet-baseline-16k', 'dpdfnet2': 'dpdfnet2-16k', 'dpdfnet4': 'dpdfnet4-16k', 'dpdfnet8': 'dpdfnet8-16k', 'dpdfnet2_48khz_hr': 'dpdfnet2-48k-hr', 'dpdfnet8_48khz_hr': 'dpdfnet8-48k-hr', 'dpdfnet2_8khz': 'dpdfnet2-8k', 'dpdfnet8_8khz': 'dpdfnet8-8k'}[name]
    out.append({'id': mid, 'label': label, 'rate': sr, 'nfft': N, 'hop': H, 'kind': 'dpdfnet', 'lazy': True, 'heavy': heavy, 'lag': 4 * H,
      'files': [name + '.onnx'], 'sha256': [hashlib.sha256(open(f, 'rb').read()).hexdigest()], 'shapes': [[1, 1, F, 2], [S]], 'stateInit': [erb + spec],  # one flat state input: erb_norm_init then spec_norm_init (metadata layout)
      'url': ['https://huggingface.co/Ceva-IP/DPDFNet/resolve/%s/onnx/%s.onnx' % (REV, name)],
      'licence': 'Apache-2.0 (Ceva-IP/DPDFNet, code and weights; HF card license: apache-2.0)',
      'note': 'Algorithmic latency 60 ms = one %d ms window + 4-hop (%d ms) model look-ahead (conv_lookahead 2 + df_lookahead 2); content lag %d samples at %d Hz.' % (1000 * N // sr, 4000 * H // sr, 4 * H, sr),
      'enabled': False, 'reason': 'parity pending'})
json.dump(out, sys.stdout)
