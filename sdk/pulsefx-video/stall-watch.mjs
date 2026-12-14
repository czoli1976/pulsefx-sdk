// Watchdog for a live video pipeline. Upstream checks the same two clocks
// (no mask, no composited frame) on a one-second poll. This one reports which
// stage stopped and leaves recovery to the caller.
//
// `timeoutMs` of 0 disables the check. A stage is stalled when nothing has been
// noted for it since arm (or since its last note) for longer than `timeoutMs`.

const STAGES = ['inference', 'composite'];

export function createStallWatch({timeoutMs = 3000, now = () => performance.now()} = {}) {
  let armedAt = null;
  const last = {inference: null, composite: null};
  const latched = {inference: false, composite: false};

  function arm(at = now()) {
    armedAt = at;
    last.inference = last.composite = null;
    latched.inference = latched.composite = false;
  }

  function note(stage, at = now()) {
    if (!STAGES.includes(stage) || armedAt == null) return;
    last[stage] = at;
    latched[stage] = false;
  }

  function disarm() {
    armedAt = null;
  }

  // The stage furthest behind, plus every stage that is over the timeout and not already reported.
  function check(at = now()) {
    if (armedAt == null || !(timeoutMs > 0)) return null;
    const stages = [];
    for (const stage of STAGES) {
      const elapsedMs = at - (last[stage] ?? armedAt);
      if (elapsedMs > timeoutMs && !latched[stage]) stages.push({stage, elapsedMs});
    }
    if (!stages.length) return null;
    for (const stage of stages) latched[stage.stage] = true;
    stages.sort((a, b) => b.elapsedMs - a.elapsedMs);
    return {stage: stages[0].stage, elapsedMs: stages[0].elapsedMs, stages};
  }

  return {arm, note, disarm, check, get armed() { return armedAt != null; }};
}
