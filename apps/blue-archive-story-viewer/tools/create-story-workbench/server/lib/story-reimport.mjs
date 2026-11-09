import { getProduction } from './production.mjs';
import { voiceProviders, withVoiceOutput } from './voice-outputs.mjs';
import { activateVersion, createProductionVersion, loadWorkspace } from './workspaces.mjs';
import { listJobs, startJob } from './jobs.mjs';
import { listRunningBatches } from './batches.mjs';

export function startStoryReimport(workspaceId, { sourceMode, preserveVoice = false }, {
  runningJobs = listJobs, runningBatches = listRunningBatches, start = startJob,
} = {}) {
  if (!['jp', 'global'].includes(sourceMode)) throw new Error('重新导入必须选择日服或国际服数据源');
  const workspace = loadWorkspace(workspaceId);
  if (runningJobs(workspace.id).some(job => job.status === 'running')) {
    throw new Error('该章节有正在运行的任务，请结束后再重新导入');
  }
  const identity = workspace.identity;
  if (runningBatches().some(batch => batch.series?.type === identity.type &&
    (batch.items || []).some(item => String(item.storyId) === String(identity.storyId) &&
      String(item.directoryId || '') === String(identity.directoryId || '')))) {
    throw new Error('该章节正在批处理中，请结束批次后再重新导入');
  }
  let sourceCurrent = {};
  if (preserveVoice) {
    getProduction(workspace.id, { includeStory: false, includeHistory: false });
    sourceCurrent = Object.fromEntries(voiceProviders.map(provider => [provider,
      withVoiceOutput(provider, () => getProduction(workspace.id, { includeStory: false, includeHistory: false }).voice.tts.current)]));
  }
  const result = createProductionVersion(workspace.id, {
    label: `${preserveVoice ? "字幕换源" : "重新导入"}（${sourceMode === 'jp' ? '日服' : '国际服'}）`, freshImport: true, sourceMode,
  });
  try {
    const job = start(workspace.id, preserveVoice ? 'production-cn-reimport' : 'production-prepare', { sourceMode, ...(preserveVoice ? { sourceVersionId: workspace.activeVersionId, sourceCurrent } : {}) });
    return { workspaceId: workspace.id, version: result.version, job };
  } catch (error) {
    activateVersion(workspace.id, workspace.activeVersionId);
    throw error;
  }
}
