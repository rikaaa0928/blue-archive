import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const r2AssetFallbackBaseUrl = 'https://r2.rikaaa0928.moe/ba-story-viewer/assets';
const customAssetsPrefix = '/custom-assets/';

export function normalizeAssetUrl(url) {
  return new URL(url, 'http://127.0.0.1:5184').href.replace(/\?t=\d+$/, '');
}

export function resolveCustomAssetFile(url, customAssetsDirs = []) {
  if (!url || !customAssetsDirs.length) return '';
  let parsed;
  try {
    parsed = new URL(url, 'http://127.0.0.1:5184');
  } catch {
    return '';
  }
  const isLocalOrigin = ['127.0.0.1', 'localhost'].includes(parsed.hostname) && /^https?:$/i.test(parsed.protocol);
  if (!isLocalOrigin || !parsed.pathname.startsWith(customAssetsPrefix)) return '';
  const relPath = decodeURIComponent(parsed.pathname.slice(customAssetsPrefix.length));
  if (!relPath || relPath.includes('\0')) return '';
  for (const dir of customAssetsDirs) {
    const resolvedRoot = path.resolve(dir);
    const candidate = path.resolve(resolvedRoot, relPath);
    const rel = path.relative(resolvedRoot, candidate);
    if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  }
  return '';
}

export function buildR2FallbackUrls(url) {
  if (!url || url.startsWith(r2AssetFallbackBaseUrl)) return [];
  const spine42Marker = '/ba-all-data-spine42/';
  const legacyMarker = '/ba-all-data/';
  const candidates = [];
  const add = u => {
    if (u && u !== url && !candidates.includes(u)) candidates.push(u);
  };
  const spineVariants = rel => {
    const list = [rel, rel.toLowerCase()];
    const upper = rel.replace(
      /^spine\/((?:ch|np)\d+_spr)\/([^/?#]+)/iu,
      (_m, dir, file) => {
        const upDir = dir.replace(/^(ch|np)/iu, p => p.toUpperCase());
        const upFile = file.replace(/^(ch|np)/iu, p => p.toUpperCase());
        return `spine/${upDir}/${upFile}`;
      },
    );
    list.push(upper);
    return [...new Set(list)];
  };

  const spine42Idx = url.indexOf(spine42Marker);
  if (spine42Idx !== -1) {
    const base = url.slice(0, spine42Idx + spine42Marker.length);
    const rel = url.slice(spine42Idx + spine42Marker.length);
    for (const v of spineVariants(rel)) {
      add(`${base}${v}`);
      add(`${r2AssetFallbackBaseUrl}/spine42/${v}`);
      add(`${r2AssetFallbackBaseUrl}/${v}`);
    }
    return candidates;
  }
  const legacyIdx = url.indexOf(legacyMarker);
  if (legacyIdx !== -1) {
    const rel = url.slice(legacyIdx + legacyMarker.length);
    for (const v of spineVariants(rel)) {
      add(`${r2AssetFallbackBaseUrl}/${v}`);
      add(`${r2AssetFallbackBaseUrl}/spine42/${v}`);
    }
    return candidates;
  }
  return [];
}

async function downloadSingleUrl(request, url, options, retryDelayMs) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await request.get(url, options);
      if (!response.ok()) {
        const error = new Error(`Asset HTTP ${response.status()}: ${url}`);
        error.status = response.status();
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

async function download(request, url, options, retryDelayMs) {
  try {
    return await downloadSingleUrl(request, url, options, retryDelayMs);
  } catch (primaryError) {
    if (primaryError.status === 404) {
      for (const fallbackUrl of buildR2FallbackUrls(url)) {
        try {
          const body = await downloadSingleUrl(request, fallbackUrl, options, retryDelayMs);
          console.info(`[asset-cache R2 fallback] ${url} -> ${fallbackUrl}`);
          return body;
        } catch {}
      }
    }
    throw primaryError;
  }
}

export function createAssetCache({ sharedDirectory, voiceDirectory, voiceUrls, request, retryDelayMs = 500, customAssetsDirs = [] }) {
  const voices = new Set(voiceUrls.filter(Boolean).map(normalizeAssetUrl));
  const pending = new Map();
  return async function asset(url) {
    const localCustomFile = resolveCustomAssetFile(url, customAssetsDirs);
    if (localCustomFile) return localCustomFile;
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
