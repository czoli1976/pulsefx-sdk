/**
 * backgroundBlur strength.
 *
 * `'low'` and `'high'` are PixelLab's presets, unchanged:
 * - low  = separableBlur(radius 10, sigma 5) after a 4× shrink → 20 px at full resolution
 * - high = separableBlur(radius 12, sigma 6) after an 8× shrink → 48 px at full resolution
 *
 * A number is the gaussian sigma in full-resolution camera pixels, clamped to
 * {@link BLUR_SIGMA_RANGE} (`{ min: 20, max: 48 }`). Below 20 becomes 20, above 48
 * becomes 48. The pipeline warns once; this function only sets `clamped`.
 * NaN, Infinity, and any value that is not a number or one of the two presets
 * throw TypeError.
 *
 * Intermediate sigmas interpolate the preset pair. Reduced sigma moves from 5 to 6
 * and the shrink moves from 4× to 8×, so `outputSigma === reducedSigma * scale`.
 * Radius is `round(2 × reducedSigma)` and stays ≤ 12, the high preset's tap count.
 */

export const BLUR_MAX_TAP = 12;
export const REDUCED_SIGMA_MAX = 6;

/** Full-resolution sigma. One range for every backend. */
export const BLUR_SIGMA_RANGE = { min: 20, max: 48 };

/** separableBlur(10, 5) after a 4× shrink. */
export const PRESET_LOW = { outputSigma: 20, scale: 4, sigma: 5, radius: 10 };
/** separableBlur(12, 6) after an 8× shrink. */
export const PRESET_HIGH = { outputSigma: 48, scale: 8, sigma: 6, radius: 12 };

/**
 * @param {'low'|'high'|number} strength
 * @returns {{
 *   preset: 'low'|'high'|null,
 *   requested: 'low'|'high'|number,
 *   outputSigma: number,
 *   scale: number,
 *   sigma: number,
 *   radius: number,
 *   maxTap: number,
 *   clamped: boolean,
 *   range: { min: number, max: number },
 * }}
 */
export function blurPlan(strength) {
  const range = BLUR_SIGMA_RANGE;
  let outputSigma;
  let preset = null;
  let clamped = false;
  if (strength === 'low') {
    outputSigma = PRESET_LOW.outputSigma;
    preset = 'low';
  } else if (strength === 'high') {
    outputSigma = PRESET_HIGH.outputSigma;
    preset = 'high';
  } else if (typeof strength !== 'number' || !Number.isFinite(strength)) {
    throw new TypeError('backgroundBlur strength must be "low", "high", or a finite number');
  } else {
    outputSigma = Math.min(range.max, Math.max(range.min, strength));
    clamped = outputSigma !== strength;
  }
  const t = (outputSigma - PRESET_LOW.outputSigma) / (PRESET_HIGH.outputSigma - PRESET_LOW.outputSigma);
  const sigma = PRESET_LOW.sigma + t * (PRESET_HIGH.sigma - PRESET_LOW.sigma);
  const scale = outputSigma / sigma;
  const radius = Math.min(BLUR_MAX_TAP, Math.round(sigma * 2));
  return {
    preset,
    requested: strength,
    outputSigma,
    scale,
    sigma,
    radius,
    maxTap: BLUR_MAX_TAP,
    clamped,
    range: { min: range.min, max: range.max },
  };
}

/** Fixed 12-tap kernel. Entries outside `radius` are 0, matching a shorter baked loop. */
export function kernelWeights(radius, sigma, maxTap = BLUR_MAX_TAP) {
  const denom = 2 * sigma * sigma;
  const weights = [];
  for (let i = -maxTap; i <= maxTap; i++) {
    weights.push(Math.abs(i) <= radius && denom > 0 ? Math.exp(-(i * i) / denom) : 0);
  }
  return weights;
}

/** The loop PixelLab baked into the shader, with no extra zero taps. */
export function bakedWeights(radius, sigma) {
  const denom = 2 * sigma * sigma;
  const weights = [];
  for (let i = -radius; i <= radius; i++) weights.push(Math.exp(-(i * i) / denom));
  return weights;
}
