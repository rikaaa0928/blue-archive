import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadExportConfig, validateCanvasStory } from './export-config.mjs';

test('external assembly uses every row, requested language and validated multi-choice defaults', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'canvas-export-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'assembly.json'), selections=path.join(root,'selections.json');
  const story={content:Array.from({length:20},()=>({ScriptKr:'',TextCn:''}))};
  story.content[12]={ScriptKr:'[ns1]A\n[ns2]B',TextCn:'[ns1]甲\n[ns2]乙'};
  fs.writeFileSync(source,JSON.stringify(story));fs.writeFileSync(selections,JSON.stringify({test:[{storyIndex:12,selectionGroup:2}]}));
  const flags={'story-file':source,'story-path':'test','selections-file':selections,subtitle:'en'};
  const config=loadExportConfig(flags,root);
  assert.equal(config.story.content.length,20);assert.equal(config.language,'En');assert.deepEqual(config.recordSelections,{12:2});assert.equal(config.maxSeconds,7200);
  fs.writeFileSync(selections,JSON.stringify({test:[]}));assert.throws(()=>loadExportConfig(flags,root),/Missing recording default/);
  fs.writeFileSync(selections,JSON.stringify({test:[{storyIndex:12,selectionGroup:3}]}));assert.throws(()=>loadExportConfig(flags,root),/Invalid recording default/);
});

test('canvas accepts popup images but rejects embedded video before rendering', () => {
  assert.doesNotThrow(() => validateCanvasStory({content:[{PopupFileName:'popup04',ScriptKr:'#wait;2000'}]}));
  assert.throws(() => validateCanvasStory({content:[{}, {ScriptKr:'#video;Scenario/Main/movie;Scenario/Main/audio'}]}), /剧情行 2/);
});
