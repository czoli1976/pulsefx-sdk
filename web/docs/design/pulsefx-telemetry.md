# PulseFX SDK logging and telemetry design

**Status:** design only. No SDK code changes in this document. Anything not already in the tree is marked **proposed**.

**Sources:** the SDK tree as of 30 November 2026 (Europe/London). Package names below follow the 1.0.0 layout (`pulsefx-core`, `pulsefx-audio`, `pulsefx-video`, `pulsefx-compositor`). This is a design note, not a shipped package.

**Scope of data (this draft):** only the `getStats()` (and equivalent `stats` / `stats()`) surfaces that exist today. What the SDK should *log* as events is left for later.

---

## 1. Goals

- Keep **logging** in `pulsefx-core`. Do not create an `fx-logging` package. The existing logger already has a record shape and a pluggable sink.
- Add an optional package, **`pulsefx-telemetry`**, that samples those existing stats APIs, aggregates and batches them, and sends them only to a destination the app provides.
- Off by default. Never phone home. The package loads only if the app imports it.
- Support optional exporter adapters for **OpenTelemetry (OTLP/HTTP)**, **Datadog**, and **Sentry**. Each adapter is a separate import so none is bundled unless the app asks for it. The app supplies keys, DSNs, and endpoints. The SDK never ships client tokens or API keys.
- Leave privacy, performance, workers/worklets, a versioned schema, the inspector, tests, and a phased plan specified enough to implement later without inventing a new metrics surface.

## 2. Non-goals (this draft)

