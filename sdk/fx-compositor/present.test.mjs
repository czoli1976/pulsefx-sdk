import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPresenter} from './present.mjs';

function boot(extra = {}) {
  const presenter = createPresenter({crossfadeMs: 200, config: {background: 'blur', strength: 48, passes: {}}, ...extra});
  presenter.setReadiness({pipelines: true, source: true, mask: true});
  return presenter;
}

function frames(presenter, count, at = {}, step = 40) {
  const shown = [];
  for (let i = 0; i < count; i++) {
    if (at[i]) at[i](presenter);
    shown.push(presenter.present({id: i, timeMs: i * step, maskId: 7}));
  }
  return shown;
}

function assertNoGap(shown, presenter) {
  const visible = shown.filter(frame => !frame.dropped);
  assert.equal(visible.length, shown.length);
  assert.equal(presenter.stats.switchGapFrames, 0);
  assert.equal(presenter.stats.rawFramesPresented, 0);
  assert.equal(presenter.stats.compiledDuringPresent, 0);
  assert.equal(presenter.stats.built, 1);
  for (const frame of visible) {
    assert.ok(frame.maskBased, frame.kind);
    assert.equal(frame.maskId, 7);
    assert.ok(frame.kind === 'composite' || frame.kind === 'crossfade');
  }
}

test('effects off is the raw camera and does not count as a raw presentation', () => {
  const presenter = boot();
  presenter.present({id: 0, timeMs: 0, maskId: 1});
  presenter.setEffectsEnabled(false);
  const shown = frames(presenter, 4);
  assert.ok(shown.every(frame => frame.kind === 'raw' && frame.counted === false));
  assert.ok(shown.every(frame => frame.kind !== 'cover'));
  assert.equal(presenter.stats.rawFramesPresented, 0);
  assert.deepEqual(shown.map(frame => frame.cameraId), [0, 1, 2, 3]);
});

test('turning effects on stays raw until the config is ready, then switches with no gap', () => {
  const presenter = createPresenter({effectsEnabled: false});
  presenter.setReadiness({pipelines: true, source: false, mask: false});
  presenter.setEffectsEnabled(true);
  const waiting = presenter.present({id: 0, timeMs: 0, maskId: 3});
  assert.equal(waiting.kind, 'raw');
  assert.equal(presenter.stats.rawFramesPresented, 0);
  presenter.setReadiness({source: true, mask: true});
  const live = presenter.present({id: 1, timeMs: 40, maskId: 3});
  assert.equal(live.kind, 'composite');
  assert.equal(live.maskBased, true);
  assert.equal(presenter.stats.switchGapFrames, 0);
  assert.equal(presenter.stats.outputs, 2);
});

test('a failure while effects are active is a privacy cover, not the raw camera', () => {
  const presenter = boot({privacy: {cover: 'color'}});
  presenter.present({id: 0, timeMs: 0, maskId: 1});
  presenter.failClosed();
  const covered = presenter.present({id: 1, timeMs: 40, maskId: 1});
  assert.equal(covered.kind, 'cover');
  assert.equal(covered.cover, 'color');
  assert.equal(presenter.stats.rawFramesPresented, 0);
  presenter.recover();
  assert.equal(presenter.present({id: 2, timeMs: 80, maskId: 1}).kind, 'composite');
});

for (const [name, next] of [
  ['image to image', {background: 'image', image: 'b'}],
  ['image to video', {background: 'video'}],
  ['video to image', {background: 'image', image: 'a'}],
  ['blur to video', {background: 'video'}],
  ['video to blur', {background: 'blur', strength: 48}],
]) {
  test(`${name} crossfades without a raw frame or a gap`, () => {
    const start = name.startsWith('video') || name.startsWith('blur to')
      ? {background: name.startsWith('blur') ? 'blur' : 'video', strength: 48}
      : {background: 'image', image: 'a', strength: 48};
    const presenter = boot({config: {...start, passes: {}}});
    const shown = frames(presenter, 10, {
      3: p => p.requestConfig(next),
      4: p => p.markPendingReady(),
    });
    assert.equal(shown[3].kind, 'composite');
    assert.equal(shown[4].kind, 'crossfade');
    assert.equal(shown[4].maskId, 7);
    assert.equal(shown[4].cameraId, 4);
    assert.ok(shown[4].weight < 1);
    assertNoGap(shown, presenter);
  });
}

test('blur strength and a pass toggle crossfade and do not rebuild', () => {
  const presenter = boot();
  const shown = frames(presenter, 12, {
    2: p => p.requestConfig({strength: 20}),
    3: p => p.markPendingReady(),
    8: p => p.requestConfig({passes: {grade: true}}),
    9: p => p.markPendingReady(),
  });
  assert.equal(shown[3].kind, 'crossfade');
  assert.equal(shown[3].to.strength, 20);
  assert.equal(shown[3].from.strength, 48);
  assert.equal(shown[9].to.passes.grade, true);
  assert.equal(presenter.stats.built, 1);
  assertNoGap(shown, presenter);
});

test('a cut swaps on the frame boundary without an empty frame', () => {
  const presenter = boot();
  presenter.present({id: 0, timeMs: 0, maskId: 7});
  presenter.requestConfig({background: 'image'}, {cut: true});
  presenter.markPendingReady();
  const swapped = presenter.present({id: 1, timeMs: 40, maskId: 7});
  assert.equal(swapped.kind, 'composite');
  assert.equal(swapped.config.background, 'image');
  assert.equal(presenter.stats.switchGapFrames, 0);
});

test('a normal drop is not a switch gap', () => {
  const presenter = boot();
  presenter.present({id: 0, timeMs: 0, maskId: 7});
  const dropped = presenter.present({id: 1, timeMs: 40, maskId: 7, dropped: true});
  assert.equal(dropped.dropped, true);
  assert.equal(presenter.stats.drops, 1);
  assert.equal(presenter.stats.switchGapFrames, 0);
  assert.equal(presenter.stats.outputs, 1);
});
