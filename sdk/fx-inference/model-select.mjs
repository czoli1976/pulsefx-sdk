// Which segmenters a source offers, and which one is selected. Built on PixelLab's own functions, no edits to models.mjs:
//   modelsForSize  = models.mjs modelsFor (RVM fits every frame shape; every other model only its own shape, via frameShape)
//   selectModel    = main.js showModels(): keep the previous pick while it is still offered, else the default ('rvm'),
//                    extended with FAMILIES so a developer can ask for "mediapipe", "lp" or "rvm" and get the right variant.
//
// Families come from the model table itself, with no per-family code:
//   family(entry) = entry.family if an entry sets one, else the first dash-separated part of its id
//   (mediapipe, mediapipe-landscape -> 'mediapipe'; lp-xs ... lp-xl -> 'lp'; rvm, rvm-fp32 -> 'rvm'; modnet -> 'modnet').
//   A new entry joins a family by its id (or `family`), and a new family needs nothing else.
// A request (`model`) is an exact id or a family name. A name that is both ('mediapipe', 'rvm') is read as the family.
// A family resolves to one variant by these rules, in order, for every family alike:
//   1. Shape: only variants modelsFor(width, height) offers for this source (frameShape: square / landscape / portrait).
//      None left -> error.
//   2. Precision: when variants differ in precision (an `fp16` in their file or url), prefer the ones matching the adapter:
//      fp16 when it has shader-f16 (or it is unknown), the others when it has not. Soft: with no such variant nothing is dropped.
//   3. Size: the variant whose input is closest to the source, |ln(modelW / srcW)| + |ln(modelH / srcH)|.
//      A variant with no fixed input (RVM follows the camera) counts as an exact fit.
//   4. A tie goes to the earlier entry in the table.
// Exact ids ('lp-large', 'rvm-fp32', ...) are never remapped, and throw if not offered for the source size.
import {MODELS, modelsFor, frameShape, holdsUncertainMask, MANIFEST_DEFAULT_ID, modelUrl} from './models.mjs';

// Per-model option defaults, read from the manifest's `features` block (fx-inference/models.json).
// `hold` is PixelLab's own rule (holdsUncertainMask: every model but RVM; features.holdUncertain says the same).
// `refine` (Smooth mask edges, compositor refinedAlpha) is a DELIBERATE DEPARTURE from PixelLab, by owner decision
// (28 Nov 2026): PixelLab starts it on for every model; the manifest says "off" for both RVM entries, whose matte is
// already precise. Explicit refine: true still works for RVM ("off" = supported, starts off; "unsupported" would hide it).
export const featuresOf = entry => entry.manifest?.features ?? {};
export const refinesByDefault = entry => featuresOf(entry).maskRefinement === 'on';
export const optionDefaults = entry => ({refine: refinesByDefault(entry), hold: holdsUncertainMask(entry)});
/** Whether an option the app may set is supported for this model (a feature left out counts as supported). */
export const supports = (entry, feature) => (featuresOf(entry)[feature] ?? 'on') !== 'unsupported';

/** The manifest's default segmenter (PixelLab's default, RVM, is the entry with "default": true). */
export const DEFAULT_MODEL_ID = MANIFEST_DEFAULT_ID;

export const modelsForSize = (width, height) => modelsFor(width, height);

export const familyOf = entry => entry.family ?? entry.id.split('-')[0];
const isFp16 = entry => /fp16/.test(entry.url ?? entry.file ?? '');

/** Group entries by family, in table order: [{family, ids}]. */
export function groupFamilies(entries) {
  const groups = [];
  for (const entry of entries) {
    const family = familyOf(entry);
    (groups.find(g => g.family === family) ?? groups[groups.push({family, ids: []}) - 1]).ids.push(entry.id);
  }
  return groups;
}

/** Every family in the table. */
export const modelFamilies = () => groupFamilies(MODELS);

const distance = (entry, width, height) => (entry.width > 0 && entry.height > 0 ? Math.abs(Math.log(entry.width / width)) + Math.abs(Math.log(entry.height / height)) : 0);

/** A model whose body is f16 and has no fp32 graph. The adapter must report shader-f16. */
const needsShaderF16 = entry => entry.manifest?.precision === 'f16-body' || entry.manifest?.features?.fp16 === 'always';

