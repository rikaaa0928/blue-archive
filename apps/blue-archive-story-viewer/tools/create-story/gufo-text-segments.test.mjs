import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { splitGufoTtsLines } from './gufo-text-segments.mjs';
import { requestGufoSpeech } from './gufo-api-client.mjs';

test('splits only saved voice-script newlines, carries cues, and balances paired delivery tags', () => {
  assert.deepEqual(splitGufoTtsLines('[happy]一つ。二つ。'), ['[happy]一つ。二つ。']);
  assert.deepEqual(splitGufoTtsLines('[delighted]\n来てくれてたんですね！\n[excited]そうです、バンドです！'), ['[delighted]来てくれてたんですね！', '[excited]そうです、バンドです！']);
  assert.deepEqual(splitGufoTtsLines('[happy]<whisper>一つ\n二つ</whisper>'), ['[happy]<whisper>一つ</whisper>', '[happy]<whisper>二つ</whisper>']);
  assert.deepEqual(splitGufoTtsLines('一つ\r\n\r\n二つ\u2028三つ'), ['一つ', '二つ', '三つ']);
});

test('GUFO submits lines serially with the same reference and concatenates complete WAVs in order', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gufo-lines-'));
  try {
    const samples = [];
    for (const duration of [0.12, 0.18]) {
      const file = path.join(root, `${duration}.wav`);
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${duration === 0.12 ? 440 : 880}:duration=${duration}`, '-c:a', 'pcm_s16le', file]);
      samples.push(fs.readFileSync(file));
    }
    const requests = [];
    let active = 0, maxActive = 0;
    const bytes = await requestGufoSpeech({ baseUrl: 'http://gufo.test/v1', model: 'fish-drama-3', text: '[happy]一つ\n[excited]二つ',
      referenceAudioPath: '/reference.wav', referenceText: '一行目\n二行目', encodeReference: () => 'shared-reference',
      fetchImpl: async (url, init) => {
        active++; maxActive = Math.max(maxActive, active);
        const body = JSON.parse(init.body); requests.push(body);
        await new Promise(resolve => setTimeout(resolve, 5)); active--;
        return new Response(samples[requests.length - 1]);
      } });
    assert.equal(maxActive, 1);
    assert.deepEqual(requests.map(body => body.input), ['[happy]一つ', '[excited]二つ']);
    assert.ok(requests.every(body => body.reference_audio === 'shared-reference' && body.reference_text === '一行目。二行目'));
    const output = path.join(root, 'combined.wav'); fs.writeFileSync(output, bytes);
    execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-f', 'null', '-']);
    const duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', output], { encoding: 'utf8' }));
    assert.ok(Math.abs(duration - 0.30) < 0.005);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a failed segment reports its line number and prevents subsequent requests', async () => {
  let calls = 0;
  await assert.rejects(requestGufoSpeech({ baseUrl: 'http://gufo.test', model: 'fish-drama-3', text: '一行\n二行\n三行', fetchImpl: async () => { calls++; return new Response('bad', { status: 400 }); } }), /line 1\/3/);
  assert.equal(calls, 1);
});
