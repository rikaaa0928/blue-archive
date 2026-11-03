import fs from 'node:fs';
import { readJson, writeJsonAtomic } from './utils.mjs';

// UI edits and the runner both update batch.json. Keep their short mutations
// atomic so a progress update cannot overwrite a pending chapter's source.
export function mutateBatch(file, transform) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + 3000;
  for (;;) {
    try { fs.mkdirSync(lock); fs.writeFileSync(`${lock}/pid`, String(process.pid)); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const pid = Number(fs.readFileSync(`${lock}/pid`, 'utf8'));
        try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') { fs.rmSync(lock, { recursive: true, force: true }); continue; } }
      } catch {}
      if (Date.now() >= deadline) throw new Error('批次状态正在更新，请稍后重试');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    const next = transform(readJson(file));
    writeJsonAtomic(file, next);
    return next;
  } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}
