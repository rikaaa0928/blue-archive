import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export function normalizeAssetUrl(url) {
  return new URL(url, 'http://127.0.0.1:5184').href.replace(/\?t=\d+$/, '');
}

export function createAssetCache({ sharedDirectory, voiceDirectory, voiceUrls, request }) {
  const voices = new Set(voiceUrls.filter(Boolean).map(normalizeAssetUrl));
  const pending = new Map();
  return async function asset(url) {
    const absolute = new URL(url, 'http://127.0.0.1:5184').href;
    const normalized = normalizeAssetUrl(absolute);
    if (!pending.has(normalized)) {
      const work = (async () => {
        const voice = voices.has(normalized);
        const directory = voice ? voiceDirectory : sharedDirectory;
        fs.mkdirSync(directory, { recursive: true });
        const extension = path.extname(new URL(absolute).pathname) || '.bin';
        const file = path.join(directory, createHash('sha256').update(normalized).digest('hex') + extension);
        // Published story voices can be overwritten at the same URL. Never use
        // a previous recording's copy; keep this run's copy for playback/mixing.
        if (voice || !fs.existsSync(file) || fs.statSync(file).size === 0) {
          const response = await request.get(absolute, {
            timeout: 60000,
            ...(voice ? { headers: { 'Cache-Control': 'no-cache' } } : {}),
          });
          if (!response.ok()) throw new Error(`Asset HTTP ${response.status()}: ${absolute}`);
          fs.writeFileSync(file, await response.body());
        }
        return file;
      })();
      pending.set(normalized, work);
    }
    return pending.get(normalized);
  };
}
