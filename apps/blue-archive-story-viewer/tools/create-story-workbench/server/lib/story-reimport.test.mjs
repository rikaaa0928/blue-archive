import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startStoryReimport } from './story-reimport.mjs';
import { ensureWorkspace, loadWorkspace, activateVersion, getActiveVersion } from './workspaces.mjs';
import { initializeProduction, getProduction, hasProduction } from './production.mjs';
import { workspaceDirectory, publicStoryPath } from './utils.mjs';
import { productionPrepare } from '../stage-runner.mjs';

const identity = { type: 'other', storyId: '999999999930' };
const dependencies = { runningJobs: () => [], runningBatches: () => [], start: (id, action, params) => ({ id: 'test-job', workspaceId: id, action, params }) };

test('reimport creates an empty version, honors the selected source on retry, and never adopts published old tracks', async () => {
  const root = workspaceDirectory(identity);
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-reimport-'));
  const publicPath = publicStoryPath(identity);
  assert.equal(fs.existsSync(root), false);
  assert.equal(fs.existsSync(publicPath), false);
  try {
    const workspace = ensureWorkspace(identity);
    const old = { GroupId: Number(identity.storyId), sourceMode: 'global', content: [
      { GroupId: Number(identity.storyId), ScriptKr: '1;테스트;00;대사', TextJp: '新しい原稿', TextCn: '旧字幕', TextJpVoice: '[happy]旧配音稿', VoiceJp: 'old-generated-voice' },
    ] };
    initializeProduction(workspace.id, old);
    fs.mkdirSync(path.dirname(publicPath), { recursive: true });
    fs.writeFileSync(publicPath, JSON.stringify(old));
    const schema = path.join(fixture, 'schema.json');
    fs.writeFileSync(schema, JSON.stringify([{ GroupId: Number(identity.storyId), SelectionGroup: 0, ScriptKr: '1;테스트;00;대사', TextJp: '新しい原稿', TextCn: '', TextTw: '', VoiceJp: '' }]));
    const l10n = path.join(fixture, 'l10n.json');
    fs.writeFileSync(l10n, JSON.stringify([{ Message: { j_ja: '新しい原稿', g_ja: '新しい原稿', g_tw: '新譯文', g_tw_cn: '新译文' } }]));
    const reimport = startStoryReimport(workspace.id, { sourceMode: 'jp' }, dependencies);
    assert.equal(reimport.version.id, 'v002');
    assert.equal(getActiveVersion(workspace.id).sourceMode, 'jp');
    assert.equal(getActiveVersion(workspace.id).freshImport, true);
    assert.equal(hasProduction(workspace.id), false);
    // No sourceMode override: the new version remembers the requested source.
    await productionPrepare(loadWorkspace(workspace.id), { schema, baL10nInput: l10n }, fixture);
    let production = getProduction(workspace.id);
    assert.equal(production.base.sourceMode, 'jp');
    assert.equal(production.story[0].TextCn, '');
    assert.notEqual(production.story[0].TextJpVoice, old.content[0].TextJpVoice);
    assert.equal(production.story[0].VoiceJp || '', '');
    assert.equal(production.cn.ready, false);
    assert.equal(production.voice.references.ready, false);
    assert.equal(production.recording.current, false);
    activateVersion(workspace.id, 'v001');
    assert.equal(getProduction(workspace.id).story[0].TextCn, '旧字幕');
    assert.equal(getProduction(workspace.id).story[0].VoiceJp, 'old-generated-voice');

    startStoryReimport(workspace.id, { sourceMode: 'global' }, dependencies);
    await productionPrepare(loadWorkspace(workspace.id), { schema, baL10nInput: l10n }, fixture);
    production = getProduction(workspace.id);
    assert.equal(production.base.sourceMode, 'global');
    assert.equal(production.story[0].TextCn, '新译文');
    assert.equal(production.story[0].VoiceJp || '', '');
    assert.equal(fs.readFileSync(publicPath, 'utf8'), JSON.stringify(old));
    assert.equal(loadWorkspace(workspace.id).versions.length, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(fixture, { recursive: true, force: true });
    fs.rmSync(publicPath, { force: true });
  }
});

test('reimport rejects active jobs, affected batches and invalid sources without changing the active version', () => {
  const root = workspaceDirectory(identity);
  assert.equal(fs.existsSync(root), false);
  try {
    const workspace = ensureWorkspace(identity);
    assert.throws(() => startStoryReimport(workspace.id, { sourceMode: 'auto' }, dependencies), /选择日服或国际服/);
    assert.throws(() => startStoryReimport(workspace.id, { sourceMode: 'jp' }, { ...dependencies, runningJobs: () => [{ status: 'running' }] }), /正在运行/);
    assert.throws(() => startStoryReimport(workspace.id, { sourceMode: 'jp' }, { ...dependencies, runningBatches: () => [{ series: { type: 'other' }, items: [{ storyId: identity.storyId }] }] }), /批处理/);
    assert.equal(loadWorkspace(workspace.id).versions.length, 1);
    assert.throws(() => startStoryReimport(workspace.id, { sourceMode: 'jp' }, { ...dependencies, start: () => { throw new Error('launch failed'); } }), /launch failed/);
    assert.equal(loadWorkspace(workspace.id).activeVersionId, 'v001');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CN source reimport uses its normal job entry and restores the old version if import fails', async () => {
  const { productionCnReimport } = await import('../stage-runner.mjs');
  const root = workspaceDirectory(identity);
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-cn-reimport-entry-'));
  try {
    const workspace = ensureWorkspace(identity);
    initializeProduction(workspace.id, {GroupId:Number(identity.storyId),content:[{
      GroupId:Number(identity.storyId),ScriptKr:'1;테스트;00;台詞',TextJp:'原稿',TextCn:'旧字幕',TextJpVoice:'[calm]原稿',
    }]}, {}, {approveVoiceScriptBaseline:true});
    const schema=path.join(fixture,'schema.json');
    fs.writeFileSync(schema,JSON.stringify([{GroupId:Number(identity.storyId),ScriptKr:'1;테스트;00;台詞',TextJp:'原稿'}]));
    const request=startStoryReimport(workspace.id,{sourceMode:'jp',preserveVoice:true},dependencies);
    assert.equal(request.job.action,'production-cn-reimport');
    assert.equal(request.job.params.sourceVersionId,'v001');
    await productionCnReimport(loadWorkspace(workspace.id),{...request.job.params,schema},fixture);
    const production=getProduction(workspace.id);
    assert.equal(production.story[0].TextCn,'');
    assert.equal(production.story[0].TextJpVoice,'[calm]原稿');
    assert.equal(production.voice.script.ready,true);
    assert.equal(production.cn.ready,false);
    assert.equal(production.base.voiceMigration.sourceVersionId,'v001');
    const failed=startStoryReimport(workspace.id,{sourceMode:'global',preserveVoice:true},dependencies);
    await assert.rejects(()=>productionCnReimport(loadWorkspace(workspace.id),{...failed.job.params,schema:path.join(fixture,'missing.json')},fixture));
    assert.equal(getActiveVersion(workspace.id).id,'v002');
    assert.equal(getProduction(workspace.id).story[0].TextJpVoice,'[calm]原稿');
  } finally {fs.rmSync(root,{recursive:true,force:true});fs.rmSync(fixture,{recursive:true,force:true});}
});
