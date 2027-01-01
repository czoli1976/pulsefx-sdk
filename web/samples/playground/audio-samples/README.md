# Audio sample clips (test page)

All clips are 48 kHz mono 16-bit WAV files, 20.5 s (1.5 s noise-only lead-in, speech, 1.0 s tail so the VAD gate has something to close on),
peak-normalised to 0.8. `samples.json` holds the **measured** rate and bandwidth of each clip; the page builds its labels from it.

| picker entry | file | speech | measured speech bandwidth* | speech energy above 12 / 16 / 20 kHz |
|---|---|---|---|---|
| Full-band speech (VCTK, 48 kHz studio) + noise (default) | `noisy-vctk-fullband-48k.wav` | VCTK p225, 6 utterances, studio recording (DPA 4035 / Sennheiser MKH 800 at 96 kHz, delivered at 48 kHz) | **19.5 kHz** | −24.0 / −32.6 / −41.1 dB |
| 16 kHz speech (same speech, 8 kHz band) + noise | `noisy-vctk-16k-48k.wav` | the same VCTK speech resampled to 16 kHz (scipy `resample_poly`) and back into the 48 kHz container | **8.5 kHz** (8 kHz Nyquist plus the resampler transition band) | −61 / −64 / −68 dB |
| LibriVox speech (MP3, ≈11 kHz) + noise | `noisy-speech-48k.wav` | "The Look" (Sara Teasdale), LibriVox Short Poetry 056, MP3 source | **11.0 kHz** | −50.5 / −56.6 / −60.0 dB |

\* Method (`src/make-clips-vctk.py`, function `bw`): speech-active 20 ms frames of the *clean* speech (within 30 dB of the loudest), Welch PSD;
bandwidth = lowest frequency (500 Hz steps) above which the speech holds ≤ −40 dB of its total energy. The numbers are measurements of these
files, not of the sources in general. The noise (measured the same way on a noise-only stretch) is full-band: 24 kHz, −16.6 dB of its energy above 20 kHz.

`clean-vctk-16k-native.wav` is the clean 16 kHz speech at its native 16 kHz rate (reference). `clean-*.wav` are the matching clean 48 kHz references.
The "16 kHz clip" is the **same utterances** as the full-band one, so the only difference between the two is the bandwidth of the speech: that is what
shows a 48 kHz model keeping 8–20 kHz and a 16 kHz model dropping it. It is derived (resampled) from 48 kHz studio audio, not a separately recorded 16 kHz source.

## Noise (identical in both VCTK clips and in the LibriVox clip)
Synthetic stationary "fan / room" noise generated in `src/make-clip.py` / `src/make-clips-vctk.py` (pink noise + 100 Hz hum with 2 harmonics, fixed seed; no licence needed) at
**5 dB SNR**, plus crisp-packet noise (freesound #573577, CC0 1.0, via the DeepFilterNet repo `assets/`, whose assets/README.md lists "573577: CC0 1.0") at **15 dB SNR**.
SNR = speech-active power vs noise power, per clip (so both VCTK clips have the same SNR even though the band-limited speech has slightly less power).
(The earlier version of this file described the noise as only the freesound clip; the pink/hum fan noise was part of the mix from the start.)

## Sources and licences
| part | source | licence |
|---|---|---|
| VCTK speech (p225_001, 002, 004, 005, 006, 007, `_mic1`) | CSTR VCTK Corpus 0.92, Yamagishi, Veaux, MacDonald, University of Edinburgh: https://datashare.ed.ac.uk/handle/10283/3443 (zip `VCTK-Corpus-0.92.zip`; the six FLAC files were read from it by HTTP range request, `src/*.flac`) | **CC BY 4.0** (attribution above; changes: concatenated, level-normalised, mixed with noise; the 16 kHz variant is additionally resampled) |
| LibriVox speech: first 18 s of "The Look", Short Poetry Collection 056 | https://archive.org/download/short_poetry_056_librivox/look_teasdale_amd_64kb.mp3 (item metadata licenseurl: http://creativecommons.org/licenses/publicdomain/) | Public domain (LibriVox) |
| Noise: freesound #573577 | https://raw.githubusercontent.com/Rikorose/DeepFilterNet/main/assets/noise_freesound_573577.wav | CC0 1.0 |

Not used on purpose: DeepFilterNet's `clean_freesound_33711.wav` (CC BY-NC 3.0, non-commercial). EARS (CC BY-NC 4.0) was not used for the same reason. LibriTTS-R is 24 kHz, not full-band.
Rebuild: `cd samples/playground/audio-samples && python3 src/make-clips-vctk.py` (numpy, scipy, soundfile).
