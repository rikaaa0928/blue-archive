import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gufoNpcReference } from './npc-reference.mjs';
import { createTask } from './voice-zero-tts.mjs';

test('GUFO uses the exact ZeroTTS NPC source as a clone reference and generates its own task', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-npc-reference-'));
  try {
    const configPath = path.join(root, 'reference.json');
    const audioPath = path.join(root, 'reference.wav'); fs.writeFileSync(audioPath, 'reference-fixture');
    fs.writeFileSync(configPath, JSON.stringify({ presetReferenceId: 'zero-preset', audioPath: 'reference.wav', referenceText: 'こんにちは\n先生。' }));
    const source = gufoNpcReference({ speaker: '__anonymous_npc__', presetReference: true, referenceId: 'zero-preset' }, { configPath });
    assert.equal(source.presetReference, false);
    assert.equal(source.audioPath, audioPath);
    assert.equal(source.sourcePresetReferenceId, 'zero-preset');
    const task = await createTask({ provider: 'gufo', ttsBaseUrl: 'http://gufo.test/v1', model: 'fish-drama-3', temperature: 1 },
      { index: 38, kind: 'anonymous', speaker: '__anonymous_npc__', text: '……えっ。' }, { ...source, referenceId: `gufo:${source.audioFingerprint}` }, { provider: 'zerotts', taskId: 'old-zero' });
    assert.equal(task.provider, 'gufo');
    assert.match(task.taskId, /^gufo-/u);
    assert.equal(task.synthesis.voice, 'voice-clone');
    assert.equal(task.synthesis.referenceAudioPath, audioPath);
    assert.equal(task.synthesis.referenceText, 'こんにちは。先生。');
    assert.notEqual(task.taskId, 'old-zero');
    assert.throws(() => gufoNpcReference({ referenceId: 'other-preset' }, { configPath }), /does not match/);
    fs.unlinkSync(audioPath);
    assert.throws(() => gufoNpcReference({ referenceId: 'zero-preset' }, { configPath }), /existing audioPath/);
    fs.unlinkSync(configPath);
    assert.throws(() => gufoNpcReference({ referenceId: 'zero-preset' }, { configPath }), /original ZeroTTS preset/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
