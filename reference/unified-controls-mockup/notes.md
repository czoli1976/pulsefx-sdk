# Unified controls mockup — notes

This is a mockup only. The live prototype (`/workspace/fx-demo3/prototype`) was not edited.

## What changes against the current UI

1. **Camera / source stays at the top**, with the source picker, capture-size chips, and Start/Stop. Audio input, sample clip, and Start audio / A/B move up into this source block, because they are sources, not effect options.

2. **Every effect uses the same block:** a header (effect name + status pill), an Off chip followed by its option chips, then the settings for the selected option.

3. **Background gains an Off chip.** Off means segmentation and compositing are not applied. Today the page always has Blur / Solid colour / Media, plus a separate “Effects on” bypass that still lets the SDK run. That global toggle is removed in this mockup; each effect has its own Off.

4. **The segmentation model list sits under the Background options** (only when Background is not Off), as a custom listbox. Runtime toggles (fp16, shared GPU device, cooperative matrices) stay under it, with the existing blur / colour / media settings.

5. **Noise suppression uses family chips** — Off, FastEnhancer, DPDFNet, DFN3, GTCRN, Other — and the model dropdown sits under the chosen family.
   - **Alternative considered:** Light / Balanced / Strong presets that map to a recommended model, with the full list as an advanced picker.
   - Families are the primary grouping here because these models differ by sample rate and architecture, not just “strength”.

6. **Voice gate (VAD) and Props use the same block style**, so the panel stays visually consistent. Logo overlay also follows Off | On. Provider stays a plain footer section; it is not an effect.

7. **Every model in the list has a status pill**, including the Face landmarker (used for props). Today the landmarker is a bare `<select>` in the Props section, with no pill. During a switch, the outgoing model stays **live** until the new model’s first mask; the incoming model is **loading**.

8. **The model picker is a custom listbox**, not a native `<select>`. Native `<select>` / `<option>` cannot host pills. This is called out on the open list in Frame D.

9. **Closed model rows are label + dropdown + pill**, the same placement as today’s `#mState` beside the `<select>`. The selected-state pill sits *beside* the control, not inside it, so a long name such as “FastEnhancer Tiny 48 kHz” cannot be covered by the pill. This applies to the noise-suppression, segmentation, and landmarker pickers. Pills on *items* inside an open list stay on each row.

10. **The single `#mState` pill** beside today’s `<select>` (idle / downloading / preparing / switching / ready) is replaced by the effect-header pill plus per-model pills. In the live UI, green “ready” means “the active model is up”. In this mockup that state is named **live**, and **ready** means cached and not inferring.

## Pill state definitions

Colours: **loading** blue, **ready** muted grey, **running** amber, **live** red. Ready has no fill; live has a red fill, so the two cannot be confused.

| State | Meaning |
|---|---|
| **loading** | Weights are downloading, or the worker is initialising this model. |
| **ready** | Cached in the browser and available, not currently inferring. |
| **running** | This model is inferring, but it is not what is on the published output track. Used here for the Face landmarker while props are on, and for a warming model that has not been swapped in yet. |
| **live** | This model’s output is on the published track (the active segmentation or noise-suppression model). The pill is **red** (same family as the page’s LIVE badge), so it stays distinct from muted grey **ready**. |

Effect-header pills use the same vocabulary at effect level: **off**, **switching** (a model change is in flight; the outgoing model remains live), and **live**.

A model that has never been downloaded is not shown as a fifth state in these frames. It could stay unlabelled, or reuse **ready** to mean “available to load”; that choice is still open.

## Frames

- **A** — Everything on, live: Blur + MODNet, FastEnhancer Tiny, voice gate, and a prop.
- **B** — Background Off, noise suppression on. The model list and background settings are hidden. (The opposite — NS Off, background still running — is the same pattern with the NS Off chip; not given its own frame.)
- **C** — Mid-switch, list closed: PP-HumanSegV2 is loading; MODNet stays live on the output.
- **D** — The same mid-switch with the list open, showing all four pill states, including the Landmarker.

No real performance numbers are shown. Any figures are labelled “example”.
