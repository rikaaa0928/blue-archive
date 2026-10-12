import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAssetFileServer } from './asset-file-server.mjs';

test('streams registered asset bytes with CORS without exposing arbitrary paths', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-asset-http-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.alloc(2 * 1024 * 1024, 123);
  const file = path.join(root, 'large.png');
  fs.writeFileSync(file, bytes);
  const assets = createAssetFileServer({ '.png': 'image/png' });
  const server = http.createServer((request, response) => assets.middleware(request, response, () => {
    response.statusCode = 404; response.end();
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const resource = new URL(assets.urlFor(file)).pathname;
  const response = await fetch(base + resource);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  const head = await fetch(base + resource, { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), String(bytes.length));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await fetch(base + '/__offline-assets/unregistered')).status, 404);
  assert.equal((await fetch(base + '/__offline-assets/%2e%2e%2fsecret')).status, 404);
});
