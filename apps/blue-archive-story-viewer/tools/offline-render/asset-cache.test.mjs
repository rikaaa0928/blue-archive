import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAssetCache } from './asset-cache.mjs';

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-assets-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  let body = 'old voice';
  let status = 200;
  const options = {
    sharedDirectory: path.join(root, 'shared'),
    request: { async get(url, config) {
      calls.push({ url, config });
      return { ok: () => status === 200, status: () => status, body: async () => Buffer.from(body) };
    } },
  };
  return {
    calls, setBody: value => { body = value; }, setStatus: value => { status = value; },
    cache: (run, voiceUrls = []) => createAssetCache({ ...options, voiceDirectory: path.join(root, run), voiceUrls }),
  };
}

test('new recording refreshes overwritten voices while sharing unchanged assets', async t => {
  const fixture = setup(t);
  const voice = 'https://example.test/tts/main/31170/lines/0074.mp3';
  const background = 'https://example.test/bg.jpg';
  // A legacy recording stored both resources in the shared cache.
  const legacy = fixture.cache('legacy');
  const oldFile = await legacy(voice);
  const backgroundFile = await legacy(background);
  fixture.setBody('new voice');
  const current = fixture.cache('current', [voice]);
  const [file, duplicate] = await Promise.all([current(voice), current(voice)]);
  assert.equal(file, duplicate);
  assert.notEqual(file, oldFile);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new voice');
  assert.equal(fs.readFileSync(oldFile, 'utf8'), 'old voice');
  assert.equal(await current(background), backgroundFile);
  assert.equal(fixture.calls.length, 3);
  assert.equal(fixture.calls[2].config.headers['Cache-Control'], 'no-cache');

  fixture.setBody('third voice');
  const next = fixture.cache('next', [voice]);
  assert.equal(fs.readFileSync(await next(voice), 'utf8'), 'third voice');
  assert.equal(fs.readFileSync(await current(voice), 'utf8'), 'new voice');
});

test('failed voice refresh does not fall back to a legacy cached voice', async t => {
  const fixture = setup(t);
  const voice = 'https://example.test/voice.mp3';
  await fixture.cache('legacy')(voice);
  fixture.setStatus(503);
  await assert.rejects(fixture.cache('current', [voice])(voice), /Asset HTTP 503/);
});

test('protocol-relative voices and hourly cache busters share a single current-run download', async t => {
  const fixture = setup(t);
  const cache = fixture.cache('current', ['//example.test/voice.mp3']);
  const first = await cache('http://example.test/voice.mp3?t=1');
  assert.equal(await cache('http://example.test/voice.mp3?t=2'), first);
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].config.headers['Cache-Control'], 'no-cache');
});
