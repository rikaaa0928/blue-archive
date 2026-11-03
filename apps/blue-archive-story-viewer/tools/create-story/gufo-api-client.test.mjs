import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gufoSpeechUrl, requestGufoSpeech } from './gufo-api-client.mjs';
import { parseArgs, uploadReference, createTask } from './voice-zero-tts.mjs';

const wav = Buffer.alloc(46); wav.write('RIFF'); wav.writeUInt32LE(38, 4); wav.write('WAVE', 8);
test('GUFO URL supports root and /v1 addresses without duplicate version prefixes', () => {
  assert.equal(gufoSpeechUrl('http://example.test:8080'), 'http://example.test:8080/v1/audio/speech');
  assert.equal(gufoSpeechUrl('http://example.test/v1/'), 'http://example.test/v1/audio/speech');
  assert.equal(parseArgs(['1', '--tts-provider', 'gufo']).model, 'fish-drama-3');
  assert.equal(parseArgs(['1', '--tts-provider', 'gufo']).temperature, 1.0);
  assert.equal(parseArgs(['1', '--tts-provider', 'zerotts']).temperature, 0.8);
  assert.equal(parseArgs(['1', '--temperature', '0.4', '--tts-provider', 'gufo']).temperature, 0.4);
  assert.equal(parseArgs(['1']).provider, process.env.STORY_TTS_PROVIDER || 'zerotts');
  assert.throws(() => parseArgs(['1','--tts-provider','invalid']), /tts-provider/);
});
test('GUFO clone requests use base64 reference WAV, bearer auth and a binary WAV response', async () => {
  let seen;
  const bytes = await requestGufoSpeech({ baseUrl: 'http://gufo.test/v1', apiKey: 'test-key', model: 'fish-drama-3', text: '[happy]先生！', referenceAudioPath: '/test/reference.mp3', referenceText: '先生。', encodeReference: () => 'wav-base64', fetchImpl: async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return new Response(wav, { headers: { 'Content-Type': 'audio/wav' } });
  } });
  assert.deepEqual(bytes, wav);
  assert.equal(seen.init.headers.Authorization, 'Bearer test-key');
  assert.equal(seen.body.reference_audio, 'wav-base64');
  assert.equal(seen.body.reference_text, '先生。');
  assert.equal(seen.body.voice, 'voice-clone');
  assert.equal(seen.body.response_format, 'wav');
  assert.equal(seen.body.input, '[happy]先生！');
  assert.equal(seen.body.temperature, 1.0);
  assert.equal(seen.body.top_p, 0.9);
  assert.equal(seen.body.top_k, 30);
});
test('rejects GUFO HTTP failures and malformed audio instead of saving it as speech', async () => {
  const options = { baseUrl: 'http://gufo.test', model: 'fish-drama-3', text: 'test' };
  await assert.rejects(requestGufoSpeech({ ...options, fetchImpl: async () => new Response('busy', { status: 503 }) }), /GUFO HTTP 503/);
  await assert.rejects(requestGufoSpeech({ ...options, fetchImpl: async () => new Response('{}') }), /invalid WAV/);
});
test('GUFO preserves supported Drama-3 paired word tags in the request', async () => {
  await requestGufoSpeech({ baseUrl: 'http://gufo.test', model: 'fish-drama-3',
    text: '[angry]私<emphasis>ツンデレ</emphasis>じゃなくない！？<forceful>ムカつくなぁっ！</forceful>',
    fetchImpl: async (url, init) => {
      assert.equal(JSON.parse(init.body).input, '[angry]私<emphasis>ツンデレ</emphasis>じゃなくない！？<forceful>ムカつくなぁっ！</forceful>');
      return new Response(wav);
    },
  });
});
test('GUFO merges reference transcript while preserving single-line text, sampling and cues', async () => {
  await requestGufoSpeech({ baseUrl: 'http://gufo.test', model: 'fish-drama-3',
    text: '[delighted]来てくれてたんですね！[excited]そうです、バンドです！',
    referenceText: '今年もよろしくね\n\n先生と一緒で嬉しいです', referenceAudioPath: '/test/ref.mp3',
    seed: 746848081, temperature: 1, topP: 0.9, topK: 30, encodeReference: () => 'same-audio',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.input, '[delighted]来てくれてたんですね！[excited]そうです、バンドです！');
      assert.equal(body.reference_text, '今年もよろしくね。先生と一緒で嬉しいです');
      assert.equal(body.reference_audio, 'same-audio');
      assert.deepEqual([body.seed, body.temperature, body.top_p, body.top_k], [746848081, 1, 0.9, 30]);
      return new Response(wav);
    },
  });
});
test('GUFO forwards an explicit regeneration seed and rejects invalid seeds before requesting speech', async () => {
  const options = { baseUrl: 'http://gufo.test', model: 'fish-drama-3', text: 'test' };
  await requestGufoSpeech({ ...options, seed: 123456, fetchImpl: async (url, init) => {
    assert.equal(JSON.parse(init.body).seed, 123456);
    return new Response(wav);
  } });
  await assert.rejects(requestGufoSpeech({ ...options, seed: -1 }), /seed must be/);
});
test('GUFO tasks are isolated from ZeroTTS IDs and reuse only matching synthesis settings', async () => {
  const args = { provider: 'gufo', model: 'fish-drama-3', ttsBaseUrl: 'http://gufo.test/v1', temperature: 0.8 };
  const ref = await uploadReference(args, { speaker: '테스트', characterName: '测试', audioPath: fileURLToPath(import.meta.url), referenceText: '先生。', audioFingerprint: 'a'.repeat(64) });
  assert.match(ref.referenceId, /^gufo:/);
  const line = { index: 1, text: 'test', speaker: '테스트' };
  const task = await createTask(args, line, ref, { provider: 'zerotts', taskId: 'zero-task' });
  assert.equal(task.provider, 'gufo');
  assert.match(task.taskId, /^gufo-/);
  assert.equal(task.status, 'PENDING');
  assert.equal(task.synthesis.topP, 0.9);
  assert.equal(task.synthesis.topK, 30);
  assert.equal(await createTask(args, line, ref, task), task);
  assert.notEqual((await createTask({ ...args, model: 'other-model' }, line, ref, task)).taskId, task.taskId);
  const pinned = await createTask({ ...args, force: true, seed: 1062742131 }, line, ref, task);
  assert.equal(pinned.synthesis.seed, 1062742131);
  assert.equal(parseArgs(['1', '--tts-provider', 'gufo', '--seed', '0']).seed, 0);
  assert.throws(() => parseArgs(['1', '--seed', '4294967296']), /seed must be/);
  const regenerated = await createTask({ ...args, force: true }, line, ref, task);
  assert.ok(Number.isInteger(regenerated.synthesis.seed));
  assert.notEqual(regenerated.generationFingerprint, task.generationFingerprint);
  assert.equal(await createTask(args, line, ref, regenerated), regenerated);
});

