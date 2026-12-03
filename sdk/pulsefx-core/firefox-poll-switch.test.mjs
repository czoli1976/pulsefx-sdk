import {test} from 'node:test';
import assert from 'node:assert/strict';
import {attachDevicePolls, COMPLETION_KICK_AFTER_MS, detectSlowCompletion, isFirefox, resolveFirefoxPoll} from './firefox-poll.mjs';

const FIREFOX = 'Mozilla/5.0 (Macintosh) Gecko/20100101 Firefox/155.0';
const CHROME = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/156.0.0.0 Safari/537.36';

test('auto follows a completion measurement and on/off force the kicker', () => {
  assert.equal(resolveFirefoxPoll('auto', true), true);
  assert.equal(resolveFirefoxPoll('auto', false), false);
  assert.equal(resolveFirefoxPoll('auto', undefined), false);
  assert.equal(resolveFirefoxPoll('on', false), true);
  assert.equal(resolveFirefoxPoll(true, false), true);
  assert.equal(resolveFirefoxPoll('off', true), false);
  assert.equal(resolveFirefoxPoll(false, true), false);
  assert.equal(isFirefox(FIREFOX), true);
  assert.equal(isFirefox(CHROME), false);
});

function harness() {
  const submits = [];
  let nextId = 1;
  const pending = [];
  const device = () => ({queue: {submit(buffers) { submits.push(buffers); }}});
  return {
    submits,
    pending,
    device,
    schedule(fn, ms) {
      const id = nextId++;
      pending.push({id, fn, ms, device: null});
      return id;
    },
    clear(id) {
      const index = pending.findIndex(timer => timer.id === id);
      if (index >= 0) pending.splice(index, 1);
    },
  };
}

test('a shared device gets one kicker and two devices get two', async () => {
  const clock = harness();
  const compositor = clock.device();
  const tract = clock.device();
  const shared = attachDevicePolls([compositor, compositor], {
    preference: 'on', ua: CHROME, schedule: clock.schedule, clear: clock.clear,
  });
  assert.equal(shared.length, 1);
  const separate = attachDevicePolls([compositor, tract], {
    preference: 'off', ua: FIREFOX, schedule: clock.schedule, clear: clock.clear,
  });
  assert.equal(separate.length, 2);
  let resolve;
  shared[0].track(new Promise(done => { resolve = done; }));
  assert.equal(clock.pending.length, 1);
  resolve();
  await Promise.resolve();
});

test('a slow unsolicited completion turns the kick on and a fast one does not', async () => {
  let clock = 0;
  const slow = {queue: {onSubmittedWorkDone: async () => { clock += 80; }}};
  assert.equal(await detectSlowCompletion(slow, () => clock), true);
  clock = 0;
  const fast = {queue: {onSubmittedWorkDone: async () => { clock += 2; }}};
  assert.equal(await detectSlowCompletion(fast, () => clock), false);
  assert.equal(COMPLETION_KICK_AFTER_MS, 50);
});

test('forcing the poll off does not submit on Firefox', async () => {
  const clock = harness();
  const [poll] = attachDevicePolls([clock.device()], {
    preference: 'off', ua: FIREFOX, schedule: clock.schedule, clear: clock.clear,
  });
  assert.equal(await poll.track(Promise.resolve('ok')), 'ok');
  assert.equal(clock.submits.length, 0);
  assert.equal(clock.pending.length, 0);
});
