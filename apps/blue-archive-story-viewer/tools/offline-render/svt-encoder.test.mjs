import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startSvtEncoder } from './svt-encoder.mjs';
import { retimeMp4 } from './retime-mp4.mjs';
let available = false;
try { available = execFileSync('ffmpeg', ['-hide_banner', '-h', 'encoder=libsvtav1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).includes('Encoder libsvtav1'); } catch {}
test('SVT binary frames preserve ordering and support static span timing', { skip: !available }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'svt-export-'));
  const output = path.join(directory, 'video.mp4');
  const encoder = startSvtEncoder({ width: 64, height: 64, fps: 60, output, log: path.join(directory, 'encoder.log') });
  t.after(async () => { await encoder.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  await assert.rejects(encoder.frame(Buffer.alloc(12)), /Invalid raw frame/);
  await assert.rejects(encoder.frame(Buffer.alloc(64 * 64 * 4 + 4), false), /Invalid raw frame/);
  for (let index = 0; index < 12; index++) {
    const bytes = Buffer.alloc(64 * 64 * 4 + 4, index * 15);
    bytes.writeUInt32LE(index);
    for (let offset = 7; offset < bytes.length; offset += 4) bytes[offset] = 255;
    await encoder.frame(bytes);
  }
  assert.equal((await encoder.finish()).frames, 12);
  const probe = () => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_packets', '-show_streams', '-show_format', '-of', 'json', output], { encoding: 'utf8' }));
  const before = probe();
  assert.equal(before.streams[0].codec_name, 'av1');
  assert.equal(before.streams[0].pix_fmt, 'yuv420p');
  assert.equal(before.packets.length, 12);
  assert.ok(before.packets.every(packet => packet.pts === packet.dts));
  retimeMp4(output, [1, 60, ...Array(10).fill(1)], 60);
  const after = probe();
  assert.equal(after.packets.length, 12);
  assert.ok(Math.abs(Number(after.format.duration) - 71 / 60) < 1 / 60);
});
