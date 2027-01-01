/** Counts from optional settings: discard non-finite values and truncate toward zero, without int32 wrapping. */
export function nonNegativeInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : 0;
}
