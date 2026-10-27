import assert from 'node:assert/strict';
import test from 'node:test';
import { pollGufoTasks } from './voice-zero-tts.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function task(index, speaker) {
  return { index, speaker, provider: 'gufo', referenceId: `gufo:${speaker}`, status: 'PENDING' };
}

test('two GUFO slots group speakers across dialogue and collective members; mixing waits for all members', async () => {
  const a = task(0, 'A'), b = task(1, 'B'), a2 = task(2, 'A');
  const ca = task(3, 'A'), cb = task(3, 'B');
  const collective = { index: 3, kind: 'collective', members: { A: ca, B: cb }, status: 'PENDING' };
  const tasks = { 0: a, 1: b, 2: a2, 3: collective };
  const gates = new Map([a, b, a2, ca, cb].map(t => [t, deferred()]));
  const started = [], saved = [], mixed = [];
  let active = 0, peak = 0;
  const run = pollGufoTasks({
    args: { provider: 'gufo' }, manifest: { tasks }, storyId: 'queue-test', taskKeys: ['0', '1', '2', '3'],
    poll: async ({ task: t }) => {
      started.push(t); peak = Math.max(peak, ++active);
      await gates.get(t).promise;
      active--; t.status = 'COMPLETED';
      return { active: 0, failed: false };
    },
    onProgress: () => saved.push(Object.values(tasks).filter(t => t.status === 'COMPLETED').length),
    mix: ({ task: t }) => {
      assert.equal(active, 0);
      assert.ok(Object.values(t.members).every(m => m.status === 'COMPLETED'));
      mixed.push(t); t.status = 'COMPLETED';
    },
  });
  assert.deepEqual(started, [a, a2]);
  gates.get(a2).resolve(); await tick();
  assert.deepEqual(started, [a, a2, ca]);
  assert.ok(saved.length > 0, 'completed result is saved while another request remains in flight');
  gates.get(ca).resolve(); await tick();
  assert.deepEqual(started, [a, a2, ca, b]);
  gates.get(a).resolve(); await tick();
  assert.deepEqual(started, [a, a2, ca, b, cb]);
  gates.get(cb).resolve(); await tick();
  assert.equal(mixed.length, 0, 'collective B is finished but dialogue B is still in flight');
  gates.get(b).resolve();
  assert.deepEqual(await run, { active: 0 });
  assert.equal(peak, 2);
  assert.deepEqual(mixed, [collective]);
  assert.deepEqual(Object.values(tasks).map(t => t.index), [0, 1, 2, 3]);
});

test('failure stops new dispatch and waits for the other request before rejecting; completed work is saved', async () => {
  const tasks = { 0: task(0, 'A'), 1: task(1, 'A'), 2: task(2, 'B') };
  const gates = [deferred(), deferred()];
  const started = [], saved = [];
  let settled = false;
  const run = pollGufoTasks({
    args: { provider: 'gufo' }, manifest: { tasks }, taskKeys: ['0', '1', '2'],
    poll: async ({ task: t }) => {
      started.push(t.index);
      try { await gates[t.index].promise; t.status = 'COMPLETED'; }
      catch (error) { t.status = 'FAILED'; throw error; }
      return { active: 0, failed: false };
    },
    onProgress: () => saved.push(tasks[1].status),
  });
  const result = run.then(() => { settled = true; }, error => { settled = true; return error; });
  gates[0].reject(new Error('GUFO unavailable')); await tick();
  assert.equal(settled, false);
  assert.deepEqual(started, [0, 1]);
  gates[1].resolve();
  assert.match((await result).message, /GUFO unavailable/);
  assert.equal(saved.at(-1), 'COMPLETED');
  assert.deepEqual(started, [0, 1]);
});

test('GUFO queue groups by reference and endpoint rather than merging distinct synthesis configurations', async () => {
  const tasks = { 0: task(0, 'A'), 1: task(1, 'B'), 2: task(2, 'A'), 3: task(3, 'A') };
  tasks[2].synthesis = { baseUrl: 'http://other-gufo' };
  const order = [];
  await pollGufoTasks({ args: { provider: 'gufo' }, manifest: { tasks }, taskKeys: ['0', '1', '2', '3', '3'],
    poll: async ({ task: t }) => { order.push(t.index); return { active: 0, failed: false }; },
  });
  assert.deepEqual(order, [0, 3, 1, 2]);
});
