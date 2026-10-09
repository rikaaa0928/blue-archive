import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {retimeMp4} from './retime-mp4.mjs';
import {validateVideo} from './video-validation.mjs';

test('variable-duration samples preserve decoded frames, timestamps and total duration',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ba-retime-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'sample.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=12','-frames:v','3','-c:v','libx264','-bf','0','-movflags','+faststart',file]);
  const hashes=()=>execFileSync('ffmpeg',['-v','error','-i',file,'-fps_mode','passthrough','-f','framemd5','-'],{encoding:'utf8'}).split('\n').filter(l=>l&&!l.startsWith('#')).map(l=>l.split(',').at(-1).trim());
  const original=hashes();retimeMp4(file,[12,6,6],12);assert.deepEqual(hashes(),original);
  const packets=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','packet=pts_time,duration_time','-of','json',file],{encoding:'utf8'})).packets;
  assert.deepEqual(packets.map(p=>Number(p.pts_time)),[0,1,1.5]);
  assert.deepEqual(packets.map(p=>Number(p.duration_time)),[1,.5,.5]);
  const probe=await validateVideo(file,2);assert.equal(probe.streams[0].nb_read_frames,'3');assert.equal(Number(probe.format.duration),2);
});
