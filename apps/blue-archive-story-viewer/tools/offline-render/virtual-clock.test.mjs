import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { installVirtualClock } from './virtual-clock.mjs';
function clock() {
  let nativeId = 1000;
  const callbacks = new Map();
  const context = vm.createContext({
    performance: { now: () => 200 },
    document: { getAnimations: () => [] },
    setTimeout(fn) { callbacks.set(++nativeId, fn); return nativeId; },
    clearTimeout(id) { callbacks.delete(id); },
    requestAnimationFrame(fn) { callbacks.set(++nativeId, fn); return nativeId; },
    cancelAnimationFrame(id) { callbacks.delete(id); },
  });
  vm.runInContext(`window=globalThis; (${installVirtualClock.toString()})();`, context);
  return { context, callbacks, api: context.__OFFLINE_CLOCK__ };
}
test('wall time does not advance capture; scheduled timers preserve order and microtasks', async () => {
  const { context, callbacks, api } = clock();
  vm.runInContext(`events=[]; setTimeout(async()=>{events.push(['first',performance.now()]);await Promise.resolve();setTimeout(()=>events.push(['second',performance.now()]),10)},10)`, context);
  api.activate(); assert.equal(callbacks.size, 0);
  await api.advance(25);
  assert.deepEqual(JSON.parse(JSON.stringify(context.events)), [['first',210],['second',220]]);
  assert.equal(api.time,25);
});
test('rAF advances once per requested frame and timers can be canceled', async () => {
  const { context, api } = clock();
  vm.runInContext(`frames=[]; function draw(t){frames.push(t);requestAnimationFrame(draw)}requestAnimationFrame(draw);const doomed=setTimeout(()=>{throw Error('canceled')},10);clearTimeout(doomed)`,context);
  api.activate(); await api.advance(0); await api.advance(1000/60);
  assert.equal(context.frames.length,2);
  assert.ok(Math.abs(context.frames[1]-context.frames[0]-1000/60)<1e-8);
  await assert.rejects(api.advance(0),/Invalid/);
});
test('interval cancellation is honored during virtual execution', async () => {
  const { context, api }=clock();
  vm.runInContext(`ticks=0;let key=setInterval(()=>{if(++ticks===3)clearInterval(key)},5)`,context);
  api.activate();await api.advance(100);assert.equal(context.ticks,3);
});
test('references cached by animation engines before activation use virtual time',async()=>{
 const {context,api}=clock();
 vm.runInContext('cachedNow=Date.now;cachedPerf=performance.now',context);
 api.activate();const start=context.cachedNow();await api.advance(1234);
 assert.equal(context.cachedNow()-start,1234);assert.equal(context.cachedPerf(),1434);
});
