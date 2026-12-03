// From sonos/tract examples/pixel-lab (MIT OR Apache-2.0). Behavior kept.
// Firefox completes mapAsync and onSubmittedWorkDone from a 100 ms timer
// (WebGPUParent::POLL_TIME_MS → MaintainDevices → wgpu_server_poll_all_devices).
// wgpu-core's queue submit ends in a non-blocking device poll, so an empty
// queue.submit([]) while a completion is outstanding flushes it. Measured on
// Firefox 155: idle host completion stays on that 100 ms tick; empty submits
// move it to the submit cadence. Chrome and Safari already complete without this.

export const FIREFOX_POLL_START_MS = 0.5;
export const FIREFOX_POLL_MAX_MS = 8;

export function isFirefox(ua) {
  return typeof ua === 'string' && /Firefox\/\d/.test(ua);
}

// First kick waits half a millisecond, then the gap doubles up to 8 ms.
export function nextPollDelay(previous) {
  if (!(previous > 0)) return FIREFOX_POLL_START_MS;
  return Math.min(previous * 2, FIREFOX_POLL_MAX_MS);
}

// One kicker per device. Several outstanding completions share it: one poll
// flushes every callback on that queue. The timer stops when none remain.
export function createCompletionPoll({firefox, device, schedule, clear}) {
  let outstanding = 0;
  let timer = 0;
  let delay = 0;

  function disarm() {
    if (!timer) return;
    clear(timer);
    timer = 0;
    delay = 0;
  }

  function arm() {
    if (!firefox || timer || outstanding <= 0) return;
    delay = nextPollDelay(delay);
    const wait = delay;
    timer = schedule(() => {
      timer = 0;
      if (outstanding <= 0) {
        delay = 0;
        return;
      }
      try {
        device.queue.submit([]);
      } catch {
        delay = 0;
        return;
      }
      if (outstanding <= 0) {
        delay = 0;
        return;
      }
      arm();
    }, wait);
  }

  return {
    track(promise) {
      if (!firefox) return promise;
      outstanding += 1;
      if (!timer) {
        delay = 0;
        arm();
      }
      let settled = false;
      const release = () => {
        if (settled) return;
        settled = true;
        outstanding -= 1;
        if (outstanding <= 0) {
          outstanding = 0;
          disarm();
        }
      };
      return promise.then(value => {
        release();
        return value;
      }, reason => {
        release();
        throw reason;
      });
    },
  };
}

// 'on' and 'off' force the kicker. 'auto' uses a measured completion, not the UA.
// An unsolicited onSubmittedWorkDone sits on Firefox's 100 ms timer and returns
// in a few milliseconds on Chrome and Safari. 50 ms separates those two shapes.
export const COMPLETION_KICK_AFTER_MS = 50;

export function resolveFirefoxPoll(preference, detected) {
  if (preference === 'on' || preference === true) return true;
  if (preference === 'off' || preference === false) return false;
  return detected === true;
}

export async function detectSlowCompletion(device, now = () => performance.now()) {
  if (!device?.queue?.onSubmittedWorkDone) return false;
  const started = now();
  await device.queue.onSubmittedWorkDone();
  return now() - started >= COMPLETION_KICK_AFTER_MS;
}

// One kicker per device. A shared tract/compositor device is one device, so one poll.
export function attachDevicePolls(devices, {preference = 'auto', detected = false, schedule, clear}) {
  const firefox = resolveFirefoxPoll(preference, detected);
  const unique = [];
  for (const device of devices) {
    if (device && !unique.includes(device)) unique.push(device);
  }
  return unique.map(device => createCompletionPoll({firefox, device, schedule, clear}));
}
