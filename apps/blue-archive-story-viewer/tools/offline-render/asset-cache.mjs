import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export function normalizeAssetUrl(url) {
  return new URL(url, 'http://127.0.0.1:5184').href.replace(/\?t=\d+$/, '');
}

async function download(request, url, options, retryDelayMs) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await request.get(url, options);
      if (!response.ok()) {
        const error = new Error(`Asset HTTP ${response.status()}: ${url}`);
        error.transient = response.status() === 429 || response.status() >= 500;
        throw error;
      }
      return await response.body();
    } catch (error) {
      const transient = error.transient || /ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|socket hang up|Timeout.*exceeded/iu.test(error.message);
      if (!transient || attempt === 3) throw error;
      console.warn(`Retrying asset download (${attempt}/2): ${url}: ${error.message.split('\n')[0]}`);
      await delay(retryDelayMs * attempt);
    }
  }
}

export function createAssetCache({ sharedDirectory, voiceDirectory, voiceUrls, request, retryDelayMs = 500 }) {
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
          const body = await download(request, absolute, {
            timeout: 60000,
            ...(voice ? { headers: { 'Cache-Control': 'no-cache' } } : {}),
          }, retryDelayMs);
          fs.writeFileSync(file, body);
        }
        return file;
      })();
      pending.set(normalized, work);
    }
    return pending.get(normalized);
  };
}
