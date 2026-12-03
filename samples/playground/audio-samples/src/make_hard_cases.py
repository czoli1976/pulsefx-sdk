#!/usr/bin/env python3
"""Build the hard-cases noise-suppression test clip (48 kHz mono).

Creates, in out/:
  noisy-hard-cases-48k.wav   mixed test clip
  clean-hard-cases-48k.wav   sample-aligned clean speech (silence where no speech)
  noise-hard-cases-48k.wav   sample-aligned noise (including transients)
  hard-cases-segments.json   segment map with target + measured SNRs
  PROVENANCE.md
  hard-cases-clips/          per-segment noisy/clean/noise wavs
  hard-cases-720p.mp4        caption + waveform video (if ffmpeg works)
  clip-entry.json            samples.json clip record to merge

SNR definition (same spirit as the existing prototype clips):
  10*log10( speech-active power / noise power on those same frames ).
  Speech-active = 20 ms frames within 30 dB of the loudest frame in the
  measurement region, and above 1e-4 abs RMS. Transients (horn, slam,
  dishes) are added AFTER the bed SNR is set; they are excluded from
  the bed SNR measurement and listed separately.
"""
from __future__ import annotations
import json, os, subprocess, textwrap, wave
from pathlib import Path
import numpy as np
from scipy.signal import butter, sosfilt, resample_poly, welch

ROOT = Path(__file__).resolve().parent
SRC, OUT = ROOT / "src", ROOT / "out"
SR = 48000
RNG = np.random.default_rng(20261129)
PEAK = 0.80
SPEECH_PEAK = 0.50

