import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSerialProcessRunner } from './serial-process.mjs';

test('enhancement processes are serial while the parent event loop remains responsive', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-process-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const log = path.join(root, 'sequence.txt');
  const run = createSerialProcessRunner();
  const args = name => ['-e', `const fs=require('fs');const p=${JSON.stringify(log)};fs.appendFileSync(p,'${name} start\\n');setTimeout(()=>fs.appendFileSync(p,'${name} end\\n'),100);`];
  let complete = false;
  const work = Promise.all([run(process.execPath, args('first')), run(process.execPath, args('second'))]).then(() => { complete = true; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(complete, false);
  await work;
  assert.equal(fs.readFileSync(log, 'utf8'), 'first start\nfirst end\nsecond start\nsecond end\n');
});

test('failed processes reject without preventing subsequent enhancements', async () => {
  const run = createSerialProcessRunner();
  await assert.rejects(run(process.execPath, ['-e', 'process.exit(7)']), /failed \(7\)/);
  await run(process.execPath, ['-e', 'process.exit(0)']);
});