test('GUFO polling performs reference WAV conversion, synthesis, MP3 conversion and local result reuse', async t => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { pollSingleTask } = await import('./voice-zero-tts.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-gufo-workflow-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const referencePath = path.join(root, 'reference.wav');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','sine=frequency=440:duration=0.25','-ac','1','-ar','44100',referencePath]);
  const bytes = fs.readFileSync(referencePath);
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async (url, init) => {
    requests++;
    const body = JSON.parse(init.body);
    assert.match(url, /\/v1\/audio\/speech$/);
    const reference = Buffer.from(body.reference_audio, 'base64');
    assert.equal(reference.toString('ascii',0,4),'RIFF');
    assert.equal(body.reference_text,'テストです。');
    return new Response(bytes, { headers: { 'Content-Type':'audio/wav' } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const args = { provider:'gufo', model:'fish-drama-3', ttsBaseUrl:'http://gufo.test/v1', temperature:0.8, type:'main', localFileRoot:root };
  const reference = await uploadReference(args, { speaker:'test', characterName:'test', audioPath:referencePath, audioFingerprint:'a'.repeat(64), referenceText:'テストです。' });
  const task = await createTask(args, { index:0,speaker:'test',text:'こんにちは。',kind:'single' }, reference);
  assert.deepEqual(await pollSingleTask({args,task,storyId:'test'}), {active:0,failed:false});
  assert.equal(task.status,'COMPLETED');
  assert.equal(task.needsPublish,true);
  assert.ok(task.audioDuration > 0);
  const info = JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',task.audioPath],{encoding:'utf8'}));
  assert.equal(info.streams[0].codec_name,'mp3');
  await pollSingleTask({args,task,storyId:'test'});
  assert.equal(requests,1);
});

test('reference encoding is reused across adjacent lines, invalidated on file changes, and bounded to two files', async t => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { createGufoReferenceEncoder } = await import('./gufo-api-client.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-gufo-ref-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = ['A', 'B', 'C'].map(name => path.join(root, `${name}.wav`));
  for (const file of files) fs.writeFileSync(file, file);
  let encodes = 0;
  const encode = createGufoReferenceEncoder(file => { encodes++; return fs.readFileSync(file, 'utf8'); });
  assert.equal(encode(files[0]), files[0]);
  encode(files[0]);
  assert.equal(encodes, 1);
  fs.writeFileSync(files[0], 'new reference');
  assert.equal(encode(files[0]), 'new reference');
  assert.equal(encodes, 2);
  encode(files[1]); encode(files[2]); encode(files[0]);
  assert.equal(encodes, 5, 'evicted reference is re-encoded');
});

test('authored multiline tasks invalidate earlier merged audio and retain per-line synthesis metadata', async () => {
  const args = { provider: 'gufo', model: 'fish-drama-3', ttsBaseUrl: 'http://gufo.test/v1', temperature: 1 };
  const reference = { referenceId: 'gufo:reference', audioFingerprint: 'a'.repeat(64), audioPath: '/reference.wav', referenceText: '参考。' };
  const old = await createTask(args, { index: 1, speaker: 'test', text: '[happy]一つ。二つ。' }, reference);
  const current = await createTask(args, { index: 1, speaker: 'test', text: '[happy]一つ。\n二つ。' }, reference, old);
  assert.notEqual(current.taskId, old.taskId);
  assert.deepEqual(current.synthesisSegments, ['[happy]一つ。', '[happy]二つ。']);
  assert.equal(current.generatedText, '[happy]一つ。\n二つ。');
  assert.equal(await createTask(args, { index: 1, speaker: 'test', text: current.generatedText }, reference, current), current);
});

test('GUFO shortens all long ellipses in saved scripts and reference transcripts at request time', async () => {
  await requestGufoSpeech({ baseUrl: 'http://gufo.test', model: 'fish-drama-3',
    text: '[surprised]……えっ？先生……そうなの......？',
    referenceText: '先生……こんにちは......。', referenceAudioPath: '/test/ref.mp3',
    encodeReference: () => 'same-audio',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.input, '…[surprised]えっ？先生…そうなの…？');
      assert.equal(body.reference_text, '先生…こんにちは…。');
      return new Response(wav);
    },
  });
});
