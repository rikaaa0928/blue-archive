import path from 'node:path';
import { localFilesRoot, nowIso, readJson, writeJsonAtomic } from './utils.mjs';

const settingsPath = path.join(localFilesRoot, 'create-story', '_shared', 'source-defaults.json');

export function readSourceDefaults(file = settingsPath) {
  const settings = readJson(file, {});
  return { defaultSourceMode: ['jp', 'global'].includes(settings.defaultSourceMode) ? settings.defaultSourceMode : 'global' };
}

export function saveSourceDefaults(patch, file = settingsPath) {
  if (!['jp', 'global'].includes(patch?.defaultSourceMode)) throw new Error('默认数据源必须选择日服或国际服');
  const settings = { defaultSourceMode: patch.defaultSourceMode };
  writeJsonAtomic(file, { schemaVersion: 1, ...settings, updatedAt: nowIso() });
  return settings;
}
