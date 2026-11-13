import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

function inspectImage(file, width, height) {
  if (!fs.existsSync(file) || !fs.statSync(file).size) throw new Error(`Empty enhanced image: ${file}`);
  const data = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const info = data.streams?.[0];
  if (!info || info.width !== width || info.height !== height) throw new Error(`Invalid enhanced image dimensions: ${file}`);
  execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
  return info;
}

export async function ensureEnhancedImage({ output, width, height, generate, onInvalid = () => {} }) {
  if (fs.existsSync(output)) {
    try { return inspectImage(output, width, height); }
    catch (error) { onInvalid(error); }
  }
  const temporary = `${output}.${process.pid}.${randomUUID()}.tmp.png`;
  try {
    await generate(temporary);
    const info = inspectImage(temporary, width, height);
    // A failed or interrupted generation never publishes a partial cache file.
    fs.renameSync(temporary, output);
    return info;
  } finally { fs.rmSync(temporary, { force: true }); }
}
