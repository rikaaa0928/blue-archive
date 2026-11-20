import { getNpcVoice, saveNpcVoice, setNpcVoiceScope, analyzeNpcVoice, generateNpcReference, npcAnalysisModel } from '../../../create-story/npc-voice-design.mjs';
import { getProduction, productionInputStory, getVoiceScriptRun } from './production.mjs';
import { loadWorkspace } from './workspaces.mjs';

export function workspaceNpcAnalysisModel(workspaceId, selected) {
  const production = getProduction(workspaceId, { includeStory: false, includeHistory: false });
  const runId = production.voice.script.lastRunId;
  const scriptModel = runId ? getVoiceScriptRun(workspaceId, runId).model : '';
  return npcAnalysisModel(selected, scriptModel);
}

export function npcVoiceOptions(workspaceId, stableKey) {
  const workspace = loadWorkspace(workspaceId);
  const production = getProduction(workspaceId, { includeStory: false, includeHistory: false });
  const item = production.voice.speakers.items.find(item => item.stableKey === stableKey && item.resolution?.type === 'npc');
  if (!item) throw new Error('当前说话人未配置为 NPC');
  return { options: { storyId: workspace.identity.storyId, speaker: item.sourceSpeaker || item.stableKey }, item };
}
function publicProfile(workspaceId, stableKey, profile) {
  const { audioPath, ...result } = profile;
  return { ...result, audioUrl: profile.audioReady ? `/api/workspaces/${encodeURIComponent(workspaceId)}/production/npc-voices/${encodeURIComponent(stableKey)}?audio=1&v=${profile.reference.audioFingerprint}` : null };
}
export function listNpcVoices(workspaceId) {
  const production = getProduction(workspaceId, { includeStory: false, includeHistory: false });
  return production.voice.speakers.items.filter(item => item.resolution?.type === 'npc').map(item => {
    const { options } = npcVoiceOptions(workspaceId, item.stableKey);
    return { stableKey: item.stableKey, characterName: item.characterName || item.sourceSpeaker,
      ...publicProfile(workspaceId, item.stableKey, getNpcVoice(options)) };
  });
}
export async function updateNpcVoice(workspaceId, stableKey, action, body = {}) {
  const { options, item } = npcVoiceOptions(workspaceId, stableKey);
  let result;
  if (action === 'scope') result = setNpcVoiceScope(options, body.scope);
  else if (action === 'save') result = saveNpcVoice(options, { description: body.description });
  else if (action === 'analyze') result = await analyzeNpcVoice(options, {
    model: workspaceNpcAnalysisModel(workspaceId, body.model),
    guidance: body.guidance,
    story: productionInputStory(workspaceId, { includeCn: true, includeScript: true }), characterName: item.characterName,
  });
  else if (action === 'generate') result = await generateNpcReference(options);
  else throw new Error('Unsupported NPC voice action');
  return publicProfile(workspaceId, stableKey, result);
}
