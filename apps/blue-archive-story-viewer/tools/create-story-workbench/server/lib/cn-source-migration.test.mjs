import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { matchJapaneseRows, migrateCnSourceVoices } from './cn-source-migration.mjs';
import { ensureWorkspace, createProductionVersion, activateVersion } from './workspaces.mjs';
import { initializeProduction, productionPaths, getProduction, recordSpeakerScan, writeReferenceArtifact, configureVoiceOutputs } from './production.mjs';
import { workspaceDirectory, writeJsonAtomic, readJson, jsonDigest, storyDigest } from './utils.mjs';
import { withVoiceOutput } from './voice-outputs.mjs';

const identity = { type: 'other', storyId: '999999999951' };
const row = (text, speaker = '아로나', group = 1) => ({ GroupId: group, ScriptKr: `1;${speaker};01;台詞`, TextJp: text, TextCn: '旧字幕' });

test('Japanese matching follows text, speaker and branch instead of indices and refuses changed duplicates', () => {
  const before = {content:[row('一'),row('二'),row('はい'),row('はい')]};
  const after = {content:[{ScriptKr:'#wait;100'},row('二'),row('一'),row('はい')]};
  assert.deepEqual([...matchJapaneseRows(before,after)], [[1,1],[0,2]]);
  assert.equal(matchJapaneseRows({content:[row('同じ','A')]},{content:[row('同じ','B')]}).size,0);
  assert.equal(matchJapaneseRows({content:[row('同じ')]},{content:[{...row('同じ'),SelectionGroup:1}]}).size,0);
});

test('migrates both outputs, approvals, source audio, tasks and volume to shifted indices in a new version', () => {
  const root = workspaceDirectory(identity);
  assert.equal(fs.existsSync(root),false);
  try {
    const workspace = ensureWorkspace(identity);
    const old = {GroupId:1,content:[row('一'),row('二')]};
    initializeProduction(workspace.id,old,{}, {approveVoiceScriptBaseline:true});
    recordSpeakerScan(workspace.id,[{stableKey:'아로나',sourceSpeaker:'아로나',resolution:{type:'character',stableKey:'아로나',characterName:'阿罗娜'},requiresHuman:false}]);
    writeReferenceArtifact(workspace.id,{'아로나':['clip']});
    configureVoiceOutputs(workspace.id,{providers:['gufo','zerotts']});
    const sourceRoot=productionPaths(workspace.id).sharedRoot;
    writeJsonAtomic(productionPaths(workspace.id).customCharacters,{items:[{stableKey:'가짜 총학생회장',nameCn:'伪会长',characterName:'联邦学生会长'}]});
    const snapshots = {};
    for(const provider of ['gufo','zerotts']) withVoiceOutput(provider,()=>{
      const p=productionPaths(workspace.id);
      const audio=path.join(p.ttsRoot,'lines','0000.mp3');fs.mkdirSync(path.dirname(audio),{recursive:true});fs.writeFileSync(audio,provider+' audio');
      writeJsonAtomic(p.ttsManifest,{provider,references:{},tasks:{'0':{index:0,speaker:'아로나',audioPath:audio,status:'COMPLETED'},'1':{index:1,speaker:'아로나',status:'FAILED'}}});
      writeJsonAtomic(p.ttsOutputStory,{...old,content:old.content.map((r,i)=>({...r,VoiceJp:`https://fixture/${provider}/${i}`}))});
      writeJsonAtomic(path.join(p.root,'voice-volume.json'),{speakers:{'아로나':{gainDb:2}},lines:{'0':-3}});
      snapshots[provider]=fs.readFileSync(p.ttsManifest,'utf8');
    });
    createProductionVersion(workspace.id,{freshImport:true,sourceMode:'jp'});
    const after={GroupId:1,sourceMode:'jp',content:[{ScriptKr:'#wait;100'},row('二'),row('一')]};
    after.content.forEach(r=>r.TextCn='');
    initializeProduction(workspace.id,after,{sourceMode:'jp',baseline:{}});
    const report=migrateCnSourceVoices(workspace,'v001',{gufo:true,zerotts:true});
    assert.equal(report.matchedRows,2);assert.deepEqual(report.unmatchedIndices,[]);
    for(const provider of ['gufo','zerotts']) withVoiceOutput(provider,()=>{
      const p=productionPaths(workspace.id), manifest=readJson(p.ttsManifest), production=getProduction(workspace.id);
      assert.equal(manifest.tasks['2'].index,2);
      assert.equal(fs.readFileSync(manifest.tasks['2'].audioPath,'utf8'),provider+' audio');
      assert.ok(manifest.tasks['2'].audioPath.includes('/v002/'));
      assert.equal(production.story[2].TextCn,'');
      assert.ok(production.voice.speakers.characterNameReferences.some(item=>item.stableKey==='가짜 총학생회장' && item.custom));
      assert.equal(production.voice.script.ready,true);
      assert.equal(production.voice.tts.current,true);
      assert.equal(readJson(p.ttsOutputStory).content[2].VoiceJp,`https://fixture/${provider}/0`);
      assert.equal(readJson(path.join(p.root,'voice-volume.json')).lines['2'],-3);
      assert.equal(production.assembly.current,false);
    });
    activateVersion(workspace.id,'v001');
    for(const provider of ['gufo','zerotts']) withVoiceOutput(provider,()=>{
      assert.equal(fs.readFileSync(productionPaths(workspace.id).ttsManifest,'utf8'),snapshots[provider]);
    });
    assert.equal(readJson(path.join(sourceRoot,'base-story.json')).content[0].TextCn,'旧字幕');
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('unmatched dialogue remains unapproved and absent from migrated tasks', () => {
  const root=workspaceDirectory(identity);
  try {
    const workspace=ensureWorkspace(identity);
    initializeProduction(workspace.id,{content:[row('旧台詞')]},{},{approveVoiceScriptBaseline:true});
    const p=productionPaths(workspace.id);
    writeJsonAtomic(p.ttsManifest,{provider:'gufo',tasks:{'0':{index:0,text:'旧台詞'}}});
    createProductionVersion(workspace.id,{freshImport:true,sourceMode:'jp'});
    initializeProduction(workspace.id,{content:[row('変更済み台詞')]},{sourceMode:'jp'});
    const report=migrateCnSourceVoices(workspace,'v001',{gufo:true});
    assert.deepEqual(report.unmatchedIndices,[0]);
    const current=getProduction(workspace.id);
    assert.equal(current.voice.script.ready,false);
    assert.equal(current.voice.tts.current,false);
    assert.deepEqual(readJson(productionPaths(workspace.id).ttsManifest).tasks,{});
    assert.ok(current.voice.script.lastRunId);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