def load(path, sr=SR):
    import soundfile as sf
    x, fs = sf.read(str(path), dtype="float32")
    if x.ndim > 1:
        x = x.mean(1).astype(np.float32)
    if fs != sr:
        # rational resample
        from math import gcd
        g = gcd(sr, fs)
        x = resample_poly(x, sr // g, fs // g).astype(np.float32)
    return x

def wr(path, x, sr=SR):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    y = np.clip(x, -1, 1)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes((y * 32767.0).astype("<i2").tobytes())

def sec(s):
    return int(round(s * SR))

def fade(n, how="inout", ms=20):
    m = max(1, int(ms * 1e-3 * SR))
    w = np.ones(n, np.float32)
    if how in ("in", "inout"):
        k = min(m, n)
        w[:k] *= np.linspace(0, 1, k, dtype=np.float32)
    if how in ("out", "inout"):
        k = min(m, n)
        w[-k:] *= np.linspace(1, 0, k, dtype=np.float32)
    return w

def place(buf, y, t, fade_ms=15):
    i = sec(t)
    n = min(len(y), len(buf) - i)
    if n <= 0:
        return
    buf[i:i+n] += y[:n] * fade(n, "inout", fade_ms)

def hp_speech(x, fc=70):
    sos = butter(2, fc / (SR/2), btype="highpass", output="sos")
    return sosfilt(sos, x).astype(np.float32)

def active_mask(x, rel_db=30, abs_min=1e-4, frame=0.02):
    fr = int(frame * SR)
    n = len(x) // fr
    if n == 0:
        return np.zeros(0, dtype=bool)
    r = np.sqrt(np.mean(x[:n*fr].reshape(n, fr) ** 2, 1) + 1e-30)
    keep = (r > r.max() * 10 ** (-rel_db / 20)) & (r > abs_min)
    return np.repeat(keep, fr)

def meas_snr(speech, noise):
    m = active_mask(speech)
    if m.sum() < int(0.08 * SR):
        return None
    sl = min(len(m), len(speech), len(noise))
    m, s, n = m[:sl], speech[:sl], noise[:sl]
    ps = float(np.mean(s[m] ** 2))
    pn = float(np.mean(n[m] ** 2))
    return 10 * np.log10(ps / (pn + 1e-30))

def scale_to_snr(speech, noise, target_db, region=None):
    """Return noise * gain so SNR over region (or all) equals target_db."""
    if region is None:
        s, n = speech, noise
    else:
        a, b = region
        s, n = speech[a:b], noise[a:b]
    m = active_mask(s)
    if m.sum() < int(0.08 * SR):
        return noise  # no speech: leave as-is
    sl = min(len(m), len(s), len(n))
    ps = float(np.mean(s[:sl][m[:sl]] ** 2))
    pn = float(np.mean(n[:sl][m[:sl]] ** 2))
    if pn < 1e-16 or ps < 1e-16:
        return noise
    gain = np.sqrt(ps / (pn * 10 ** (target_db / 10)))
    return (noise * np.float32(gain)).astype(np.float32)

def synth_wind(n):
    """Synthetic wind: brown-ish rumble, gust AM, occasional buffeting. Labelled synthetic."""
    w = RNG.standard_normal(n).astype(np.float64)
    # brown (integrate) then DC-block and mild lowpass for "whoosh"
    w = np.cumsum(w)
    w -= np.linspace(w[0], w[-1], n)  # detrend
    # band-emphasise 30-400 Hz rumble + air 400-2500
    sos_lo = butter(2, [30 / (SR/2), 400 / (SR/2)], btype="bandpass", output="sos")
    sos_air = butter(2, [400 / (SR/2), 2500 / (SR/2)], btype="bandpass", output="sos")
    rumble = sosfilt(sos_lo, w)
    air = sosfilt(sos_air, RNG.standard_normal(n))
    # gust envelope ~0.15-0.45 Hz
    t = np.arange(n) / SR
    gust = 0.45 + 0.55 * (0.5 + 0.5 * np.sin(2*np.pi*0.18*t + 0.4)
                          + 0.25 * np.sin(2*np.pi*0.31*t + 1.7)
                          + 0.15 * np.sin(2*np.pi*0.47*t))
    gust = np.clip(gust, 0.15, 1.3)
    y = (0.85 * rumble / (np.std(rumble) + 1e-12) + 0.45 * air / (np.std(air) + 1e-12)) * gust
    # occasional buffeting: short LF pulses
    t0 = 0.6
    while t0 < n / SR - 0.4:
        dur = float(RNG.uniform(0.18, 0.45))
        a, b = sec(t0), min(n, sec(t0 + dur))
        env = np.hanning(b - a)
        f0 = float(RNG.uniform(28, 70))
        buff = env * np.sin(2*np.pi*f0*np.arange(b-a)/SR) * float(RNG.uniform(0.6, 1.2))
        y[a:b] += buff
        t0 += float(RNG.uniform(1.1, 2.2))
    y = y / (np.max(np.abs(y)) + 1e-12) * 0.6
    return y.astype(np.float32)

def synth_horn(dur=0.75):
    """Synthetic two-tone car horn (~400 + 500 Hz). Labelled synthetic."""
    n = sec(dur)
    t = np.arange(n) / SR
    # slight chirp / beating
    s = 0.62*np.sin(2*np.pi*396*t) + 0.55*np.sin(2*np.pi*498*t)
    # add a little 5th harmonic grit
    s += 0.08*np.sin(2*np.pi*792*t) + 0.07*np.sin(2*np.pi*996*t)
    env = np.ones(n, np.float32)
    env[:sec(0.02)] = np.linspace(0, 1, sec(0.02))
    env[-sec(0.08):] = np.linspace(1, 0, sec(0.08))
    # mild AM
    env = env * (0.92 + 0.08*np.sin(2*np.pi*8*t))
    y = (s * env).astype(np.float32)
    return y / (np.max(np.abs(y)) + 1e-12) * 0.85

def bw(x, rate=SR, floor=40):
    fr = int(0.02 * rate)
    n = len(x) // fr
    r = np.sqrt(np.mean(x[:n*fr].reshape(n, fr) ** 2, 1) + 1e-30)
    keep = np.repeat(r > r.max() * 10 ** (-30 / 20), fr)
    y = x[:n*fr][keep]
    if len(y) < rate // 4:
        y = x
    fq, P = welch(y, rate, nperseg=4096)
    tot = P.sum() + 1e-30
    def ab(fc):
        return float(10 * np.log10(P[fq >= fc].sum() / tot + 1e-30))
    top = next((fc / 1000 for fc in np.arange(500, rate / 2 + 1, 500) if ab(fc) <= -floor), rate / 2000)
    return {"bandwidthKHz": float(top),
            "energyAboveDb": {str(k): round(ab(k * 1000), 1) for k in (8, 12, 16, 20)}}

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    dur = 56.0
    N = sec(dur)

    # ---- load speech ----
    p232 = hp_speech(load(SRC / "vctk_p232_001-009.wav"))
    es = hp_speech(load(SRC / "es_diamante_48k.wav"))
    it = hp_speech(load(SRC / "it_marecanta_48k.wav"))
    zh = hp_speech(load(SRC / "zh_snowflake_48k.wav"))

    # English slices from p232 (skip 0.50 s LF rumble lead-in)
    en1 = p232[sec(0.50):sec(7.36)]
    en2 = p232[sec(7.38):sec(13.88)]
    en3 = p232[sec(13.88):sec(20.50)]
    en4 = p232[sec(21.46):sec(27.96)]
    en5 = p232[sec(27.96):sec(31.10)]
    # LibriVox: offsets chosen after the usual English disclaimer / title
    # ZH: 3.9 s pause at 22.38-26.30 ends the intro. IT: after 12.9-13.9 pause + 10 s, start 24.0.
    # ES: start at 40 s, well into the story (file is 5:43).
    es_s = es[sec(40.00):sec(47.00)]
    it_s = it[sec(24.00):sec(30.50)]
    zh_s = zh[sec(26.30):sec(33.30)]

    # peak-normalise each speech slice, then the placed clean track to SPEECH_PEAK overall
    def nrm(x, pk=0.9):
        m = np.max(np.abs(x)) + 1e-12
        return (x * (pk / m)).astype(np.float32)

    clean = np.zeros(N, np.float32)
    # placements
    segs = []
    def add_speech(slice_, t0, t1, **meta):
        y = nrm(slice_)
        # if slightly longer than the window, trim; if shorter, leave tail silence
        cap = sec(t1) - sec(t0)
        y = y[:cap]
        place(clean, y, t0, fade_ms=12)
        segs.append({**meta, "start": float(t0), "end": float(t1),
                     "speechStart": float(t0), "speechDur": round(len(y)/SR, 3)})

    add_speech(en1, 0.00, 7.00, id="traffic-ramp", language="en",
               noiseType="traffic/street, quiet-to-noisy ramp",
               speechSource="VCTK 0.92 p232 mic, utterances 001–009 (slice 0.50–7.36 s of concat)",
               targetSnrDb=10.0, snrRegion="steady 3.50–7.00 s (after ramp)")
    add_speech(en2, 7.00, 13.50, id="traffic-horn", language="en",
               noiseType="traffic/street + synthetic car horn transient",
               speechSource="VCTK 0.92 p232 (slice 7.38–13.88 s of concat)",
               targetSnrDb=8.0, snrRegion="full segment, bed only (horn excluded)")
    add_speech(es_s, 13.50, 20.50, id="cafe-spanish", language="es",
               noiseType="cafe/crowd babble (DEMAND SCAFE)",
               speechSource="LibriVox, Unamuno 'El diamante de Villasola', offset 40.00–47.00 s",
               targetSnrDb=5.0, snrRegion="full segment")
    add_speech(it_s, 20.50, 27.00, id="rain-italian", language="it",
               noiseType="rain (field recording)",
               speechSource="LibriVox, Fontana 'Il mare canta', offset 24.00–30.50 s",
               targetSnrDb=8.0, snrRegion="full segment")
    add_speech(zh_s, 27.00, 34.00, id="wind-mandarin", language="zh",
               noiseType="synthetic wind, low-frequency rumble and buffeting",
               speechSource="LibriVox, Xu Zhimo '雪花的快樂', offset 26.30–33.30 s",
               targetSnrDb=3.0, snrRegion="full segment")
    add_speech(en3, 34.00, 40.50, id="music-english", language="en",
               noiseType="background instrumental music (AcidJazz)",
               speechSource="VCTK 0.92 p232 (slice 13.88–20.50 s of concat)",
               targetSnrDb=6.0, snrRegion="full segment")
    add_speech(en4, 40.50, 47.00, id="lowsnr-english", language="en",
               noiseType="low-SNR cafe babble plus a little traffic",
               speechSource="VCTK 0.92 p232 (slice 21.46–27.96 s of concat)",
               targetSnrDb=-3.0, snrRegion="full segment")
    add_speech(en5, 47.15, 51.50, id="transients-english", language="en",
               noiseType="door slam, dish clatter over a light traffic bed; abrupt onset",
               speechSource="VCTK 0.92 p232 (slice 27.96–31.10 s of concat)",
               targetSnrDb=8.0, snrRegion="full segment, bed only (slam/dishes excluded)")
    # Include the slam at 47.00 in this segment (speech starts 150 ms later).
    segs[-1]["start"] = 47.00
    segs.append(dict(id="noise-only", start=51.50, end=56.00, language=None,
                     noiseType="rain only (no speech)",
                     speechSource=None, targetSnrDb=None, snrRegion="n/a"))

    # overall speech level
    pk = np.max(np.abs(clean)) + 1e-12
    clean *= np.float32(SPEECH_PEAK / pk)

    # ---- load / synth noise beds ----
    traffic = load(SRC / "demand_straffic_ch01.wav")
    cafe = load(SRC / "demand_scafe_ch01.wav")
    rain = load(SRC / "rain_48k.wav")
    music = load(SRC / "acidjazz_48k.wav")
    slam = load(SRC / "slam_07_48k.wav")
    dishes = load(SRC / "dishes_01_48k.wav")
    door = load(SRC / "door_closing_48k.wav")
    wind = synth_wind(sec(12))
    horn = synth_horn(0.80)

    def cycle(x, n, off=0):
        if len(x) <= 0:
            return np.zeros(n, np.float32)
        start = off % len(x)
        y = np.tile(np.concatenate([x[start:], x[:start]]), int(np.ceil(n / len(x))))[:n]
        return y.astype(np.float32)

    bed = np.zeros(N, np.float32)
    trans = np.zeros(N, np.float32)  # horn / slam / dishes (not in bed SNR)

    def set_bed(t0, t1, noise, target, snr_region=None, fade_ms=80, xfade_in=True):
        a, b = sec(t0), sec(t1)
        n = b - a
        piece = noise[:n].copy()
        if len(piece) < n:
            piece = cycle(noise, n)
        # temporary clean/noise views
        dummy_noise = np.zeros_like(clean)
        dummy_noise[a:b] = piece
        if snr_region is not None:
            r0, r1 = sec(snr_region[0]), sec(snr_region[1])
            dummy_noise = scale_to_snr(clean, dummy_noise, target, region=(r0, r1))
        else:
            dummy_noise = scale_to_snr(clean, dummy_noise, target, region=(a, b))
        piece = dummy_noise[a:b]
        if xfade_in:
            piece = piece * fade(n, "inout", fade_ms)
        else:
            # abrupt start, fade out only
            piece = piece * fade(n, "out", fade_ms)
        bed[a:b] += piece

    # 1. traffic ramp: start near-silent, ramp 1.0→3.5 s, hold at 10 dB on 3.5–7.0
    a, b = sec(0.00), sec(7.00)
    traf1 = cycle(traffic, b - a, off=sec(5))
    tmp = np.zeros_like(clean); tmp[a:b] = traf1
    tmp = scale_to_snr(clean, tmp, 10.0, region=(sec(3.50), sec(7.00)))
    traf1 = tmp[a:b]
    env = np.zeros(b - a, np.float32)
    # 0-1.0 s: 0.04 (~ +28 dB more, almost quiet)
    env[:sec(1.0)] = 0.04
    # 1.0-3.5 s: cosine ramp 0.04 → 1
    r0, r1 = sec(1.0), sec(3.5)
    env[r0:r1] = 0.04 + 0.96 * (0.5 - 0.5 * np.cos(np.pi * np.linspace(0, 1, r1 - r0, dtype=np.float32)))
    env[r1:] = 1.0
    env *= fade(b - a, "out", 80)
    bed[a:b] += traf1 * env

    # 2. traffic hold + later horn
    set_bed(7.00, 13.50, cycle(traffic, sec(6.5), off=sec(25)), 8.0, fade_ms=60)
    # horn at 10.50 s
    place(trans, nrm(horn, 0.85), 10.50, fade_ms=5)

    # 3. cafe — slightly abrupt onset (short 40 ms fade) after traffic
    set_bed(13.50, 20.50, cycle(cafe, sec(7.0), off=sec(8)), 5.0, fade_ms=40)

    # 4. rain
    set_bed(20.50, 27.00, cycle(rain, sec(6.5), off=0), 8.0, fade_ms=80)

    # 5. wind
    set_bed(27.00, 34.00, cycle(wind, sec(7.0)), 3.0, fade_ms=80)

    # 6. music (start 18 s into the track, past any sparse intro)
    mus = music[sec(18.0):sec(18.0) + sec(6.5)]
    set_bed(34.00, 40.50, mus, 6.0, fade_ms=80)

    # 7. low SNR: cafe + a little traffic
    mix7 = 0.85 * cycle(cafe, sec(6.5), off=sec(40)) + 0.35 * cycle(traffic, sec(6.5), off=sec(50))
    set_bed(40.50, 47.00, mix7, -3.0, fade_ms=80)

    # 8. light traffic bed, abrupt slam at t=47.00, dishes at 49.10, door close at 50.40
    set_bed(47.00, 51.50, cycle(traffic, sec(4.5), off=sec(70)), 8.0, fade_ms=30, xfade_in=False)
    place(trans, nrm(slam, 0.90), 47.00, fade_ms=2)
    place(trans, nrm(dishes, 0.75), 49.10, fade_ms=4)
    place(trans, nrm(door, 0.80), 50.40, fade_ms=4)

    # 9. rain only
    a, b = sec(51.50), sec(56.00)
    piece = cycle(rain, b - a, off=sec(8))
    # match loudness to the rain-under-speech bed (use RMS of rain bed 20.5-27)
    ref = bed[sec(20.50):sec(27.00)]
    gain = (np.sqrt(np.mean(ref ** 2) + 1e-30) / (np.sqrt(np.mean(piece ** 2) + 1e-30)))
    piece = piece * np.float32(gain) * fade(b - a, "inout", 80)
    bed[a:b] += piece

    noise = bed + trans
    noisy = clean + noise

    # peak-normalise the mix; keep clean and noise on the same scale so they stay aligned
    pk = float(np.max(np.abs(noisy)))
    scale = np.float32(PEAK / max(pk, 1e-12))
    noisy, clean, noise, bed, trans = noisy*scale, clean*scale, noise*scale, bed*scale, trans*scale

    # ---- measured SNRs ----
    for s in segs:
        a, b = sec(s["start"]), sec(s["end"])
        if s["id"] == "traffic-ramp":
            s["measuredSnrDb"] = None if False else meas_snr(clean[sec(3.50):sec(7.00)], noise[sec(3.50):sec(7.00)])
            s["measuredSnrDbWholeSegment"] = meas_snr(clean[a:b], noise[a:b])
        elif s["id"] in ("traffic-horn", "transients-english"):
            s["measuredSnrDb"] = meas_snr(clean[a:b], bed[a:b])  # bed only
            s["measuredSnrDbIncludingTransients"] = meas_snr(clean[a:b], noise[a:b])
        elif s["id"] == "noise-only":
            s["measuredSnrDb"] = None
        else:
            s["measuredSnrDb"] = meas_snr(clean[a:b], noise[a:b])
        # round numbers for the file
        for k in ("measuredSnrDb", "measuredSnrDbWholeSegment", "measuredSnrDbIncludingTransients"):
            if s.get(k) is not None:
                s[k] = round(float(s[k]), 2)
        s["peakDbfs"] = {
            "mix": round(20*np.log10(np.max(np.abs(noisy[a:b])) + 1e-12), 1),
            "speech": round(20*np.log10(np.max(np.abs(clean[a:b])) + 1e-12), 1),
            "noise": round(20*np.log10(np.max(np.abs(noise[a:b])) + 1e-12), 1),
        }

    wr(OUT / "noisy-hard-cases-48k.wav", noisy)
    wr(OUT / "clean-hard-cases-48k.wav", clean)
    wr(OUT / "noise-hard-cases-48k.wav", noise)

    # per-segment clips
    clip_dir = OUT / "hard-cases-clips"
    for s in segs:
        a, b = sec(s["start"]), sec(s["end"])
        wr(clip_dir / f"{s['id']}-noisy.wav", noisy[a:b])
        wr(clip_dir / f"{s['id']}-clean.wav", clean[a:b])
        wr(clip_dir / f"{s['id']}-noise.wav", noise[a:b])

    speech_bw = bw(clean)
    noise_bw = bw(noise)
    meta = {
        "sampleRateHz": SR,
        "durationSec": dur,
        "format": "48 kHz mono 16-bit WAV, peak-normalised so the mix peaks at 0.8",
        "files": {
            "noisy": "noisy-hard-cases-48k.wav",
            "clean": "clean-hard-cases-48k.wav",
            "noise": "noise-hard-cases-48k.wav",
        },
        "snrDefinition": "10*log10(speech-active power / noise power on those same frames). Speech-active = 20 ms frames within 30 dB of the loudest frame in the measurement region and above 1e-4 RMS. For traffic-ramp, measuredSnrDb is the 3.50–7.00 s steady region after the ramp. For traffic-horn and transients-english, measuredSnrDb is the bed only; transients (horn, slam, dishes, door) were added after the bed was scaled and are also reported as measuredSnrDbIncludingTransients.",
        "alignment": "clean and noise are sample-aligned with the mix; mix = clean + noise (16-bit quantisation excepted).",
        "speechBandwidth": speech_bw,
        "noiseBandwidth": noise_bw,
        "segments": segs,
    }
    def _f(o):
        if isinstance(o, (np.floating,)):
            return float(o)
        if isinstance(o, (np.integer,)):
            return int(o)
        raise TypeError(type(o))
    (OUT / "hard-cases-segments.json").write_text(json.dumps(meta, indent=2, default=_f) + "\n")

    clip_entry = {
        "file": "noisy-hard-cases-48k.wav",
        "fileRateHz": 48000,
        "speech": speech_bw,
        "noise": noise_bw,
        "source": "Hard-cases mix, 56 s: VCTK p232 English (CC BY 4.0) + LibriVox Spanish/Italian/Mandarin (public domain) under traffic, cafe, rain, synthetic wind, AcidJazz (CC BY 3.0), low-SNR cafe, door/dish transients, and a rain-only tail. Noise bandwidth ≈ %.1f kHz (measured). See PROVENANCE.md and hard-cases-segments.json for licences, offsets and measured SNRs." % noise_bw["bandwidthKHz"],
    }
    (OUT / "clip-entry.json").write_text(json.dumps(clip_entry, indent=2) + "\n")

    write_provenance(meta, speech_bw, noise_bw)
    make_video(noisy, segs, dur)

    print("Wrote", OUT)
    print(json.dumps({s["id"]: {k: s.get(k) for k in ("start","end","language","targetSnrDb","measuredSnrDb","noiseType")} for s in segs}, indent=2))
    print("speech bw", speech_bw, "noise bw", noise_bw)
    print("dur", dur, "peak mix", float(np.max(np.abs(noisy))))

def write_provenance(meta, speech_bw, noise_bw):
    p = OUT / "PROVENANCE.md"
    p.write_text(textwrap.dedent("""\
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

    """ ) + json.dumps({"speech": speech_bw, "noise": noise_bw, "segmentsMeasuredSnrDb": {s["id"]: s.get("measuredSnrDb") for s in meta["segments"]}}, indent=2) + "\n")

def make_video(noisy, segs, dur):
    """1280x720 typographic + waveform video, noisy audio, aimed at a few MB."""
    wav = OUT / "noisy-hard-cases-48k.wav"
    mp4 = OUT / "hard-cases-720p.mp4"
    # build an SRT of segment labels
    def ts(t):
        h=int(t//3600); m=int((t%3600)//60); s=t%60
        return f"{h:02d}:{m:02d}:{s:06.3f}".replace(".", ",")
    labels = {
        "traffic-ramp": "1/9  Traffic — quiet-to-noisy ramp  ·  English",
        "traffic-horn": "2/9  Traffic + car horn  ·  English",
        "cafe-spanish": "3/9  Cafe / crowd babble  ·  Spanish",
        "rain-italian": "4/9  Rain  ·  Italian",
        "wind-mandarin": "5/9  Wind + rumble  ·  Mandarin",
        "music-english": "6/9  Background music  ·  English",
        "lowsnr-english": "7/9  Low SNR (target −3 dB)  ·  English",
        "transients-english": "8/9  Door slam / dishes  ·  English",
        "noise-only": "9/9  Noise only — rain  ·  no speech",
    }
    srt = []
    for i,s in enumerate(segs, 1):
        srt.append(f"{i}\n{ts(s['start'])} --> {ts(s['end'])}\n{labels.get(s['id'], s['id'])}\n")
    srt_path = OUT / "hard-cases-captions.srt"
    srt_path.write_text("\n".join(srt), encoding="utf-8")
    # ffmpeg: dark card + waveform + subtitles
    vf = (
        f"color=c=0x14161a:s=1280x720:d={dur}:r=15[bg];"
        f"[1:a]showwaves=s=1280x280:mode=cline:rate=15:scale=sqrt:colors=0x7ec8e3[wv];"
        f"[bg][wv]overlay=0:360[v1];"
        f"[v1]drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:"
        f"text='PulseFX SDK  ·  hard-cases noise suppression test':"
        f"x=48:y=48:fontsize=32:fontcolor=white@0.92,"
        f"drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:"
        f"text='48 kHz mono  ·  known per-segment SNRs  ·  56 s':"
        f"x=48:y=96:fontsize=22:fontcolor=white@0.7[v2];"
        f"[v2]subtitles={srt_path}:force_style='Alignment=4,FontName=DejaVu Sans,FontSize=28,"
        f"PrimaryColour=&H00E8F0FA,OutlineColour=&H80000000,BorderStyle=3,Outline=1,Shadow=0,"
        f"MarginL=48,MarginR=48,MarginV=160'[v]"
    )
    cmd = [
        "ffmpeg", "-y",
        "-f", "lavfi", "-i", f"color=c=0x14161a:s=1280x720:d={dur}:r=15",
        "-i", str(wav),
        "-filter_complex", vf,
        "-map", "[v]", "-map", "1:a",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "medium", "-crf", "28",
        "-c:a", "aac", "-b:a", "96k",
        "-movflags", "+faststart",
        "-shortest",
        str(mp4),
    ]
    try:
        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        size = mp4.stat().st_size
        print(f"video {mp4} {size/1e6:.2f} MB")
        if size > 5_000_000:
            # shrink further
            cmd[-3:-1]  # no-op keep structure
            cmd[cmd.index("-crf")+1] = "32"
            cmd[cmd.index("-b:a")+1] = "64k"
            subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            print(f"video recompressed {mp4.stat().st_size/1e6:.2f} MB")
    except Exception as e:
        err = e
        if isinstance(e, subprocess.CalledProcessError):
            err = e.stderr[-2000:] if isinstance(e.stderr, (bytes, bytearray)) else e
        print("VIDEO FAILED (audio still ok):", err)

if __name__ == "__main__":
    main()
