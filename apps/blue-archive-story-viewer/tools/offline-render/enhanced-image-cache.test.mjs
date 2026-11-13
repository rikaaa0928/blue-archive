import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { ensureEnhancedImage } from './enhanced-image-cache.mjs';

test('rebuilds empty, corrupt and wrong-size cache; reuses only fully decodable expected-size images',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ba-sr-cache-'));
 const output=path.join(root,'image.sr2.png');let generations=0;
 const generate=async temporary=>{generations++;execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=32x32','-frames:v','1',temporary]);};
 try {
  for(const content of [Buffer.alloc(0),Buffer.from('not PNG')]){
   fs.writeFileSync(output,content);await ensureEnhancedImage({output,width:32,height:32,generate});
  }
  assert.equal(generations,2);
  await ensureEnhancedImage({output,width:32,height:32,generate});assert.equal(generations,2);
  execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','color=red:s=16x16','-frames:v','1',output]);
  const info=await ensureEnhancedImage({output,width:32,height:32,generate});assert.equal(info.width,32);assert.equal(generations,3);
  const valid=fs.readFileSync(output);
  await assert.rejects(ensureEnhancedImage({output,width:64,height:64,generate:async temporary=>{fs.writeFileSync(temporary,'partial');throw Error('interrupted');}}),/interrupted/);
  assert.deepEqual(fs.readFileSync(output),valid);
  assert.deepEqual(fs.readdirSync(root),['image.sr2.png']);
  await assert.rejects(ensureEnhancedImage({output,width:64,height:64,generate}),/dimensions/);
  assert.deepEqual(fs.readFileSync(output),valid);assert.equal(fs.readdirSync(root).length,1);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
