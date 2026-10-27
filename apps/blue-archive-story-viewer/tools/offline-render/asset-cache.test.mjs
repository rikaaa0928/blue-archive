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
    retryDelayMs: 0,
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

test('transient downloads retry within a bound without retrying disposed contexts', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-asset-retries-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [message, expected] of [['read ETIMEDOUT', 3], ['Request context disposed.', 1]]) {
    let calls = 0;
    const asset = createAssetCache({ sharedDirectory: root, voiceDirectory: root, voiceUrls: [], retryDelayMs: 0,
      request: { async get() { calls++; throw new Error(message); } },
    });
    await assert.rejects(asset('https://example.test/missing.png'), error => error.message === message);
    assert.equal(calls, expected);
    assert.equal(fs.readdirSync(root).length, 0);
  }
  let calls = 0;
  const asset = createAssetCache({ sharedDirectory: root, voiceDirectory: root, voiceUrls: [], retryDelayMs: 0,
    request: { async get() {
      if (++calls === 1) throw new Error('socket hang up');
      return { ok: () => true, body: async () => Buffer.from('complete image') };
    } },
  });
  assert.equal(fs.readFileSync(await asset('https://example.test/recovered.png'), 'utf8'), 'complete image');
  assert.equal(calls, 2);
});

test('resolves a missing primary image through R2 and caches its bytes for the original URL', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-r2-assets-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const asset = createAssetCache({ sharedDirectory: root, voiceDirectory: root, voiceUrls: [], request: {
    async get(url) {
      calls.push(url);
      const ok = url.includes('/ba-story-viewer/assets/');
      return { ok: () => ok, status: () => ok ? 200 : 404, body: async () => Buffer.from('fallback image') };
    },
  } });
  const primary = 'https://yuuka.cdn.diyigemt.com/image/ba-all-data/UIs/bg.jpg';
  assert.equal(fs.readFileSync(await asset(primary), 'utf8'), 'fallback image');
  assert.equal(calls.length, 2);
  assert.equal(await asset(primary), await asset(primary));
  assert.equal(calls.length, 2);
});
