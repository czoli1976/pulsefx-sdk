# Third-party notices (pulsefx-audio)

Model weights, their sources, checksums and licences are listed per entry in `models.json` (Silero VAD: MIT; Earshot v2 crate: MIT OR Apache-2.0;
DPDFNet: Apache-2.0; UL-UNAS: MIT; FastEnhancer, GTCRN, DTLN as stated there). This file lists code and design that were taken from elsewhere.

## go-mediatoolkit `vad` (design reference for the adaptive gate)

- Source: https://github.com/daniel-sullivan/go-mediatoolkit (file `vad/README.md`, `main` as read on 28 Nov 2026), MIT licence.
- Used in: `adaptive.mjs`, the `gateMode: 'adaptive'` branch of `gate.mjs`, the `EnergyVad` class in `engines.mjs` (the 'Energy VAD' entry of models.json), and their tests.
- What was taken: the DESIGN described in that README. (1) The decision layer of the Silero detector (threshold, negative threshold
  defaulting to threshold - 0.15 with a floor of 0.01, minimum speech, minimum silence 100 ms, speech pad 30 ms on both edges, all live-settable), which that
  README says mirrors upstream silero-vad `utils_vad.py`. (2) The Energy detector's noise floor: non-overlapping ~10 ms frames of a band-limited
  (200 Hz to 4 kHz) mono stream, energy 10*log10(mean(x^2) + 1e-12) in dBFS, a floor clamped to [-90, 0] dBFS and initialised from the first frame,
  falling with a 200 ms time constant, rising with 4 s, and frozen while the signal is voiced.
- (3) The Energy detector itself: its band, frame size, raw-voiced rule (+6 dB on, +3 dB off, -55 dBFS absolute floor), 30 ms onset and the floor behaviour above. The filter order, the choice of 'voiced' for the Silero adaptive gate, and everything in the previous paragraph are ours.
- The repository's opt-in MP3 encoder (LGPL, `mp3lame` build tag) was not looked at, ported or used.
- No Go source was copied or translated line by line; the code is written in JavaScript from the description. The use of the floor to move
  Silero's threshold, the talker-level tracker, the mapping numbers in `ADAPTIVE_DEFAULTS` and the use of the Silero gate state as "voiced" are ours
  and are not part of go-mediatoolkit.

```
MIT License

Copyright (c) 2026 Daniel Sullivan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

(That repository is MIT except for an opt-in LGPL MP3 encoder path, which is not used here.)

## DeepFilterNet / libDF (DeepFilterNet3 glue)

- Source: https://github.com/Rikorose/DeepFilterNet (commit 7b14b895fe7fc42cab72b4a4c1e49c982bd6404b; the 0.5.6 release for the silence handling), MIT OR Apache-2.0.
- Used in: `dfn3.mjs` (feature extraction, ERB filterbank, deep filter, stage logic, post-filter and attenuation limit translated from libDF `tract.rs` and `lib.rs`),
  `tools/parity-dfn3.mjs`, and the weights `dfn3_enc.onnx`, `dfn3_erb_dec.onnx`, `dfn3_df_dec.onnx`, `dfn3_config.ini` (unchanged from `models/DeepFilterNet3_onnx.tar.gz`).
- This port is a translation of that code, so it carries the same licence choice: Copyright (c) 2021 Hendrik Schröter, MIT OR Apache-2.0
  (texts: https://github.com/Rikorose/DeepFilterNet/blob/main/LICENSE-MIT and LICENSE-APACHE).

## sonos/tract (pulsefx_audio.wasm)

- Source: https://github.com/sonos/tract, built locally (no changes pushed), MIT OR Apache-2.0. `tract-pulse-wasm/` is our wrapper.
