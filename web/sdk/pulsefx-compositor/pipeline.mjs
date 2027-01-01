/**
 * Pass list holder. Blur strength is applied here so the clamp warning is once
 * per pipeline, and getStats()/config report the effective full-resolution sigma.
 *
 * ```js
 * import { createPipeline, BLUR_SIGMA_RANGE } from '@fx-sdk/compositor';
 *
 * const pipeline = createPipeline({ warnings: true });
 * pipeline.update('backgroundBlur', { strength: 'low' });  // effective sigma 20
 * pipeline.update('backgroundBlur', { strength: 34 });     // between the presets
 * pipeline.update('backgroundBlur', { strength: 1000 });   // warns once, effective 48
 * pipeline.getStats().backgroundBlur.effectiveSigma;
 * pipeline.capabilities.blurSigmaRange;                    // { min: 20, max: 48 }
 * ```
 *
 * `warnings: false` or `debug: { warnings: false }` suppresses the clamp warning.
 * Non-finite strengths throw TypeError and leave the current plan in place.
 */
import { BLUR_SIGMA_RANGE, blurPlan } from './blur-plan.mjs';

export { BLUR_SIGMA_RANGE, blurPlan };

export function createPipeline(options = {}) {
  const warn = options.warn ?? console.warn;
  const warningsOn = options.warnings !== false && options.debug?.warnings !== false;
  let warned = false;
  let requested = 'high';
  let plan = blurPlan('high');
  const built = 1;

  function setStrength(strength) {
    const next = blurPlan(strength);
    if (next.clamped && warningsOn && !warned) {
      warned = true;
      warn(`backgroundBlur strength ${strength} clamped to ${next.outputSigma} (range ${next.range.min}–${next.range.max})`);
    }
    requested = strength;
    plan = next;
    return plan;
  }

  return {
    capabilities: {
      blurSigmaRange: BLUR_SIGMA_RANGE,
    },
    update(id, patch = {}) {
      if (id !== 'backgroundBlur') throw new TypeError(`Unknown pass ${id}`);
      if (patch.strength !== undefined) setStrength(patch.strength);
      return this.config;
    },
    get config() {
      return {
        backgroundBlur: {
          strength: requested,
          effectiveSigma: plan.outputSigma,
          scale: plan.scale,
          reducedSigma: plan.sigma,
          radius: plan.radius,
          clamped: plan.clamped,
          preset: plan.preset,
        },
      };
    },
    getStats() {
      return {
        backgroundBlur: {
          requested,
          effectiveSigma: plan.outputSigma,
          clamped: plan.clamped,
          scale: plan.scale,
          radius: plan.radius,
          built,
        },
      };
    },
  };
}
