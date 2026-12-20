# Audio only

Clean a noisy recording, or watch microphone noise suppression live. No camera and no WebGPU.

From the repository root, after the wasm is built or fetched:

```sh
./run.sh
```

Open http://localhost:8735/samples/audio/

- **Sample files** are 8-second 48 kHz clips derived from `samples/playground/audio-samples/noisy-speech-48k.wav` (LibriVox speech, public domain). `noisy-speech-heavy.wav` adds more synthetic noise. `noisy-speech-hum.wav` adds a 100 Hz hum.
- **Upload** accepts an audio file the browser can decode.
- **Microphone** draws the Playground before-and-after spectrograms live. Record saves both, aligned by the model latency.
- After a file or a recording, **Play original** and **Play cleaned** play those buffers. The cleaned result can be downloaded as a WAV.
- While a session is running, the page shows latency, hop load, Tract wasm memory, and the other session stats.

The page lists every noise-suppression model in `sdk/pulsefx-audio/models.json` and calls `PulseFX.create(stream, {audio: {model}})`. The default is DeepFilterNet3 (`dfn3-48k`).
