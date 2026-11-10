import { readSourceDefaults } from './source-defaults.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { hasProduction, productionPaths } from './production.mjs';
import { getActiveVersion } from './workspaces.mjs';
import { readJson, workspaceDirectory } from './utils.mjs';

export const concreteSourceMode = value => ['jp', 'global'].includes(value) ? value : null;
export function normalizeBatchSourceMode(value = 'inherit') {
  if (!['inherit', 'jp', 'global'].includes(value)) throw new Error(`Unsupported batch sourceMode: ${value}`);
  return value;
}
export function normalizeChapterSources(value = {}, allowedIds) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('chapterSourceModes must be an object');
  return Object.fromEntries(Object.entries(value).map(([id, mode]) => {
    if (!allowedIds.has(id)) throw new Error(`Chapter outside batch: ${id}`);
    return [id, normalizeBatchSourceMode(mode)];
  }));
}

export function chapterSourceInfo(identity) {
  if (!fs.existsSync(path.join(workspaceDirectory(identity), 'workspace.json'))) return { prepared: false, sourceMode: null, versionId: null };
  const version = getActiveVersion(identity);
  if (!hasProduction(identity)) return { prepared: false, sourceMode: concreteSourceMode(version.sourceMode), choiceMode: concreteSourceMode(version.sourceMode), versionId: version.id };
  const paths = productionPaths(identity);
  const state = readJson(paths.state, {});
  const sourceMode = concreteSourceMode(state.base?.sourceMode) || concreteSourceMode(readJson(paths.baseStory, {}).sourceMode) ||
    (state.base?.source === 'raw-table-jp' ? 'jp' : state.base?.source === 'raw-table-plus-ba-l10n' ? 'global' : null);
  return { prepared: true, sourceMode, choiceMode: concreteSourceMode(state.base?.requestedSourceMode) || concreteSourceMode(version.sourceMode), versionId: version.id };
}
export const batchChapterIdentity = (batch, item) => ({ type: batch.series.type, storyId: item.storyId, directoryId: item.directoryId || '' });
export function batchSourceLocked(item, info) {
  return info.prepared || Boolean(item.startedAt || item.lastAction || item.status === 'running');
}

export function selectBatchSource({ batchMode = 'inherit', chapterMode, previousSourceMode, versionSourceMode, defaultSourceMode }) {
  const requested = chapterMode ?? batchMode;
  return concreteSourceMode(requested) || concreteSourceMode(versionSourceMode) || concreteSourceMode(previousSourceMode) || concreteSourceMode(defaultSourceMode) || 'auto';
}

export function previousChapterSource(batch, item, sourceInfo = chapterSourceInfo) {
  const context = batch.sourceContext ?? batch.items;
  let last = null;
  let chosen = null;
  const selected = new Map(batch.items.map(entry => [entry.storyId, entry]));
  for (const previous of [...context].filter(chapter => chapter.order < item.order).sort((a, b) => a.order - b.order)) {
    const info = sourceInfo(batchChapterIdentity(batch, previous));
    const saved = selected.get(previous.storyId);
    if (info.prepared) {
      if (concreteSourceMode(info.sourceMode)) last = info.sourceMode;
      if (concreteSourceMode(info.choiceMode)) chosen = info.choiceMode;
      continue;
    }
    const mode = saved ?
      batchSourceLocked(saved, info) && saved.sourceMode ? saved.sourceMode : selectBatchSource({
        batchMode: batch.params?.sourceMode, chapterMode: batch.params?.chapterSourceModes?.[previous.storyId],
        previousSourceMode: chosen || last, versionSourceMode: info.sourceMode,
      }) : info.sourceMode;
    if (concreteSourceMode(mode)) { last = mode; chosen = mode; }
  }
  return chosen || last;
}

export function describeBatchSource(batch, item, sourceInfo = chapterSourceInfo) {
  const info = sourceInfo(batchChapterIdentity(batch, item));
  const locked = batchSourceLocked(item, info);
  const effectiveSourceMode = info.prepared ? info.sourceMode : locked && item.sourceMode ? item.sourceMode : selectBatchSource({
    batchMode: batch.params?.sourceMode ?? 'inherit',
    chapterMode: batch.params?.chapterSourceModes?.[item.storyId],
    previousSourceMode: previousChapterSource(batch, item, sourceInfo),
    versionSourceMode: info.sourceMode,
    defaultSourceMode: readSourceDefaults().defaultSourceMode,
  });
  return { sourceLocked: locked, effectiveSourceMode, versionId: info.versionId };
}

export function patchBatchSources(batch, patch, sourceInfo = chapterSourceInfo) {
  const sourceMode = patch.sourceMode === undefined ? batch.params?.sourceMode ?? 'inherit' : normalizeBatchSourceMode(patch.sourceMode);
  const chapterSourceModes = { ...(batch.params?.chapterSourceModes ?? {}) };
  if (patch.chapterSourceModes !== undefined) {
    if (!patch.chapterSourceModes || typeof patch.chapterSourceModes !== 'object' || Array.isArray(patch.chapterSourceModes)) throw new Error('chapterSourceModes must be an object');
    for (const [id, mode] of Object.entries(patch.chapterSourceModes)) {
      const item = batch.items.find(item => item.storyId === id);
      if (!item) throw new Error(`Chapter outside batch: ${id}`);
      if (batchSourceLocked(item, sourceInfo(batchChapterIdentity(batch, item)))) throw new Error(`章节 ${id} 已经开始，不能修改数据源；请新建版本重新导入`);
      if (mode === 'follow' || mode === null) delete chapterSourceModes[id];
      else chapterSourceModes[id] = normalizeBatchSourceMode(mode);
    }
  }
  return { ...batch, params: { ...batch.params, sourceMode, chapterSourceModes } };
}
