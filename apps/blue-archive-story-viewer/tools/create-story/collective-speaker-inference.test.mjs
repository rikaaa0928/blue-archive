import assert from 'node:assert/strict';
import test from 'node:test';
import { collectiveSpeakerEvidence, inferCollectiveSpeakers, defaultSpeakerResolution } from './collective-speaker-inference.mjs';

const resolveCharacterName = key => ({ 요시미: '喜美', 나츠: '夏', 카즈사: '和纱', 아이리: '爱莉', '코하루 정의실현부': '小春' })[key] ?? '';
const row = ScriptKr => ({ ScriptKr, TextJp: '……バンド？' });
const joint = row('1;요시미;02\n3;나츠;04\n5;카즈사;04\n#na;일동;……밴드?\n#1;h\n#3;h\n#5;h\n#1;em;[?]\n#3;em;[?]\n#5;em;[?]');
const options = { resolveCharacterName, useLlm: false };

test('same-row jointly cued actors produce a high-confidence draft, excluding the proposer', async () => {
  const result = (await inferCollectiveSpeakers({ content: [row('3;아이리;03;……하자!!!'), joint] }, options)).get(1);
  assert.equal(result.confidence, 'high');
  assert.deepEqual(result.members, ['요시미', '나츠', '카즈사']);
  assert.equal('context' in result, false);
  assert.deepEqual(defaultSpeakerResolution({ reason: 'collective-speaker', inference: result }), { type: 'collective', members: result.members });
});

test('no automatic membership from previous cast, hidden camera, group labels or branches', async () => {
  for (const target of [row('#na;일동;뭐?'), row(joint.ScriptKr.replace(/#(?:1|3|5);em;\[\?\]/gu, '')), row('1;요시미;02\n3;나츠;04\n#na;일동;뭐?'),
    { ...joint, SelectionGroup: 1 }, row(joint.ScriptKr.replace('일동', '학생들')),
    row(joint.ScriptKr.replace('카즈사', '???'))]) {
    const result = (await inferCollectiveSpeakers({ content: [joint, row('#all;hide'), target] }, options)).get(2);
    assert.equal(result.confidence, 'low');
    assert.deepEqual(result.members, []);
    assert.deepEqual(defaultSpeakerResolution({ reason: 'collective-speaker', inference: result }), { type: 'npc' });
  }
});

test('scene and branch boundaries constrain suggestions; resolved character suffix is not a group', () => {
  const results = collectiveSpeakerEvidence({ content: [joint, row('#place;다른 곳'), row('1;아이리;00'), row('#na;일동;뭐?'), row('#na;코하루 정의실현부;뭐?')] }, resolveCharacterName);
  assert.deepEqual(results.get(3).candidates, ['아이리', '코하루 정의실현부']);
  assert.equal(results.has(4), false);
});

test('LLM suggestions remain pending and cannot introduce an out-of-context character', async () => {
  const story = { content: [joint, row('#all;hide'), row('#na;일동;뭐?')] };
  const client = { responses: { async create(request) {
    assert.equal(request.model, 'gemini-4-argon');
    assert.equal(request.store, false);
    return { output_text: JSON.stringify({ items: [{ index: 2, members: ['요시미', '나츠'], reason: '前后问答对应两人' }] }) };
  } } };
  const result = (await inferCollectiveSpeakers(story, { resolveCharacterName, client })).get(2);
  assert.equal(result.confidence, 'medium');
  assert.deepEqual(result.members, ['요시미', '나츠']);
  assert.deepEqual(defaultSpeakerResolution({ reason: 'collective-speaker', inference: result }), { type: 'npc' });
  client.responses.create = async () => ({ output_text: JSON.stringify({ items: [{ index: 2, members: ['요시미', 'invented'], reason: 'bad' }] }) });
  assert.deepEqual((await inferCollectiveSpeakers(story, { resolveCharacterName, client })).get(2).members, []);
});

test('LLM failure keeps manual controls available and saved choices win over inference', async () => {
  const client = { responses: { async create() { throw new Error('offline'); } } };
  const result = await inferCollectiveSpeakers({ content: [joint, row('#na;일동;뭐?')] }, { resolveCharacterName, client });
  assert.equal(result.get(1).confidence, 'low');
  assert.deepEqual(defaultSpeakerResolution({ reason: 'collective-speaker', inference: result.get(0), resolution: { type: 'silent' } }), { type: 'silent' });
});
