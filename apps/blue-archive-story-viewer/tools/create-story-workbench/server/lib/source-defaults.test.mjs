import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readSourceDefaults, saveSourceDefaults } from './source-defaults.mjs';
import { selectBatchSource, describeBatchSource } from './batch-sources.mjs';

test('default source persists and is used only after explicit, version and preceding choices', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-source-default-'));
  const file = path.join(root, 'settings.json');
  try {
    assert.equal(readSourceDefaults(file).defaultSourceMode, 'global');
    saveSourceDefaults({defaultSourceMode:'jp'},file);
    const settings = readSourceDefaults(file);
    assert.equal(settings.defaultSourceMode, 'jp');
    assert.equal(selectBatchSource(settings), 'jp');
    assert.equal(selectBatchSource({...settings,previousSourceMode:'global'}),'global');
    assert.equal(selectBatchSource({...settings,versionSourceMode:'global'}),'global');
    assert.equal(selectBatchSource({...settings,batchMode:'global'}),'global');
    assert.throws(()=>saveSourceDefaults({defaultSourceMode:'auto'},file),/必须选择/);
    assert.equal(readSourceDefaults(file).defaultSourceMode,'jp');
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('inherit uses the most recent explicit choice rather than the first one', () => {
  const batch={series:{type:'main'},params:{sourceMode:'inherit'},items:[{order:3,storyId:'third'}],sourceContext:[{order:1,storyId:'first'},{order:2,storyId:'second'},{order:3,storyId:'third'}]};
  const info = identity => identity.storyId==='third' ? {prepared:false} : {prepared:true,sourceMode:identity.storyId==='first'?'jp':'global',choiceMode:identity.storyId==='first'?'jp':'global'};
  assert.equal(describeBatchSource(batch,batch.items[0],info).effectiveSourceMode,'global');
});
