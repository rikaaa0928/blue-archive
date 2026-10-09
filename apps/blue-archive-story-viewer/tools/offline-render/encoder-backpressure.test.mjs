import test from 'node:test';
import assert from 'node:assert/strict';
import { createEncoderBackpressure } from './encoder-backpressure.mjs';
test('waits for queue progress and then outstanding chunk transfers', async () => {
  const encoder = Object.assign(new EventTarget(), { encodeQueueSize: 5 });
  let release;
  const transfer = new Promise(resolve => { release = resolve; });
  const pending = new Set([transfer, ...Array.from({length: 4}, () => new Promise(() => {}))]);
  const waiter = createEncoderBackpressure(encoder, pending, () => undefined, 4);
  let finished = false;
  const work = waiter.wait().then(() => { finished = true; });
  await Promise.resolve(); assert.equal(finished, false);
  encoder.encodeQueueSize = 4; encoder.dispatchEvent(new Event('dequeue'));
  await Promise.resolve(); assert.equal(finished, false);
  pending.delete(transfer); release();
  await work; assert.equal(finished, true);
});
test('encoder errors release a blocked wait without a dequeue event', async () => {
  const encoder = Object.assign(new EventTarget(), { encodeQueueSize: 5 });
  let failure;
  const waiter = createEncoderBackpressure(encoder, new Set(), () => failure, 4);
  const work = waiter.wait();
  failure = new Error('encoder failed'); waiter.notifyFailure();
  await assert.rejects(work, /encoder failed/);
});
test('chunk transfer failures stop rendering', async () => {
  const pending = new Set(Array.from({length: 5}, () => Promise.reject(new Error('transfer failed'))));
  const waiter = createEncoderBackpressure({ encodeQueueSize: 0 }, pending, () => undefined, 4);
  await assert.rejects(waiter.wait(), /transfer failed/);
});

test('larger queues accept more frames while transfer backpressure stays bounded', async () => {
  const encoder = Object.assign(new EventTarget(), { encodeQueueSize: 10 });
  const waiter = createEncoderBackpressure(encoder, new Set(), () => undefined, 12);
  await waiter.wait();
  encoder.encodeQueueSize = 13;
  const blocked = waiter.wait();
  encoder.encodeQueueSize = 12; encoder.dispatchEvent(new Event('dequeue'));
  await blocked;
});
