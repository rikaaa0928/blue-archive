import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';

// Exercise the real registration and queue-draining code without starting Pixi.
const source = fs.readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
const registration = source.slice(source.indexOf('export async function checkloadAssetAlias('), source.indexOf('/**\n * 继续播放'));
const loadStart = source.indexOf('  load(callback: () => void, errorCallback: (error: Error) => void) {');
const loadEnd = source.indexOf('\n\n  /**', loadStart);
const load = source.slice(loadStart, loadEnd).trim().replace(/^load\(/, 'function load(').replace(/,$/, '');

function harness(download) {
  const loader = {
    loadedList: [], loadTaskList: [], audioLoadTaskList: [], audioUrls: new Set(),
    bgImageResolutionTasks: new Map(), popupImageResolutionTasks: new Map(), characterSpineResolutionTasks: new Map(), l2dSpineResolutionTasks: new Map(),
  };
  const context = vm.createContext({ resourcesLoader: loader, loadAssetAlias: download });
  vm.runInContext(stripTypeScriptTypes(registration.replace('export ', '') + '\n' + load), context);
  return { loader, register: context.checkloadAssetAlias, ready: () => new Promise((resolve, reject) => context.load.call(loader, resolve, reject)) };
}

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('readiness waits for a delayed generic background and its upscaling', async () => {
  const texture = deferred(); let downloads = 0;
  const h = harness(() => { downloads++; return texture.promise; });
  const first = h.register('background', 'https://example.test/background.jpg');
  await h.register('background', 'https://example.test/background.jpg');
  assert.equal(downloads, 1);
  assert.equal(h.loader.loadTaskList.length, 1);
  let ready = false;
  const barrier = h.ready().then(() => { ready = true; });
  await tick(); assert.equal(ready, false);
  texture.resolve('enhanced texture');
  await first; await barrier;
  assert.equal(ready, true);
});

test('readiness also drains resources discovered while the first batch loads', async () => {
  const first = deferred(), second = deferred();
  const h = harness(url => url === 'first' ? first.promise : second.promise);
  h.register('first', 'first');
  let ready = false;
  const barrier = h.ready().then(() => { ready = true; });
  const later = h.register('later', 'second');
  first.resolve(); await tick();
  assert.equal(ready, false);
  second.resolve(); await later; await barrier;
  assert.equal(ready, true);
});
