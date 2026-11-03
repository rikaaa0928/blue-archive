import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';

const source = fs.readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
const loader = stripTypeScriptTypes(source.slice(source.indexOf('async function loadAsset(param:')));
function harness(status) {
  const loaded = [];
  const context = vm.createContext({
    fetch: async () => ({ ok: status === 200, status }),
    retry: async (_, run) => run(),
    Assets: { load: async value => { loaded.push(value); return {}; } },
    Spine: { from: () => ({ state: { data: { skeletonData: { events: [] } } } }) },
    resourcesLoader: { loadL2dVoice() {} }, eventBus: { emit() {} }, console,
  });
  vm.runInContext(loader, context);
  return { loaded, run: () => context.loadAsset({ src: 'https://assets.test/npc.skel', alias: 'npc' }, false) };
}

test('a missing atlas rejects before Pixi parses its 404 HTML, allowing the existing fallback', async () => {
  const h = harness(404);
  await assert.rejects(h.run(), /Spine atlas HTTP 404/);
  assert.equal(h.loaded.length, 0);
});

test('valid atlases still load before skeleton parsing', async () => {
  const h = harness(200);
  await h.run();
  assert.equal(h.loaded[0].src, 'https://assets.test/npc.atlas');
  assert.equal(h.loaded[1].src, 'https://assets.test/npc.skel');
});