function rejectWithoutShaderF16(entry, shaderF16) {
  if (shaderF16 === false && needsShaderF16(entry)) {
    throw new Error(`${entry.id} needs shader-f16, and this adapter does not have it`);
  }
}

/** Pick the variant for a source from a family's variants that already fit its shape (rules 2 to 4). Pure; works on any entries. */
export function resolveVariant(variants, {width, height, shaderF16} = {}) {
  if (!variants.length) throw new Error('resolveVariant needs at least one variant');
  const wantFp16 = shaderF16 !== false;
  const preferred = variants.filter(entry => isFp16(entry) === wantFp16);
  const pool = preferred.length ? preferred : variants;
  return pool.reduce((best, entry) => (distance(entry, width, height) < distance(best, width, height) ? entry : best));
}

/**
 * @param {{width: number, height: number, previous?: string, model?: string, shaderF16?: boolean}} input
 *   previous: the user's current pick (an id), kept while still offered (PixelLab showModels); never throws.
 *   model: what the developer asked for (id or family); throws a clear error if it cannot be served for this size.
 * @returns {{models: object[], id: string, family: string, families: {family: string, ids: string[]}[]}}
 *   models: what this source size offers; id: the resolved variant; families: the families offered with their variants for this size.
 */
export function selectModel({width, height, previous, model, shaderF16} = {}) {
  const models = modelsFor(width, height);
  const families = groupFamilies(models);
  const done = entry => ({models, id: entry.id, family: familyOf(entry), families});
  const resolve = family => resolveVariant(models.filter(entry => familyOf(entry) === family), {width, height, shaderF16});
  if (model !== undefined) {
    const shape = `${width}×${height} (${frameShape(width, height)})`;
    if (modelFamilies().some(f => f.family === model)) {
      if (!families.some(f => f.family === model)) throw new Error(`Model family "${model}" has no variant for a ${shape} source; allowed: ${models.map(entry => entry.id).join(', ')}`);
      const chosen = resolve(model);
      rejectWithoutShaderF16(chosen, shaderF16);
      return done(chosen);
    }
    const exact = MODELS.find(entry => entry.id === model);
    if (!exact) throw new Error(`Unknown model "${model}"; ids: ${MODELS.map(entry => entry.id).join(', ')}; families: ${modelFamilies().map(f => f.family).join(', ')}`);
    if (!models.some(entry => entry.id === exact.id)) throw new Error(`Model "${model}" is not offered for a ${shape} source; allowed: ${models.map(entry => entry.id).join(', ')}`);
    rejectWithoutShaderF16(exact, shaderF16);
    return done(exact);
  }
  const keep = models.find(entry => entry.id === previous);
  if (keep) return done(keep);
  // PixelLab: the default when offered (as its family, so the precision rule applies), else the first offered model.
  const fallback = models.find(entry => entry.id === DEFAULT_MODEL_ID) ?? models[0];
  return done(models.find(entry => entry.id === DEFAULT_MODEL_ID) ? resolve(familyOf(fallback)) : fallback);
}

/**
 * The models API: what the manifest offers for a source size, for a page to build its picker from (no model names in app code).
 * @returns {{camera: {width, height}, recommended: string, models: {id, family, name, quality, downloadMB, bytes, url, file, input,
 *   inputMode, precision, fits, recommended, default, features, performance}[]}}
 *   Every manifest entry is listed; `fits` says whether this source size offers it (frame shape), `recommended` marks the one
 *   selectModel picks with no previous choice. Values come straight from models.json.
 */
export function listModels({width, height, shaderF16} = {}) {
  const offered = new Set(modelsFor(width, height).map(entry => entry.id));
  const recommended = selectModel({width, height, shaderF16}).id;
  return Object.freeze({
    camera: Object.freeze({width, height}),
    recommended,
    models: Object.freeze(MODELS.map(entry => {
      const m = entry.manifest;
      return Object.freeze({
        id: entry.id, family: familyOf(entry), name: entry.name, quality: m.quality,
        downloadMB: Math.round(entry.bytes / 1e5) / 10, bytes: entry.bytes, url: modelUrl(entry), file: m.file,
        input: m.input, inputMode: m.inputMode, precision: m.precision,
        fits: offered.has(entry.id), recommended: entry.id === recommended, default: m.default === true,
        features: Object.freeze({...featuresOf(entry)}), performance: Object.freeze({...(m.performance ?? {msPerFrame: null, measuredOn: null})}),
      });
    })),
  });
}
