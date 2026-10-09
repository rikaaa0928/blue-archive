import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderBatch } from './render-batch.mjs';
function fixture({ endAt = Infinity, failAt = Infinity } = {}) {
  const steps = [], captures = [];
  const context = vm.createContext({ document: { fonts: { ready: Promise.resolve() } } });
  context.window = context;
  context.scheduler = { yield: async () => {} };
  context.__OFFLINE_WALL_NOW__ = () => 0;
  context.__OFFLINE_CLOCK__ = { async advance(time) {
    const index = Math.round(time * 60 / 1000);
    steps.push(index);
    context.__OFFLINE_ENDED__ = index >= endAt;
    if (index >= failAt) context.__OFFLINE_ERROR__ = 'story failed';
  } };
  context.__OFFLINE_CANVAS__ = { async frame(index) { captures.push(index); } };
  const batch = vm.runInContext(`(${renderBatch.toString()})`, context);
  return { steps, captures, batch };
}
test('batches preserve every virtual step across boundaries', async () => {
  const { steps, captures, batch } = fixture();
  await batch({ firstFrame: 0, count: 60, fps: 60 });
  await batch({ firstFrame: 60, count: 7, fps: 60 });
  assert.deepEqual(steps, Array.from({ length: 67 }, (_, i) => i));
  assert.deepEqual(captures, steps);
});
test('captures the ending frame then stops the batch', async () => {
  const { steps, captures, batch } = fixture({ endAt: 3 });
  const result = await batch({ firstFrame: 0, count: 60, fps: 60 });
  assert.equal(result.ended, true);
  assert.equal(result.frames, 4);
  assert.deepEqual(captures, [0, 1, 2, 3]);
  assert.deepEqual(steps, captures);
});
test('story failures stop before encoding the failed step', async () => {
  const { captures, batch } = fixture({ failAt: 2 });
  await assert.rejects(batch({ firstFrame: 0, count: 60, fps: 60 }), /story failed/);
  assert.deepEqual(captures, [0, 1]);
});
