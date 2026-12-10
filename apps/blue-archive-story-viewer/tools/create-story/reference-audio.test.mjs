import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { concatenateAudio, getAudioDuration, previewReferenceAudio, defaultReferenceGap } from './reference-audio.mjs';

test('full reference preview preserves three clips and inserts the production gap between them', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-reference-test-'));
  try {
    const clips = [440, 660, 880].map((frequency, index) => {
      const audioPath = path.join(directory, `${index}.wav`);
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=0.4`, audioPath]);
      return { audioPath };
    });
    const output = path.join(directory, 'preview.mp3');
    fs.writeFileSync(output, previewReferenceAudio(clips));
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'f32le', '-ac', '1', '-ar', '44100', 'pipe:1'], { maxBuffer: 4 * 1024 * 1024 });
    const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
    assert.ok(Math.abs(samples.length / 44100 - (1.2 + 2 * defaultReferenceGap)) < 0.03, `duration ${samples.length / 44100}`);
    const rms = seconds => {
      const start = Math.floor(seconds * 44100);
      const values = samples.slice(start, start + 2205);
      return Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length);
    };
    for (const time of [0.15, 1.35, 2.55]) assert.ok(rms(time) > 0.02, `clip at ${time}`);
    for (const time of [0.7, 1.9]) assert.ok(rms(time) < 0.001, `silence at ${time}`);
    for (const count of [1, 2]) {
      fs.writeFileSync(output, previewReferenceAudio(clips.slice(0, count)));
      const decoded = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'f32le', '-ac', '1', '-ar', '44100', 'pipe:1']);
      assert.ok(Math.abs(decoded.length / 4 / 44100 - (count * 0.4 + (count - 1) * defaultReferenceGap)) < 0.03);
    }
    assert.throws(() => previewReferenceAudio([]), /Select at least one/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('reference creation checks the encoded MP3 duration before replacing a valid file', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-reference-limit-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const output = path.join(directory, 'reference.mp3');
  const clips = [29.9, 30.1].map(duration => {
    const audioPath = path.join(directory, `${duration}.wav`);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=duration=${duration}`, audioPath]);
    return { audioPath };
  });
  const duration = concatenateAudio([clips[0]], output);
  assert.equal(getAudioDuration(output), duration);
  assert.ok(duration <= 30);
  const previous = fs.readFileSync(output);
  assert.throws(() => concatenateAudio([clips[1]], output, 0), /超过 30 秒上限/);
  assert.throws(() => concatenateAudio([{ ...clips[1], duration: 29.9 }], output, 0), /超过 30 秒上限/);
  assert.deepEqual(fs.readFileSync(output), previous);
});
