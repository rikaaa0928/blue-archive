import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { npcVoiceIdentity, getNpcVoice, saveNpcVoice, setNpcVoiceScope, generateNpcReference, ensureNpcReference, analyzeNpcVoice, npcReferenceScript, npcReferenceText, npcAnalysisModel } from './npc-voice-design.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'npc-design-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = { root, speaker: '부원 A 나레이션', storyId: '200004' };
  const wav = path.join(root, 'fixture.wav');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','sine=frequency=300:duration=12','-ar','24000','-ac','1',wav]);
  return { options, bytes: fs.readFileSync(wav) };
}

test('same-name NPC shares across chapters; independent scope changes only that chapter and preserves shared audio', async t => {
  const { options, bytes } = fixture(t);
  saveNpcVoice(options, { description: 'young female, clear and calm' });
  await generateNpcReference(options, { request: async () => bytes });
  const other = { ...options, storyId: '200005' };
  assert.equal(getNpcVoice(options).id, getNpcVoice(other).id);
  assert.equal(getNpcVoice(other).audioReady, true);
  assert.notEqual(npcVoiceIdentity({ ...options, speaker: '부원 B 나레이션' }).id, getNpcVoice(options).id);
  const independent = setNpcVoiceScope(options, 'story');
  assert.notEqual(independent.id, getNpcVoice(other).id);
  assert.equal(independent.description, getNpcVoice(other).description);
  assert.equal(independent.audioReady, false);
  assert.equal(getNpcVoice(other).audioReady, true);
  setNpcVoiceScope(options, 'shared');
  assert.equal(getNpcVoice(options).audioPath, getNpcVoice(other).audioPath);
});

test('one unconditioned request, common text, fixed cloned reference, and stale description detection', async t => {
  const { options, bytes } = fixture(t);
  saveNpcVoice(options, { description: 'young female, lightly airy, reserved' });
  let calls = 0;
  const request = async args => {
    calls++;
    assert.equal(args.referenceAudioPath, undefined);
    assert.equal(args.voice, 'default');
    assert.equal(args.text, '<|speaker:0|>[young female, lightly airy, reserved]' + npcReferenceScript);
    assert.equal(args.text.includes('\n'), false);
    assert.equal(args.temperature, 1);
    return bytes;
  };
  const first = await ensureNpcReference(options, { request });
  const again = await ensureNpcReference(options, { request });
  assert.equal(calls, 1);
  assert.equal(first.audioFingerprint, again.audioFingerprint);
  assert.match(first.speaker, /^__npc_designed__:/u);
  assert.equal(first.referenceText, npcReferenceText);
  assert.equal(first.referenceText.includes('<'), false);
  saveNpcVoice(options, { description: 'female, low, smooth and dry' });
  assert.equal(getNpcVoice(options).outdated, true);
  assert.equal(getNpcVoice(options).audioPath, first.audioPath);
});

test('invalid duration, corrupt audio and concurrent edits do not replace a working reference', async t => {
  const { options, bytes } = fixture(t);
  saveNpcVoice(options, { description: 'clear young female voice' });
  const first = await generateNpcReference(options, { request: async () => bytes });
  await assert.rejects(generateNpcReference(options, { request: async () => bytes, probe: async () => 31 }), /时长/u);
  await assert.rejects(generateNpcReference(options, { request: async () => Buffer.from('bad wav') }), /Command failed/u);
  await assert.rejects(generateNpcReference(options, { request: async () => {
    saveNpcVoice(options, { description: 'newly edited voice' }); return bytes;
  } }), /方案已修改/u);
  assert.equal(getNpcVoice(options).audioPath, first.audioPath);
  assert.equal(fs.existsSync(path.join(path.dirname(npcVoiceIdentity(options).profileFile), 'generating.lock')), false);
});

test('an imported reference keeps its own transcript and is reused across chapters', async t => {
  const { options, bytes } = fixture(t);
  const { profileFile } = npcVoiceIdentity(options);
  const directory = path.dirname(profileFile);
  const transcript = '次の謎が私を待っています。';
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'imported.wav'), bytes);
  fs.writeFileSync(profileFile, JSON.stringify({ reference: {
    source: 'imported', file: 'imported.wav', text: transcript, duration: 12,
    audioFingerprint: 'a'.repeat(64),
  } }));
  saveNpcVoice(options, { description: 'clear Japanese delivery' });
  assert.equal(getNpcVoice(options).outdated, false);
  const result = await ensureNpcReference({ ...options, storyId: '200005' }, {
    request: () => assert.fail('the imported reference must not be regenerated'),
  });
  assert.equal(result.referenceText, transcript);
  assert.equal(result.audioPath, path.join(directory, 'imported.wav'));
});

