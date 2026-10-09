import fs from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';

export function startSvtEncoder({ width, height, fps, output, log }) {
  const help = execFileSync('ffmpeg', ['-hide_banner', '-h', 'encoder=libsvtav1'], { encoding: 'utf8' });
  if (!help.includes('Encoder libsvtav1')) throw new Error('FFmpeg does not include libsvtav1');
  const config = { encoder: 'libsvtav1', preset: 9, crf: 23, parallelism: 4, pixelFormat: 'yuv420p', prediction: 'low-delay' };
  const fd = fs.openSync(log, 'w');
  const child = spawn('ffmpeg', ['-y', '-hide_banner', '-f', 'rawvideo', '-pixel_format', 'rgba',
    '-video_size', `${width}x${height}`, '-framerate', String(fps), '-i', 'pipe:0', '-an',
    '-c:v', 'libsvtav1', '-preset', String(config.preset), '-crf', String(config.crf),
    '-svtav1-params', 'pred-struct=1:lp=4', '-g', String(Math.round(fps * 2)), '-pix_fmt', 'yuv420p',
    '-tag:v', 'av01', '-movflags', '+faststart', output], { stdio: ['pipe', 'ignore', fd] });
  fs.closeSync(fd);
  let failure, active = false, frames = 0, finished = false;
  child.stdin.on('error', error => { failure = error; });
  const done = new Promise(resolve => {
    child.on('error', error => { failure = error; resolve(); });
    child.on('close', code => { if (code !== 0) failure ??= new Error(`SVT-AV1 exited with ${code}; see ${log}`); resolve(); });
  });
  return {
    config,
    async frame(data, binary = true) {
      if (failure) throw failure;
      if (active || finished) throw new Error('Unexpected concurrent or late raw frame');
      const expected = width * height * 4;
      if (!binary || data.length !== expected + 4 || data.readUInt32LE(0) !== frames) throw new Error('Invalid raw frame message');
      active = true;
      try {
        await new Promise((resolve, reject) => child.stdin.write(data.subarray(4), error => error ? reject(error) : resolve()));
        frames++;
      } catch (error) { failure = error; throw error; }
      finally { active = false; }
    },
    async finish() {
      if (active) throw new Error('Raw frame transfer still active');
      finished = true;
      child.stdin.end();
      await done;
      if (failure) throw failure;
      return { frames, bytes: fs.statSync(output).size, config };
    },
    async close() {
      if (!finished) child.kill('SIGTERM');
      await done;
    },
  };
}
