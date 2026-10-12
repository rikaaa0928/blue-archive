import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export function createAssetFileServer(contentTypes) {
  const files = new Map();
  const prefix = '/__offline-assets/';
  return {
    urlFor(file) {
      const key = createHash('sha256').update(file).digest('hex');
      files.set(key, file);
      return `http://127.0.0.1:5184${prefix}${key}`;
    },
    middleware(request, response, next) {
      const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
      if (!pathname.startsWith(prefix)) return next();
      const file = files.get(pathname.slice(prefix.length));
      if (!file) { response.statusCode = 404; response.end(); return; }
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Content-Type', contentTypes[path.extname(file)] || 'application/octet-stream');
      response.setHeader('Content-Length', fs.statSync(file).size);
      response.setHeader('Cache-Control', 'no-store');
      if (request.method === 'HEAD') { response.end(); return; }
      const stream = fs.createReadStream(file);
      stream.on('error', error => response.destroy(error));
      response.on('close', () => stream.destroy());
      stream.pipe(response);
    },
  };
}
