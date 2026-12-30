# Provenance — hard-cases noise-suppression test clip

This folder holds a 56-second, 48 kHz mono test clip designed so the
same file can be listened to and used as a scored benchmark (known
per-segment SNRs, a sample-aligned clean reference, and a noise-only
track). It is deliberately different from the existing prototype clips
(VCTK p225 + stationary fan/crisp noise, and LibriVox “The Look”).

Files:

| file | what |
|---|---|
| `noisy-hard-cases-48k.wav` | the mix (speech + noise), 16-bit 48 kHz mono, peak 0.8 |
| `clean-hard-cases-48k.wav` | sample-aligned clean speech (silence where nobody speaks) |
| `noise-hard-cases-48k.wav` | sample-aligned noise, including transients |
| `hard-cases-segments.json` | segment map with target and **measured** SNRs |
| `hard-cases-clips/` | the same cases as short individual clips (noisy/clean/noise) |
| `hard-cases-720p.mp4` | 1280×720 caption + waveform video of the noisy mix |

The mix equals clean + noise at floating point; 16-bit quantisation is
the only departure. SNRs were measured after mixing, not invented.

## Licence of the pack

The package includes adapted excerpts of [DEMAND](https://doi.org/10.5281/zenodo.1227121)
(CC BY-SA 3.0). Because of those components, **the mixed audio in this
pack is offered under CC BY-SA 3.0**. Component licences still apply to
the underlying sources and are listed below. Attribution for DEMAND,
VCTK, Kevin MacLeod / AcidJazz, and the LibriVox / field-recording
sources is in this file.

## Sources

### Speech (never synthesised)

| segment(s) | language | source | licence | URL | offset used |
|---|---|---|---|---|---|
| traffic-ramp, traffic-horn, music-english, lowsnr-english, transients-english | English | CSTR VCTK Corpus 0.92, speaker **p232**, a concatenation of utterances 001–009 (48 kHz studio, DPA 4035 / Sennheiser MKH 800). A copy already on this machine (`fastenhancer` ONNX test file `p232_001-009.wav`) was used; the same files are in `VCTK-Corpus-0.92.zip`. Authors: Yamagishi, Veaux, MacDonald, University of Edinburgh. This is a **different speaker** from the prototype’s p225 clip. A 70 Hz high-pass was applied to remove LF rumble in the lead-in; utterances were concatenated as in the source file, level-normalised and mixed. | **CC BY 4.0** | https://datashare.ed.ac.uk/handle/10283/3443 | concat slices 0.50–7.36, 7.38–13.88, 13.88–20.50, 21.46–27.96, 27.96–31.10 s (the first 0.50 s of LF rumble was dropped) |
| cafe-spanish | Spanish | LibriVox *Multilingual Short Works Collection 040*, “El diamante de Villasola” by Miguel de Unamuno, 128 kbps MP3, 44.1 kHz. Read by a LibriVox volunteer (track code `ad`). Offset starts at 40 s so the usual English LibriVox disclaimer and title are skipped; only the Spanish reading is used. | Public domain (LibriVox / Public Domain Mark 1.0) | https://archive.org/download/msw040_2601_librivox/msw040_19_eldiamantedevillasola_unamuno_ad_128kb.mp3 (item: https://archive.org/details/msw040_2601_librivox) | 40.00–47.00 s |
| rain-italian | Italian | LibriVox *Multilingual Short Works Collection 022*, “Il mare canta” by Ferdinando Fontana, 128 kbps MP3, 44.1 kHz. Read by a LibriVox volunteer (track code `ss`; the collection’s reader list includes Sonia). Offset starts at 24 s, after the disclaimer / title. | Public domain (LibriVox / Public Domain Mark 1.0) | https://archive.org/download/multilingualshortcollection_022_1909_librivox/msw022_08_marecanta_fontana_ss_128kb.mp3 (item: https://archive.org/details/multilingualshortcollection_022_1909_librivox) | 24.00–30.50 s |
| wind-mandarin | Mandarin Chinese | LibriVox *Multilingual Short Works Collection 038*, “雪花的快樂” (Xuě huā de kuài lè) by Xu Zhimo 徐志摩, 128 kbps MP3, 44.1 kHz. Read by a LibriVox volunteer (track code `mtl`). Offset starts at 26.30 s, immediately after a 3.9 s pause that ends the intro. | Public domain (LibriVox / Public Domain Mark 1.0) | https://archive.org/download/msw038_2508_librivox/msw038_07_snowflakeshappiness_xu_mtl_128kb.mp3 (item: https://archive.org/details/msw038_2508_librivox) | 26.30–33.30 s |

Mozilla Common Voice was not used (newer dumps add a “do not re-host the dataset” term; LibriVox and VCTK are clearer to redistribute as excerpts).

### Noise

| segment(s) | kind | source | licence | URL | offset / notes |
|---|---|---|---|---|---|
| traffic-ramp, traffic-horn, lowsnr (layer), transients bed | street traffic | DEMAND `STRAFFIC` 48 kHz, channel 01 (16-channel array, one channel used). Thiemann, Ito, Vincent, 2013. | **CC BY-SA 3.0** | https://zenodo.org/records/1227121 (`STRAFFIC_48k.zip`) | several offsets in the 5-minute file (5 s, 25 s, 50 s, 70 s) |
| cafe-spanish, lowsnr (layer) | cafe / crowd babble | DEMAND `SCAFE` 48 kHz, channel 01. Same authors. | **CC BY-SA 3.0** | https://zenodo.org/records/1227121 (`SCAFE_48k.zip`) | offsets 8 s and 40 s |
| rain-italian, noise-only | rain storm, field recording | “Heavy Rain, Malvern Wells, Worcestershire, UK – Rain Storm” by david.j.pitt, radio aporee / Internet Archive. Stereo 44.1 kHz 320 kbps MP3, downmixed and resampled to 48 kHz mono. A 20 s excerpt starting at 3:00 was used (a stretch with more high-frequency rain energy than earlier in the file). | Public Domain Mark 1.0 | https://archive.org/details/aporee_52865_60398 (file `27121GarageRainBirds.mp3`) | 180–200 s of the original |
| wind-mandarin | wind, LF rumble, buffeting | **Synthetic**, generated for this pack (brown-ish rumble, 30–2500 Hz, slow gust amplitude modulation, occasional 28–70 Hz buffet pulses). Seed 20261129. Not a field recording. | original, no third-party claim (CC0 if a licence is needed) | (generated in `make_hard_cases.py`, `synth_wind`) | n/a |
| music-english | instrumental jazz under speech | “AcidJazz” by Kevin MacLeod, *Jazz Sampler*. Downmixed to mono, 18.00–24.50 s used. | **CC BY 3.0** | https://commons.wikimedia.org/wiki/File:Kevin_MacLeod_-_AcidJazz.ogg (imported from Free Music Archive; embedded copyright tag: CC BY 3.0). Attribution: *AcidJazz* by Kevin MacLeod (incompetech.com), licensed under CC BY 3.0. | 18.00–24.50 s |
| traffic-horn | car horn | **Synthetic** two-tone horn (~396 + 498 Hz plus light harmonics, 0.80 s). Seed-independent tones. | original (CC0 if a licence is needed) | (generated in `make_hard_cases.py`, `synth_horn`) | placed at 10.50 s |
| transients-english | door slam | `slam_07.ogg` from “100 CC0 SFX” by rubberduck (OpenGameArt), recorded on an Android device. | **CC0 1.0** | https://opengameart.org/content/100-cc0-sfx (`100-CC0-SFX_0.zip`) | whole file, placed at 47.00 s (abrupt onset) |
| transients-english | dish clatter | `dishes_01.ogg`, same pack, same author. | **CC0 1.0** | https://opengameart.org/content/100-cc0-sfx | placed at 49.10 s |
| transients-english | car door close | `door_closing.wav` by looneybits, OpenGameArt “Car_door_SFX”. 44.1 kHz float, resampled. | **CC0 1.0** | https://opengameart.org/content/cardoorsfx | placed at 50.40 s |

## Cases covered (one 56 s file, plus the same cases as short clips)

1. Quiet-to-noisy **ramp**: English speech starts almost in the clear; street traffic fades in from 1.0–3.5 s and then holds at a 10 dB target SNR.
2. **Traffic** with a sudden **car horn**.
3. **Cafe / crowd chatter** under **Spanish** speech.
4. **Rain** under **Italian** speech.
5. **Wind** (rumble and buffeting) under **Mandarin** speech, at a low (3 dB) target SNR.
6. **Background music** under English speech.
7. **Very low-SNR** English speech (target −3 dB) over dense cafe plus traffic.
8. **Sudden loud transients**: door slam (abrupt onset), dish clatter, door close, with a short English tail.
9. A **noise-only** rain stretch (no speech), so a voice gate has something to close on.

## Measured bandwidth

Same method as the existing prototype `samples.json` (speech-active 20 ms frames, Welch PSD; bandwidth = lowest 500 Hz step above which the signal holds ≤ −40 dB of its total energy).

{
  "speech": {
    "bandwidthKHz": 16.5,
    "energyAboveDb": {
      "8": -23.7,
      "12": -32.0,
      "16": -39.3,
      "20": -46.3
    }
  },
  "noise": {
    "bandwidthKHz": 17.5,
    "energyAboveDb": {
      "8": -23.0,
      "12": -29.5,
      "16": -37.5,
      "20": -43.6
    }
  },
  "segmentsMeasuredSnrDb": {
    "traffic-ramp": 10.0,
    "traffic-horn": 8.07,
    "cafe-spanish": 5.02,
    "rain-italian": 8.06,
    "wind-mandarin": 3.09,
    "music-english": 6.14,
    "lowsnr-english": -2.86,
    "transients-english": 8.0,
    "noise-only": null
  }
}
