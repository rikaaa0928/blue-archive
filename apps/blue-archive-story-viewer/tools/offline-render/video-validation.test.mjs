import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {probeVideo,validateVideo} from './video-validation.mjs';

test('single decode counts frames and rejects an unreadable output', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ba-video-validation-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'video.mp4');
  execFileSync('ffmpeg',['-y','-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=12:duration=2','-c:v','libx264',file]);
  const header=probeVideo(file);
  assert.equal(header.streams[0].nb_frames,"24");
  assert.equal(header.streams[0].nb_read_frames,undefined);
  const probe=await validateVideo(file,2);
  assert.equal(probe.streams[0].nb_read_frames,'24');
  assert.equal(probe.streams[0].r_frame_rate,'12/1');
  const broken=path.join(dir,'broken.mp4');fs.writeFileSync(broken,fs.readFileSync(file).subarray(0,100));
  await assert.rejects(()=>validateVideo(broken,2),/validation failed/);
});