test('LLM receives contextual evidence and saves an editable brief using Responses', async t => {
  const { options } = fixture(t);
  const client = { responses: { create: async request => {
    assert.equal(request.model, 'selected-script-model');
    assert.equal(request.store, false);
    assert.ok(request.input.includes('まだ潜って3分も経ってない'));
    return { output_text: JSON.stringify({ description: 'female, medium low pitch, dry and steady', analysis: '台词冷静；少女声线为推测。' }) };
  } } };
  const result = await analyzeNpcVoice(options, { client, model: 'selected-script-model', story: { content: [{ ScriptKr: '#na;부원 A 나레이션;test', TextJp: 'まだ潜って3分も経ってない。' }] } });
  assert.match(result.analysis, /推测/u);
  assert.match(result.description, /dry/u);
});

test('guided reanalysis revises the existing voice description', async t => {
  const { options } = fixture(t);
  saveNpcVoice(options, { description: 'bright voice with clear articulation' });
  const client = { responses: { create: async request => {
    assert.ok(request.input.includes('现有方案："bright voice with clear articulation"'));
    assert.ok(request.input.includes('用户调整建议："音高降低一点"'));
    return { output_text: JSON.stringify({ description: 'lower pitch with clear articulation', analysis: '降低音高，保留清晰咬字。' }) };
  } } };
  const profile = await analyzeNpcVoice(options, { client, story: { content: [] }, guidance: ' 音高降低一点 ' });
  assert.equal(profile.description, 'lower pitch with clear articulation');
});

test('voice analysis can use dialogue from a script alias for a canonical NPC', async t => {
  const { options } = fixture(t);
  const client = { responses: { create: async request => {
    assert.match(request.input, /そこは立ち入り禁止です/u);
    assert.doesNotMatch(request.input, /無関係な台詞/u);
    return { output_text: JSON.stringify({ description: 'clear, deliberate delivery', analysis: '台词用语谨慎。' }) };
  } } };
  const profile = await analyzeNpcVoice({ ...options, speaker: '카논' }, {
    client, contextSpeaker: '카논 안대', story: { content: [
      { ScriptKr: '#na;카논 안대;test', TextJp: 'そこは立ち入り禁止です。' },
      { ScriptKr: '#na;別人;test', TextJp: '無関係な台詞' },
    ] },
  });
  assert.equal(profile.sourceSpeaker, '카논');
});

test('NPC analysis follows the selected voice-script model without changing the Drama3 synthesis model', async t => {
  assert.equal(npcAnalysisModel(' current-input ', 'saved-script-model', {}), 'current-input');
  assert.equal(npcAnalysisModel('', 'saved-script-model', {}), 'saved-script-model');
  assert.equal(npcAnalysisModel('', '', { GEMINI_MODEL: 'configured-script-model' }), 'configured-script-model');
  assert.equal(npcAnalysisModel('', '', {}), 'gemini-3.7-flash');
  const { options, bytes } = fixture(t);
  const client = { responses: { create: async request => {
    assert.equal(request.model, 'batch-script-model');
    return { output_text: JSON.stringify({ description: 'clear female voice', analysis: 'test' }) };
  } } };
  await ensureNpcReference(options, { client, analysisModel: 'batch-script-model', story: { content: [] }, request: async request => {
    assert.equal(request.model, process.env.GUFO_TTS_MODEL || 'fish-drama-3');
    return bytes;
  } });
});

test('parallel provider preparations generate one shared reference', async t => {
  const { options, bytes } = fixture(t);
  saveNpcVoice(options, { description: 'a clear youthful voice' });
  let calls = 0;
  const request = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 30)); return bytes; };
  const [left, right] = await Promise.all([
    ensureNpcReference(options, { request }), ensureNpcReference(options, { request }),
  ]);
  assert.equal(calls, 1);
  assert.equal(left.audioFingerprint, right.audioFingerprint);
});
