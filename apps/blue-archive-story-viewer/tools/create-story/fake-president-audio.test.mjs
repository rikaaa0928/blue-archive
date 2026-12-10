import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isFakePresident, processFakePresidentPcm, fakePresidentEffectVersion } from './fake-president-audio.mjs';
import { presidentVoiceProfile, presidentVoiceReference } from './president-voice.mjs';
import { isAnonymousScenarioSpeaker } from './scenario-script-speakers.mjs';
import { prepareReferenceAudio, pollSingleTask } from './voice-zero-tts.mjs';

const rate = 24000;
const signal = seconds => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => i / rate > 1.2 && i / rate < 2.2 ? 0 : .2 * Math.sin(2 * Math.PI * 230 * i / rate));

test('exact four president aliases share reference, only fake aliases receive effect', () => {
  for (const speaker of ['총학생회장', '총학생회장 언노운', '가짜 총학생회장', '가짜 총학생회장 언노운']) {
    assert.equal(presidentVoiceProfile(speaker).characterName, '联邦学生会长');
    assert.equal(isFakePresident({ speaker }), speaker.startsWith('가짜'));
    assert.equal(isAnonymousScenarioSpeaker(speaker), false);
  }
  for (const speaker of ['아로나', '프라나', '???', '__anonymous_npc__', '총학생회장 집무실']) assert.equal(presidentVoiceProfile(speaker), null);
});

test('electric bursts use voiced regions, repeat deterministically and leave every other sample unchanged', () => {
  const input = signal(5), original = input.slice();
  const a = processFakePresidentPcm(input, rate, 'chapter:line');
  const b = processFakePresidentPcm(input, rate, 'chapter:line');
  assert.deepEqual(a, b); assert.deepEqual(input, original);
  assert.equal(a.events.length, 1);
  assert.deepEqual(processFakePresidentPcm(input, rate, 'other-line'), { samples: input, events: [] });
  for (let i = 0; i < input.length; i++) {
    const within = a.events.some(e => i >= Math.round(e.start * rate) && i < Math.round((e.start + e.duration) * rate));
    if (!within) assert.equal(a.samples[i], input[i]);
    if (input[i] === 0) assert.equal(a.samples[i], 0);
    assert.ok(Number.isFinite(a.samples[i]) && Math.abs(a.samples[i]) < 1);
  }
  assert.equal(a.samples.length, input.length);
});

test('short or silent clips do not get excessive bursts', () => {
  assert.equal(processFakePresidentPcm(signal(.4), rate, 'short').events.length, 0);
  assert.equal(processFakePresidentPcm(signal(1), rate, 'chapter:line').events.length, 1);
  assert.equal(processFakePresidentPcm(new Float32Array(rate * 5), rate, 'silent').events.length, 0);
});

test('shared local reference replaces stale cache without changing another character', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-president-ref-test-'));
  try {
    const dir = path.join(root, '联邦学生会长', '语音'); fs.mkdirSync(dir, { recursive: true });
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=8.42', path.join(dir, '动画开场_会长_前8秒.wav')]);
    fs.writeFileSync(path.join(dir, '动画开场_会长_前8秒.txt'), '私のミスでした。');
    const manifest = { references: { '가짜 총학생회장': { audioFingerprint: 'stale', referenceId: 'old' }, other: { referenceId: 'unchanged' } } };
    const r = prepareReferenceAudio({ args: { characterRoot: root }, speaker: '가짜 총학생회장', characterName: '？？？', manifest });
    assert.equal(r.referenceId, undefined); assert.equal(r.totalDuration, 8.42); assert.equal(r.presetReference, false);
    assert.equal(r.audioFingerprint, presidentVoiceReference('총학생회장', root).audioFingerprint);
    assert.equal(manifest.references.other.referenceId, 'unchanged');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('GUFO download applies fake effect once, retains clean source, and reprocesses source without another API call', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-president-download-test-'));
  const fetchBefore = globalThis.fetch;
  try {
    const wav = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','sine=frequency=230:duration=5','-f','wav','-']);
    let requests = 0;
    globalThis.fetch = async () => { requests++; return new Response(wav); };
    const args = { provider: 'gufo', type: 'other', localFileRoot: root };
    const task = { taskId: 'test', index: 3, speaker: '가짜 총학생회장 언노운', provider: 'gufo', status: 'PENDING', generatedText: 'テストです。', synthesis: { baseUrl: 'http://fixture.test', model: 'fish-drama-3' } };
    await pollSingleTask({ args, task, storyId: 'fixture' });
    assert.equal(requests, 1); assert.equal(task.audioEffectVersion, fakePresidentEffectVersion); assert.equal(task.audioEffectParameters.events.length, 1);
    assert.ok(fs.existsSync(task.audioEffectSourcePath));
    const bytes = fs.readFileSync(task.audioPath); const seed = task.audioEffectSeed;
    await pollSingleTask({ args, task, storyId: 'fixture' }); assert.equal(requests, 1); assert.deepEqual(fs.readFileSync(task.audioPath), bytes);
    task.audioEffectVersion = 'stale';
    await pollSingleTask({ args, task, storyId: 'fixture' }); assert.equal(requests, 1); assert.equal(task.audioEffectSeed, seed); assert.deepEqual(fs.readFileSync(task.audioPath), bytes);
    const real = { ...task, taskId: 'real', index: 4, speaker: '총학생회장', status: 'PENDING', audioPath: '' };
    await pollSingleTask({ args, task: real, storyId: 'fixture' });
    assert.equal(real.audioEffectVersion, undefined); assert.equal(requests, 2);

    // Per-line FakePresidentInterference=false clears interference from retained clean source without extra API call.
    task.fakePresidentInterference = false;
    await pollSingleTask({ args, task, storyId: 'fixture' });
    assert.equal(requests, 2);
    assert.equal(task.audioEffectVersion, undefined);
    assert.equal(isFakePresident(task), false);
    assert.notDeepEqual(fs.readFileSync(task.audioPath), bytes);

    // Re-enabling interference restores the deterministic glitched version from source.wav.
    delete task.fakePresidentInterference;
    await pollSingleTask({ args, task, storyId: 'fixture' });
    assert.equal(requests, 2);
    assert.equal(task.audioEffectVersion, fakePresidentEffectVersion);
  } finally { globalThis.fetch = fetchBefore; fs.rmSync(root, { recursive: true, force: true }); }
});