- No new stats fields, no new `getStats()` objects, and no redesign of the modules that already produce stats.
- No detailed logging taxonomy, no catalogue of log events, and no requirement that modules start emitting structured events. See [§4](#4-logging-stays-in-pulsefx-core).
- No traces or error issues derived from operations that are not already represented in today's stats snapshots. Traces can be added when "what to log" is defined.
- No default destination, no first-party collector, and no analytics account owned by the SDK.
- The five SDK folders are not npm packages yet. `pulsefx-telemetry` is specified as if it will be a sixth package; wiring it into a monorepo publish is later work.

---

## 3. What exists today

Logging already lives in `pulsefx-core/logger.mjs` and is re-exported from `pulsefx-video`. Default level is `warn`. Default sink is `consoleSink`. Sinks are pluggable via `addLogSink` / `removeLogSink`. `createVideoEffects({logLevel})` calls `setLogLevel`. `pulsefx-audio` does not use this logger today. `load-wasm.mjs` takes its own `(level, message) => void` callback and defaults to `console.*`, not `createLogger`.

Stats already exist as pull APIs. The live facades are:

- `createVideoEffects(...).getStats()` in `pulsefx-video/video-effects.mjs`
- `createAudioEffects(...).getStats()` in `pulsefx-audio/index.mjs`, which wraps `AudioPipeline.stats()` plus worklet/execution fields

Other stats getters exist on helpers that are not (today) folded into those facades:

- `createPipeline(...).getStats()` in `pulsefx-compositor/pipeline.mjs`
- `createBackendPicker(...).getStats()` in `pulsefx-core/backend-picker.mjs`
- the `stats` getter on the compositor present helper in `pulsefx-compositor/present.mjs`

The prototype inspector (`pulsefx-core/inspector.mjs`) is a local view of camera / inference / composite / output series the page already has. It does not call `getStats()` itself.

`pulsefx-audio`'s worker already posts a stats snapshot to the page every 100 ms (`pulsefx-audio/pulsefx-audio-worker.mjs`, `setInterval(sendStats, 100)`). The worklet posts a summary about every 0.25 s of audio time (`pulsefx-audio/pulsefx-audio-worklet.js`). Those paths are internal. `pulsefx-telemetry` must not add work on the audio thread; it should read the main-thread `getStats()` copy.

Some names appear in `sdk/README.md` but are **not** on the current objects: `getStats().audio.deadlineMisses`, `getStats().audio.resample`, and `getStats().sync`. They are documentation or planned API, not catalogue entries.

---

## 4. Logging (stays in pulsefx-core)

### 4.1 Current record shape and sink hook

This is already implemented. Do not change it in order to ship telemetry.

`createLogger(scope)` returns `{debug, info, warn, error, log}` (`pulsefx-core/logger.mjs` lines 42–55). An enabled call builds a frozen entry (`logger.mjs` lines 35–39):

| Field | Type | Notes |
|---|---|---|
| `time` | number | `Date.now()` (ms since epoch) |
| `level` | `'debug' \| 'info' \| 'warn' \| 'error'` | `silent` is a threshold, not a level a call may use |
| `scope` | string | logger name, e.g. `'pulsefx-video'` |
| `message` | string | coerced with `String(message)` |
| `data` | any, optional | omitted when the caller passes no data |

Levels and the default (`logger.mjs` lines 5–8, 19–25):

```
LOG_LEVELS = debug < info < warn < error < silent
DEFAULT_LOG_LEVEL = 'warn'
```

Sink API (`logger.mjs` lines 11–33, 35–39):

- `consoleSink` is installed by default. It writes `[fx:${scope}] ${message}` (and `data` if present) to `console.debug` / `info` / `warn` / `error`.
- `addLogSink(fn)` registers a function `entry => void` and returns an unregister function. `removeLogSink(consoleSink)` silences the console.
- A throw in one sink is swallowed so logging never breaks the caller (`logger.mjs` line 38; covered by `logger.test.mjs`).

That sink hook is the extension point. An app, or later `pulsefx-telemetry`, can already attach a sink without a new package.

**Proposed, only if needed later:** a shared redaction helper used by both the console path and any telemetry sink (URLs stripped of query tokens, no track IDs, no data URLs). Not required to start sampling `getStats()`.

### 4.2 What to log: to be defined later

Which SDK operations should emit log events, the event names, the fields, and how those events map to Datadog / Sentry / OpenTelemetry logs and traces, is **not** part of this draft. Current `createLogger` calls stay as unstructured `scope` + `message` + optional `data`. Do not add a logging taxonomy, a required `event` field, or new operational events in order to implement `pulsefx-telemetry`.

---

## 5. `pulsefx-telemetry` (proposed)

A new optional package. `pulsefx-core`, `pulsefx-video`, and `pulsefx-audio` do not import it. Apps that want telemetry import it explicitly, pass the live effects objects (or any object with `getStats()`), and pass a destination.

### 5.1 Shape of the API (proposed)

```js
import { startTelemetry } from 'fx-telemetry';

const tel = startTelemetry({
  sources: { video: fx, audio, compositor: pipeline, backends: picker },
  intervalMs: 5000,          // design choice; see §8
  exporter,                  // one of the adapters, or a callback
  // optional:
  include,                   // allowlist of catalogue paths
  consent: true,             // app-owned; default false → no export
});
// tel.stop()
```

- Telemetry does nothing until `startTelemetry` is called **and** `consent` is true (or the app has already obtained consent and passes `consent: true`).
- Missing sources are skipped. Audio-only or video-only apps are valid.
- `stop()` ends the timer, flushes one last batch, and releases references to the sources.
- There is no implicit `fetch` to a vendor. If the app passes neither an exporter nor a callback, `startTelemetry` throws.

### 5.2 Destination: callback, endpoint, or vendor adapter

In order of involvement:

1. **Callback** (always available, no extra package entry): `exporter: { export(batch) { ... } }`. The app owns the wire.
2. **App HTTP endpoint** (proposed helper in the same main module): `createHttpExporter({ url, headers, headersProvider })`. Headers come from the app at start or from `headersProvider()` at flush time. No baked-in URL.
3. **Vendor adapters**, each a **separate entry point** so a bundler that tree-shakes unused entries never includes the vendor SDK:
   - `fx-telemetry/exporters/otlp-http`
   - `fx-telemetry/exporters/datadog`
   - `fx-telemetry/exporters/sentry`

Vendor SDKs are **peer dependencies** the app installs. Adapters wrap them; they do not vendor a copy, and they do not initialize a vendor client with a key shipped in this SDK.

### 5.3 Sampling, aggregation, batching (proposed)

On each interval, on the **main thread** only:

1. Call `getStats()` (or the equivalent getter) on each provided source.
2. Project the snapshot through the catalogue allowlist and the privacy drops in [§6](#6-privacy) and [§7](#7-metrics-catalogue-current-stats).
3. Keep a short rolling window per numeric series (last / min / max / mean, and for timings that already carry `median` / `p95` / `max` / `n`, pass those through). Do not invent percentiles the source did not compute.
4. Append one `sample` record to a batch. Flush when the batch reaches a count limit, a time limit, or the page goes hidden (`visibilitychange` / `pagehide`), using `fetch` with `keepalive` or `sendBeacon` when the exporter talks HTTP.

Design-choice defaults (not measured): `intervalMs = 5000`, `flushIntervalMs = 15000`, `maxBatch = 8`. The audio worker's 100 ms snapshot rate is independent and must not be increased for telemetry.

---

## 6. Privacy

Stance, to remain true after implementation:

- **Off by default. No phone-home.** No default URL, project, or organization.
- **No audio samples, no video frames, no bitmaps, no masks, no spectrograms, no landmarks, no ImageBitmap / VideoFrame / canvas pixels.**
- **No PII.** No user names, emails, IP addresses, device IDs, or stable user identifiers generated by this package. If a vendor SDK adds those by default (Sentry IP, Datadog geoIP), the adapter must not turn those features on; the app can configure its own client.
- **Consent is the app's job.** `pulsefx-telemetry` exports only when the app says so. It does not show a consent banner.
- **Do not send high-resolution speech-activity traces.** Several current stats fields track whether someone is speaking, in near real time. They stay on `getStats()` for the app and the inspector; they are **omitted from the default export allowlist** (the app may opt back in explicitly):

  | Path | Why it is omitted by default |
  |---|---|
  | `audio.vad.history`, `audio.vad.shadow.history` | per-chunk probability / speech flags (`pipeline.mjs` lines 353–354, 419–420) |
  | `audio.vad.probability`, `audio.vad.shadow.probability` | instantaneous VAD score |
  | `audio.levels` | per-block input/output dBFS (`pipeline.mjs` line 421) |
  | `video.props.audio.level`, `video.props.audio.db` | live envelope for audio-reactive props (`video-effects.mjs` lines 174–175) |
  | `video.props.face.presence`, `.rmsPx`, `.motionSpeed`, `.motionAngular` | face-tracker geometry / presence (`face-tracker.mjs` line 15) |
  | `audio.vad.detector` when it is an Energy VAD `report()` | includes `floorDb` / `frameDb` / `voiced` (`engines.mjs` line 228) |

  Aggregates that do not replay the conversation, and that stay in the default set: `audio.vad.speechRatio`, `audio.vad.suppressionDuty`, `audio.vad.onsets`, `audio.vad.state`, `audio.vad.enabled`, `video.props.audio.following`, `video.props.audio.sends`, `video.props.face.runs` and the face timing fields.

- Session Replay, RUM Session Replay, and similar page recordings are **out of scope** for these adapters. The adapters must not set `sessionReplaySampleRate` (Datadog) or add `replayIntegration()` (Sentry). The app may enable those on its own client; `pulsefx-telemetry` must not.

---

## 7. Metrics catalogue (current stats)

Built only from stats objects that exist today. "Export?" is the **proposed default allowlist** for telemetry, not a change to `getStats()`.

Timing summaries produced by `RollingStat.summary()` (`pulsefx-audio/pipeline.mjs` lines 55–62) are `{last, median, p95, max, n}` or `null`. `DelayStat.summary()` (`pulsefx-core/av-sync.mjs` lines 25–28) is `{n, last, mean, min, max}`.

### 7.1 `pulsefx-video`: `createVideoEffects().getStats()`

Defined at `pulsefx-video/video-effects.mjs` line 463, assembled from `fresh()` (line 155), overlay (line 156, updated at line 212), `propStats()` (lines 174–175), and `delayStat` (lines 180–181, 463).

| Path | Meaning | Export? |
|---|---|---|
| `sent` | camera frames handed to the worker (line 358) | yes |
| `drops` | worker reported a dropped frame (line 358) | yes |
| `mask` | last mask / inference time, ms (line 215) | yes |
| `compositeMs` | last composite time, ms (line 214) | yes |
| `outputFrames` | composited frames that advanced the output (line 214) | yes |
| `gpuFrames` | from the worker reply (line 358) | yes |
| `liveSince` | `performance.now()` when the current stats window started (line 155); reset on visibility or model swap (lines 182–184, 446) | yes (as a duration) |
| `backgroundFrames` / `backgroundDrops` | video-background pump (line 262 and the drop path near line 251) | yes |
| `overlay.enabled`, `.blend`, `.width`, `.height`, `.encodeMs`, `.gpuMs` | overlay pass (line 156, 212) | yes, except blend/size if an app considers them content; default yes for timings and enabled |
| `delay.n`, `.last`, `.mean`, `.min`, `.max`, `.basis` | capture → output age, ms; basis is `'captureTime'` or `'frame-callback'` (lines 176–181, 461–463) | yes |
| `props.enabled`, `.count`, `.drawCalls`, `.encodeMs`, `.gpuMs`, `.tracked`, `.flame` | from `propStats()` plus worker `message.props` / prop-pass return (`prop-pass.mjs` lines 189–226) | yes; `flame` only as a mode/flag, no waveform |
| `props.faceModel`, `.faceLandmarker` | which face models are configured (line 175) | yes (ids, not weights) |
| `props.audio.following`, `.source`, `.sends` | whether a level follower is attached (lines 174–175) | following / sends yes; `source` only if it is a tag such as `'output'`, never a track id |
| `props.audio.level`, `.db` | live level | **no** (default) |
| `props.face.*` | see §7.2 | (see below) |

The JSDoc on line 461 lists a slightly older subset; the object returned on line 463 is the source of truth.

### 7.2 Face tracker (nested under `getStats().props.face`)

`pulsefx-video/face-tracker.mjs` line 15, copied in `propStats()` at `video-effects.mjs` line 175 when a tracker exists.

| Path | Export? |
|---|---|
| `runs`, `skippedBusy`, `skippedRate`, `detectorRuns`, `tracked`, `every`, `moving` | yes |
| `lastMs`, `detectorMs`, `landmarkerMs`, `poseMs`, `prepMs`, `loadMs`, `lastAt`, `error` | yes (timings and error string; error text must be redacted if it ever contains a URL query) |
| `presence`, `rmsPx`, `motionSpeed`, `motionAngular` | **no** (default) |

### 7.3 `pulsefx-audio`: `createAudioEffects().getStats()`

Public wrapper: `pulsefx-audio/index.mjs` lines 134–144. Inner snapshot: `AudioPipeline.stats()` at `pipeline.mjs` lines 402–424, plus `memoryBytes` and `execution` from the worker (`pulsefx-audio-worker.mjs` lines 186–192) and worklet fields from `api._worklet`.

| Path | Meaning | Export? |
|---|---|---|
| `audio.sampleRate`, `audio.samples` | stream rate and sample counter | yes |
| `audio.memoryBytes` | Tract wasm memories (`pulsefx-audio-worker.mjs` line 188) | yes |
| `audio.latency.algorithmicMs`, `.samples`, `.mode`, `.switching`, `.switches`, `.lastSwitch` | from the pipeline (lines 407–408) | yes |
| `audio.latency.bufferMs`, `.bufferTargetMs`, `.extraMs`, `.totalMs` | filled in by the wrapper (index.mjs lines 137–143) | yes |
| `audio.latency.underrunSamples`, `.underrunQuanta` | from the worklet (index.mjs lines 142–143; worklet lines 193, 199) | yes |
| `audio.latency.buffer` | jitter `snapshot()` (`jitter.mjs` `snapshot()`: `adaptive`, `samples`, `ms`, `minMs`, `maxMs`, `grows`, `shrinks`, `lateQuanta`, `lateSamples`, `backoff`, `floorSamples`, `lastChange`) | yes |
| `audio.latency.note` | descriptive string | no need to export every time; omit |
| `audio.model.id`, `.rate`, `.hopMs`, `.running`, `.framesRun`, `.framesSkipped`, `.skipReason`, `.replays`, `.replayFrames`, `.errors`, `.lastError`, `.nativeAttenLim` | `pipeline.mjs` lines 409–412 | yes |
| `audio.model.frameMs`, `.inferenceMs`, `.replayMs` | `RollingStat.summary()` | yes |
| `audio.model.report` | engine `report?.()` if present | only non-audio numeric/config fields; skip if it would include samples |
| `audio.vad.engine`, `.enabled`, `.mode`, `.gateMode`, `.state`, `.onsets`, `.errors`, `.speechRatio`, `.suppressionDuty`, `.chunkMs`, `.msPerChunk`, `.lastTransition`, `.adaptive` (thresholds only) | lines 413–420 | yes |
| `audio.vad.probability`, `.history`, `.shadow.history`, `.shadow.probability` | | **no** (default) |
| `audio.vad.detector` | `vad.report?.()` | Energy VAD report omitted by default (§6); otherwise ids/config only |
| `audio.levels` | `{input, output}` dBFS | **no** (default) |
| `audio.blockMs` | `RollingStat.summary()` of pipeline block time (line 422) | yes |
| `audio.missingWet` | count | yes |
| `audio.settings` | pipeline + VAD options | static config; export once or as resource attributes, not every sample |
| `audio.execution` | requested / effective / phase / reason / fallbacks / override, plus worklet `inlineInfo()` (`pulsefx-audio-worklet.js` lines 71–75: `phase`, `id`, `reason`, `fallbacks`, `loads`, `loadMs`, `timer`, `budgetMs`, `procMs`, `lateQuanta`, `hardLate`, `latencySamples`, `weight`) | yes; drop `inlineStats` as the wrapper already does (index.mjs line 141) |
| `audio.worklet` | last worklet message (underruns, buffer samples, delays, `execution`) | yes, same fields as above; no sample buffers |

### 7.4 `pulsefx-compositor`: `createPipeline().getStats()`

`pulsefx-compositor/pipeline.mjs` lines 64–75. Used by compositor tests and `sdk/demo/main.js`. Not currently merged into `createVideoEffects().getStats()`.

| Path | Export? |
|---|---|
| `backgroundBlur.requested`, `.effectiveSigma`, `.clamped`, `.scale`, `.radius`, `.built` | yes |

### 7.5 `pulsefx-core`: `createBackendPicker().getStats()`

`pulsefx-core/backend-picker.mjs` lines 45–47. Returns `{backends}` where each side is `{requested, resolved, fallbackReason}` (see `resolveInference` / `resolveCompositor`, lines 59–95). Also used from the demo helper, not from the live `pulsefx-video` facade.

| Path | Export? |
|---|---|
| `backends.inference.requested`, `.resolved`, `.fallbackReason` | yes |
| `backends.compositor.requested`, `.resolved`, `.fallbackReason` | yes |

`subgroupMatrixStatus()` in `fx-inference/subgroup-matrices.mjs` is a separate helper, not a `getStats()` field today, so it is not in this catalogue. `COMPATIBILITY.md` mentions it beside `getStats()`; that has not been wired.

### 7.6 Compositor present helper: `stats` getter

`pulsefx-compositor/present.mjs` lines 153–164: `{rawFramesPresented, switchGapFrames, outputs, drops, built, effectsEnabled, active, cover, compiledDuringPresent}`. This is `get stats()`, not `getStats()`. Include it if the app passes that object as a source; all of these fields are exportable (no media).

---

## 8. Versioned schema (proposed)

Each flushed batch is a JSON document (or an equivalent OTLP resource / metric set) with a monotonic schema id:

```json
{
  "schemaVersion": 1,
  "sentAt": 1732968000000,
  "intervalMs": 5000,
  "samples": [
    {
      "t": 1732967995000,
      "video": { "...filtered getStats()..." },
      "audio": { "...filtered getStats().audio..." },
      "compositor": { "...optional..." },
      "backends": { "...optional..." }
    }
  ]
}
```

- `schemaVersion` increments when a field is removed or changes meaning. Adding an optional field does not require a bump.
- Apps may attach their own `service`, `env`, and SDK `buildInfo()` as resource attributes. `pulsefx-telemetry` does not invent a device id.
- Unknown sources are ignored. Exporters must tolerate missing branches (audio-only, video-only).

---

## 9. Performance budget (estimates, not measured)

Nothing in this section is a benchmark. Figures are design budgets.

- Sample only on the main thread, on a timer, never in `process()` of the worklet and never in the audio worker's per-block path.
- Budget for one sample (all `getStats()` calls, filter, append): **under 1 ms** of main-thread time. If a future profile exceeds that, raise `intervalMs` or copy less.
- Do not allocate on the audio thread. Do not `postMessage` new stats channels for telemetry; reuse the snapshots the page already has.
- A filtered snapshot is expected to be on the order of **a few kilobytes**. Batch so HTTP payloads stay well under vendor limits (see §11). If a 413 appears, shrink the batch; do not guess a new limit.
- One in-flight export at a time. If a flush is late, drop the oldest unsent batch rather than queue without bound.
- Hidden tabs: the existing video path already resets counters on visibility (`video-effects.mjs` lines 183–184). Telemetry should flush then pause, not keep timers aggressive in the background.

---

## 10. Workers and the AudioWorklet

- **Worklet: never block, never allocate for telemetry, never call `getStats()` or `fetch`.** `pulsefx-audio-worklet.js` already records underruns and, about every 0.25 s of `currentTime` (lines 196–202), posts a summary and, if an inline pipeline exists, `pipe.stats()` to the worker. That is enough. `pulsefx-telemetry` must not add a second timer inside `process()`.
- **Audio worker:** `sendStats` every 100 ms is already there for the page and `getStats()`. Do not shorten that interval for export. Telemetry downsamples on the main thread.
- **Video / face workers:** they already send composite, mask, and prop timings to the page, which `getStats()` mirrors. No extra worker messages for telemetry.
- **Logging from workers:** today, the video worker can post `{log: {level, message, data}}` which `video-effects.mjs` line 199 forwards to `createLogger('pulsefx-video')`. That remains a log-sink concern, not a telemetry metric.

---

## 11. Relation to the inspector

`pulsefx-core/inspector.mjs` builds a local panel (`inspectorView`, lines 82–127) from series the **page** already keeps: camera times, mask latencies, composite times, output times, drop counts, estimated texture bytes. It is not an exporter and it does not depend on `pulsefx-telemetry`.

Rules:

- The inspector stays in `pulsefx-core` and keeps working with no telemetry package present.
- Telemetry does not render UI and does not require the inspector.
- Both may read the same `getStats()` objects when the page has them. They must not share a write path or reset each other's windows, except the visibility reset already in `video-effects.mjs`.
- Sparkline point series in the inspector (raw arrays of times) are for the screen, not for export.

---

## 12. Exporters

### 12.1 Common interface (proposed)

```js
// proposed
exporter.export(batch) → Promise<void> | void
exporter.flush?.() → Promise<void>
exporter.shutdown?.() → Promise<void>
```

`batch` is a schema-versioned object from §8. Adapters map it to vendor types. They must not mutate the batch. Failures are logged through the existing `createLogger('fx-telemetry')` sink (once that logger exists) and must not throw into the media path.

Each vendor entry is a separate module. Peer-dependency SDK names below are the official package names from the vendors' current public docs, fetched for this design. They will move; implementers should re-check the cited pages.

**Credentials:** the app supplies every token, DSN, site, and endpoint. Never hardcode them. Never ship a client token, API key, or DSN inside the SDK or a demo build. Prefer a `headersProvider` / already-initialised vendor client so secrets are not copied into adapter source.

### 12.2 What goes where (this draft)

Because this draft only exports **current stats snapshots**:

| Signal | Used now? | Content |
|---|---|---|
| **Metrics** | yes | numeric catalogue fields (counters, gauges, timing summaries) |
| **Logs / documents** | optional | one structured record per sample or per batch, for backends that query attributes more easily than custom metrics (especially Datadog browser logs) |
| **Traces / spans** | not in this draft | no operation events are defined yet; do not synthesise spans from a periodic `getStats()` poll |
| **Errors / issues** | not in this draft | `lastError` and error **counts** travel as metric/log attributes; creating Sentry issues or Datadog Error Tracking events from those strings waits for "what to log" |

### 12.3 OpenTelemetry — OTLP/HTTP

**Cite:**

- OTLP/HTTP URL construction: [OpenTelemetry Protocol Exporter](https://opentelemetry.io/docs/specs/otel/protocol/exporter/). A base `OTEL_EXPORTER_OTLP_ENDPOINT` (default HTTP `http://localhost:4318`) gets signal paths `v1/traces`, `v1/metrics`, `v1/logs`. A per-signal endpoint is used as-is.
- SDK env defaults: [OTLP Exporter Configuration](https://opentelemetry.io/docs/languages/sdk-configuration/otlp-exporter/).
- JavaScript packages and usage: [Exporters (JS)](https://opentelemetry.io/docs/languages/js/exporters/). Official packages include `@opentelemetry/exporter-metrics-otlp-http`, `@opentelemetry/exporter-trace-otlp-http`, and (HTTP/protobuf variants) `@opentelemetry/exporter-metrics-otlp-proto` / `@opentelemetry/exporter-trace-otlp-proto`. Logs: `@opentelemetry/exporter-logs-otlp-http`, documented at the [exporter-logs-otlp-http API](https://open-telemetry.github.io/opentelemetry-js/modules/_opentelemetry_exporter-logs-otlp-http.html). Metrics SDK: `@opentelemetry/sdk-metrics` (`MeterProvider`, `PeriodicExportingMetricReader`). The HTTP metrics exporter's default URL is `http://localhost:4318/v1/metrics`; the web exporter expects the path to end in `/v1/metrics`. The logs exporter default is `http://localhost:4318/v1/logs`.

**Adapter (proposed):** `createOtlpHttpExporter({ url, headers, headersProvider, signals? })` from `fx-telemetry/exporters/otlp-http`. In the browser, use OTLP/HTTP (JSON or protobuf), not gRPC. The app sets `url` to its Collector, a local Agent, or another OTLP endpoint. There is no default export to a public vendor.

**Field mapping (stats → OTLP metrics).** Instrument scope name `pulsefx-telemetry`, schema version as an attribute `fx.schema_version=1`. Metric names are proposed; they follow the catalogue paths. All are gauges of the last sample unless noted. Timing summaries export the subfields the source already computed.

| Catalogue path | Proposed metric | Type | Attributes |
|---|---|---|---|
| `video.sent`, `.drops`, `.outputFrames`, `.gpuFrames`, `.backgroundFrames`, `.backgroundDrops` | `fx.video.sent` (etc.) | gauge (absolute counters as reported) | |
| `video.mask`, `video.compositeMs` | `fx.video.mask_ms`, `fx.video.composite_ms` | gauge | |
| `video.delay.{last,mean,min,max}` | `fx.video.delay_ms` | gauge, `summary=last\|mean\|min\|max` | `basis` |
| `video.overlay.encodeMs`, `.gpuMs` | `fx.video.overlay.encode_ms` / `.gpu_ms` | gauge | |
| `video.props.count`, `.drawCalls`, `.encodeMs`, `.gpuMs` | `fx.video.props.*` | gauge | `face_landmarker` |
| `video.props.face.{runs,skippedBusy,skippedRate,detectorRuns,lastMs,...Ms,loadMs}` | `fx.video.face.*` | gauge | `tracked` |
| `audio.memoryBytes` | `fx.audio.memory_bytes` | gauge | |
| `audio.latency.{algorithmicMs,bufferMs,bufferTargetMs,extraMs,totalMs}` | `fx.audio.latency_ms` | gauge, `kind=algorithmic\|buffer\|...` | `mode` |
| `audio.latency.underrunSamples`, `.underrunQuanta` | `fx.audio.underrun.samples` / `.quanta` | gauge | |
| `audio.latency.buffer.{grows,shrinks,lateQuanta,lateSamples,ms,backoff}` | `fx.audio.jitter.*` | gauge | |
| `audio.model.framesRun`, `.framesSkipped`, `.errors`, `.replays` | `fx.audio.model.frames_run` (etc.) | gauge | `model_id`, `rate` |
| `audio.model.inferenceMs.{median,p95,max,last}` | `fx.audio.model.inference_ms` | gauge, `stat=median\|p95\|max\|last` | `model_id` |
| same pattern for `frameMs`, `replayMs`, `blockMs`, `vad.msPerChunk` | `fx.audio.model.frame_ms`, `fx.audio.block_ms`, `fx.audio.vad.chunk_ms` | gauge | |
| `audio.vad.speechRatio`, `.suppressionDuty`, `.onsets`, `.errors` | `fx.audio.vad.speech_ratio` (etc.) | gauge | `engine`, `state` |
| `audio.execution.fallbacks`, `lateQuanta`, `hardLate`, `procMs.*`, `loadMs` | `fx.audio.execution.*` | gauge | `phase`, `effective`, `id` |
| `audio.missingWet` | `fx.audio.missing_wet` | gauge | |
| `compositor.backgroundBlur.effectiveSigma`, `.radius`, `.built` | `fx.compositor.blur.*` | gauge | `clamped` |
| `backends.*.resolved` | (resource / attribute, not a rate) | attribute `fx.backend.inference`, `fx.backend.compositor` | |
| present helper counters | `fx.compositor.present.*` | gauge | |

Optional OTLP logs: one `LogRecord` per sample with the filtered snapshot as attributes, `severityNumber=INFO`, body `fx.stats`. Traces: unused in this draft.

**Rate limits (proposed, design choice):** export metrics at `intervalMs` (default 5 s) via the reader, or attach a reader interval of 15 s and update gauges on each sample. Stay under any Collector or intake payload limit by flushing small batches. Datadog's documented OTLP intake caps (only relevant if the app points OTLP **at Datadog** through their own Collector/Agent) are 5.1 MiB uncompressed for metrics and logs and 15 MiB for traces ([Datadog OTLP Intake Endpoint](https://docs.datadoghq.com/opentelemetry/setup/otlp_ingest.md)).

### 12.4 Datadog

Two supported paths. The adapter must pick one **explicitly**; it must not silently send API keys from a browser page.

#### Path A — Browser Logs / RUM SDKs (recommended from a web app)

**Cite:**

- Browser Logs: [Browser Log Collection](https://docs.datadoghq.com/logs/log_collection/javascript/). Package `@datadog/browser-logs`, `import { datadogLogs } from '@datadog/browser-logs'`. Init requires a **client token** and a `site`. Datadog's docs state that **API keys cannot be used** to configure the browser logs SDK because they would be exposed in client-side JavaScript; a client token is required. Logger methods: `datadogLogs.logger.debug | info | warn | error` and `datadogLogs.logger.log(...)`.
- RUM (optional): [RUM Browser Monitoring](https://docs.datadoghq.com/real_user_monitoring/browser/) and `@datadog/browser-rum`, `datadogRum.init({ applicationId, clientToken, site })` as in the [v7 SDK typings](https://datadoghq.dev/browser-sdk/modules/_datadog_browser-rum.html). Custom actions: [`datadogRum.addAction(name, context)`](https://docs.datadoghq.com/real_user_monitoring/guide/send-rum-custom-actions.md).
- `site` values: [Getting Started with Datadog Sites](https://docs.datadoghq.com/getting_started/site.md) (`datadoghq.com`, `us3.datadoghq.com`, `us5.datadoghq.com`, `datadoghq.eu`, `ddog-gov.com`, `us2.ddog-gov.com`, `ap1.datadoghq.com`, `ap2.datadoghq.com`, `uk1.datadoghq.com`).
- Browser intake hosts (SDK traffic over TLS 443): [RUM & Session Replay — supported endpoints](https://docs.datadoghq.com/real_user_monitoring.md), e.g. US1 `https://browser-intake-datadoghq.com`, EU1 `https://browser-intake-datadoghq.eu`. Troubleshooting notes that the RUM SDK posts to `api/v2/rum` on that intake ([Troubleshooting](https://docs.datadoghq.com/client_sdks/troubleshooting.md)). The adapter should let the official SDK choose the URL from `site`; do not hardcode intake URLs.

**Adapter (proposed):** `createDatadogExporter({ client, logs, rum, clientToken, site, applicationId, service, env })` from `fx-telemetry/exporters/datadog`.

- Prefer an **already initialised** `datadogLogs` / `datadogRum` instance the app created (`client` / `logs` / `rum`). If the adapter is asked to call `init` itself, the app must pass `clientToken` and `site` (and `applicationId` for RUM). The adapter never default-inits with a built-in token.
- Do not enable Session Replay.
- Do not pass Datadog **API keys** into this browser path.

**Field mapping:**

| Stats | Datadog |
|---|---|
| Each sample (filtered snapshot) | `datadogLogs.logger.info('fx.stats', { ...flat or nested numeric/config fields, fx_schema_version: 1 })` |
| Optional, low rate (e.g. once per flush) | `datadogRum.addAction('fx.stats', { same numeric context })` so measures can be created in the RUM Explorer, as Datadog documents for custom actions |
| Resource-like fields (`model.id`, backends, execution.phase) | log/action attributes (`model_id`, `fx.backend.inference`, …) |
| Timing summaries | attributes `inference_ms_p95`, `delay_ms_mean`, etc. |
| Default-omitted privacy fields | not sent |

The Browser Logs SDK batches posts itself (documented as part of "optimized network usage with automatic bulk posts"). Still, default `intervalMs` stays at 5 s so a long call does not emit a document every 100 ms.

#### Path B — OTLP to a Datadog Agent or Collector (not a browser API key)

**Cite:**

- Datadog recommends a [Datadog Agent or OpenTelemetry Collector](https://docs.datadoghq.com/opentelemetry/setup/otlp_ingest.md) for production OTLP, rather than direct intake from every client.
- Agent OTLP receiver: [Set Up the Datadog Agent's OTLP Endpoint](https://docs.datadoghq.com/opentelemetry/setup/otlp_ingest_in_the_agent.md). Off by default. HTTP default port **4318**, gRPC **4317** (Agent 6.32.0 / 7.32.0+ for traces and metrics; 6.48.0 / 7.48.0+ for logs). Example: `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`. Logs ingestion on the Agent is **disabled** until explicitly enabled. Datadog warns that the supported layout is an Agent **on the same host** as the exporter, not a remote Agent.
- Direct OTLP intake (Collectors / servers, **API key** header `dd-api-key`): [OTLP Metrics Intake](https://docs.datadoghq.com/opentelemetry/setup/otlp_ingest/metrics.md), [OTLP Logs Intake](https://docs.datadoghq.com/opentelemetry/setup/otlp_ingest/logs.md). The US1 metrics example in Datadog's current docs is `https://otlp.datadoghq.com/v1/metrics` with `@opentelemetry/exporter-metrics-otlp-proto`. Other sites have their own endpoints on that page (the published HTML is site-selector specific). Direct metrics intake accepts **delta** temporality only. This path **must not** be used from browser JavaScript, because it requires `DD_API_KEY`.

**How the SDK uses Path B:** the app points the **OTLP/HTTP adapter** (§12.3) at a **local Datadog Agent** or at the app's Collector, which already holds the API key. There is no second "Datadog OTLP" module that embeds `dd-api-key`. If a server-side app (not this browser SDK's default) wants direct intake, that is their Collector configuration, not something `pulsefx-telemetry` ships.

### 12.5 Sentry

**Cite:**

- Package and init: [Sentry for Browser JavaScript](https://docs.sentry.io/platforms/javascript/?platform=browser). `npm install @sentry/browser`, `import * as Sentry from "@sentry/browser"`, `Sentry.init({ dsn: "https://<key>@o<orgId>.ingest.sentry.io/<projectId>" })`. If `dsn` is not set, the SDK sends nothing ([Options](https://docs.sentry.io/platforms/javascript/configuration/options/)).
- Metrics (current docs, "Application Metrics"): `Sentry.metrics.count`, `Sentry.metrics.gauge`, `Sentry.metrics.distribution` on the same page.
- Logs: `Sentry.logger.info` / `warn` / `error` (same setup guide). Not required for this stats-only draft.
- Breadcrumbs, `captureException`, and `startSpan` are documented ([APIs](https://docs.sentry.io/platforms/javascript/configuration/apis/), [Breadcrumbs](https://docs.sentry.io/platforms/javascript/enriching-events/breadcrumbs/?platform=browser), [startSpan](https://docs.sentry.io/platforms/javascript/tracing/instrumentation/)) but are **not used in this draft**, because they belong to a future event taxonomy, not to a periodic `getStats()` poll. Session Replay must not be enabled by this adapter.

**Adapter (proposed):** `createSentryExporter({ client, dsn, ... })` from `fx-telemetry/exporters/sentry`. Prefer an already initialised `Sentry` client the app created. If the adapter initialises, the app supplies the DSN. Never bake a DSN into the SDK.

**Field mapping:**

| Stats | Sentry |
|---|---|
| Counters (`sent`, `drops`, `framesRun`, `underrunQuanta`, `onsets`, …) | `Sentry.metrics.count('fx.video.sent', value, { attributes })` **or**, if a count-of-delta is needed, export gauges instead — prefer `Sentry.metrics.gauge` for absolute snapshot values so we do not mis-count |
| Instantaneous / summary numbers (`mask`, `compositeMs`, `delay.mean`, `inferenceMs.p95`, `latency.totalMs`, `memoryBytes`, `speechRatio`, …) | `Sentry.metrics.gauge('fx.video.delay_ms', value, { unit: 'millisecond', attributes: { stat: 'mean', basis } })` |
| Timing distributions already summarised by the source | export `median` / `p95` / `max` as separate gauges (do not invent a full histogram) |
| Model id, execution phase, backends, VAD engine | metric attributes |
| Optional | `Sentry.logger.info('fx.stats', attributes)` once per sample, same privacy filter |
| Breadcrumbs / `captureException` / `startSpan` | not in this draft |

**Rate limits (proposed):** same 5 s sample default. Sentry's `maxBreadcrumbs` default is 100 ([Options](https://docs.sentry.io/platforms/javascript/configuration/options/)); another reason not to turn each sample into a breadcrumb. Respect any project quota the app has configured (`tracesSampleRate` is irrelevant until traces exist). The adapter should not raise sample rates the app did not set.

### 12.6 Sampling and rate limits (all adapters)

| Knob | Default (design choice) | Purpose |
|---|---|---|
| `intervalMs` | 5000 | main-thread poll of `getStats()` |
| `flushIntervalMs` | 15000 | HTTP / vendor flush |
| `maxBatch` | 8 samples | keeps payloads small |
| Vendor session sample rates | leave at the app's values | do not set RUM `sessionSampleRate` or Sentry `tracesSampleRate` on the app's behalf |
| Privacy allowlist | §6 / §7 | applied before any exporter sees data |
| Backpressure | drop oldest batch if one export is in flight | never stall audio or video |

---

## 13. Tests (proposed)

No network in unit tests. Use frozen `getStats()` fixtures copied from the catalogue (video, audio with and without worklet/execution, compositor, picker, present helper).

- Filter: history arrays, levels, live VAD probability, face presence/geometry, and Energy VAD `frameDb` are dropped unless the test opts in.
- Schema: `schemaVersion` is present; unknown sources are ignored; audio-only and video-only batches validate.
- Aggregation: timing subfields (`median`, `p95`) are passed through, not recomputed incorrectly from a single last value.
- Exporter maps: one fixture → expected OTLP metric names/attributes, expected Datadog log attributes, expected `Sentry.metrics.gauge` calls. Vendor SDKs are mocked.
- Credentials: adapters throw if a browser Datadog path is given an API key field, or if OTLP headers contain `dd-api-key` when running in a documented "browser" mode. No test fixture includes a real token or DSN.
- Consent: `consent: false` (the default) never calls `export`.
- Timer: `stop()` flushes once and does not sample again.
- Worklet: a static review test or lint fixture that `pulsefx-telemetry` is not imported from `pulsefx-audio-worklet.js`.
- Existing `logger.test.mjs` stays the contract for the log record and sink hook. No new logging-taxonomy tests until that work is defined.

---

## 14. Phased plan (proposed)

1. **This document**, agreed, no code.
2. **`pulsefx-telemetry` core** (callback + optional HTTP exporter): timer, consent flag, catalogue filter, batch, `schemaVersion: 1`. Attach to the prototype page behind an explicit off-by-default switch, still no vendor SDK.
3. **Tests** for the filter and the batch schema.
4. **OTLP/HTTP adapter** as `fx-telemetry/exporters/otlp-http`, peer-depending on the official JS OTLP exporters. Verify against a local Collector or a mock `/v1/metrics`.
5. **Datadog adapter** (`exporters/datadog`) using `@datadog/browser-logs` (and optional `@datadog/browser-rum`) with an app-supplied client token. Document Path B (OTLP → Agent) as configuration of the OTLP adapter, not a second key path.
6. **Sentry adapter** (`exporters/sentry`) using `@sentry/browser` and `Sentry.metrics`, app-supplied DSN or existing client.
7. **Later:** "what to log" — event names, when to emit them, traces for model load / switch / device loss, and whether `lastError` should open issues. Until then, do not expand the adapters into breadcrumbs, spans, or Error Tracking.

---

## 15. Package layout (proposed)

```
fx-telemetry/
  index.mjs                 # startTelemetry, createHttpExporter, catalogue filter
  exporters/otlp-http.mjs   # import 'fx-telemetry/exporters/otlp-http'
  exporters/datadog.mjs     # import 'fx-telemetry/exporters/datadog'
  exporters/sentry.mjs      # import 'fx-telemetry/exporters/sentry'
```

Peer dependencies (app-installed, only if that entry is used): `@opentelemetry/sdk-metrics`, `@opentelemetry/exporter-metrics-otlp-http` (and optionally the proto and logs exporters), `@datadog/browser-logs`, `@datadog/browser-rum`, `@sentry/browser`.

`pulsefx-core` / `pulsefx-video` / `pulsefx-audio` do not depend on this package.

---

## 16. Document history

- 30 November 2026: first design. Logging hook described as it exists; event taxonomy deferred. Telemetry scoped to current `getStats()` surfaces. Exporters: callback/HTTP, OTLP/HTTP, Datadog (browser SDK or OTLP via Agent/Collector), Sentry (`Sentry.metrics`).
