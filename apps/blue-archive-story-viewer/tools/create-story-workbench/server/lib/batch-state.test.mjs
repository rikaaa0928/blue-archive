import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

test('concurrent progress and source-setting writes do not restore an old queued snapshot', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-state-'));
  const file = path.join(root, 'batch.json');
  fs.writeFileSync(file, JSON.stringify({ status: 'queued', progress: 0, params: {} }));
  try {
    const run = mode => new Promise((resolve, reject) => {
      const source = `import {mutateBatch} from ${JSON.stringify(new URL('./batch-state.mjs', import.meta.url).href)};
        for(let i=0;i<20;i++)mutateBatch(process.argv[1], current=>process.argv[2]==='progress'
          ? {...current,status:'running',progress:current.progress+1}
          : {...current,params:{...current.params,sourceMode:'jp'}});`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', source, file, mode], { stdio: ['ignore', 'ignore', 'pipe'] });
      let error = ''; child.stderr.on('data', chunk => { error += chunk; });
      child.on('error', reject); child.on('close', code => code === 0 ? resolve() : reject(new Error(error)));
    });
    await Promise.all([run('progress'), run('sources')]);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.status, 'running');
    assert.equal(saved.progress, 20);
    assert.equal(saved.params.sourceMode, 'jp');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
