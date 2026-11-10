import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { getPlayerCharacterId } from '../../../create-story/ba-character-catalog.mjs';
import { ensureWorkspace } from './workspaces.mjs';
import { initializeProduction, recordSpeakerScan, addCustomCharacterReference, searchCharacterReferences, getProduction, productionPaths, updateSpeakerResolution } from './production.mjs';
import { workspaceDirectory, readJson } from './utils.mjs';

const identity={type:'other',storyId:'999999999953'};
test('Chinese partial and fuzzy names return valid selectable keys, including the fake president',()=>{
  const table=[
    {CharacterName:getPlayerCharacterId('가짜 총학생회장'),NameCN:'联邦学生会长',NameJP:'連邦生徒会長',NameKR:'총학생회장'},
    {CharacterName:getPlayerCharacterId('총학생회장'),NameCN:'联邦学生会长',NameJP:'連邦生徒会長',NameKR:'총학생회장'},
    {CharacterName:getPlayerCharacterId('츠무기'),NameCN:'纺',NameTW:'紬',NameJP:'ツムギ',NameKR:'츠무기'},
  ];
  assert.ok(searchCharacterReferences('会长',table).some(r=>r.stableKey==='가짜 총학생회장' && r.nameCn==='伪会长'));
  assert.equal(searchCharacterReferences('伪会长',table)[0].stableKey,'가짜 총학생회장');
  const students=[{name:{jp:'ツムギ',cn:'纺',tw:'紬'},familyName:{cn:'椎名',tw:'椎名'},nickname:['䌷']}];
  assert.equal(searchCharacterReferences('椎纺',table,students)[0].stableKey,'츠무기');
  assert.equal(searchCharacterReferences('椎名纺',table,students)[0].stableKey,'츠무기');
  assert.equal(searchCharacterReferences('䌷',table,students)[0].stableKey,'츠무기');
  assert.equal(searchCharacterReferences('紬',table)[0].nameCn,'纺');
  assert.deepEqual(searchCharacterReferences('',table),[]);
  assert.deepEqual(searchCharacterReferences('没有此角色',table),[]);
});
test('an absent character persists as a selectable target, preserves audio inputs, and can resolve unknown dialogue',()=>{
  const root=workspaceDirectory(identity);
  assert.equal(fs.existsSync(root),false);
  try {
    const workspace=ensureWorkspace(identity);
    initializeProduction(workspace.id,{content:[{ScriptKr:'#na;???;台詞',TextJp:'お会いできて嬉しいです。'}]});
    recordSpeakerScan(workspace.id,[{stableKey:'line:0',storyIndex:0,sourceSpeaker:'???',requiresHuman:true,reason:'unknown-speaker',resolution:null}]);
    const before=getProduction(workspace.id,{includeStory:false});
    const table=[{CharacterName:getPlayerCharacterId('가짜 총학생회장'),NameCN:'联邦学生会长',NameJP:'連邦生徒会長',NameKR:'총학생회장'}];
    const next=addCustomCharacterReference(workspace.id,{stableKey:'가짜 총학생회장',nameCn:'伪会长'},table);
    const custom=next.voice.speakers.characterNameReferences.find(r=>r.stableKey==='가짜 총학생회장');
    assert.equal(custom.nameCn,'伪会长');assert.equal(custom.characterName,'联邦学生会长');assert.equal(custom.custom,true);
    assert.equal(next.voice.speakers.digest,before.voice.speakers.digest);
    assert.equal(next.voice.references.digest,before.voice.references.digest);
    const resolved=updateSpeakerResolution(workspace.id,'line:0',{type:'character',stableKey:custom.stableKey,characterName:custom.characterName});
    assert.equal(resolved.voice.speakers.items[0].resolution.stableKey,'가짜 총학생회장');
    assert.equal(getProduction(workspace.id).voice.speakers.characterNameReferences.some(r=>r.custom),true);
    addCustomCharacterReference(workspace.id,{stableKey:'가짜 총학생회장',nameCn:'伪联邦学生会长'},table);
    assert.equal(readJson(productionPaths(workspace.id).customCharacters).items.length,1);
    assert.throws(()=>addCustomCharacterReference(workspace.id,{stableKey:'不存在'},table),/找不到/);
    assert.throws(()=>addCustomCharacterReference(workspace.id,{stableKey:'bad;key'},table),/有效/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
