import fs from 'node:fs';
import path from 'node:path';
import { presidentVoiceReference } from '../../../create-story/president-voice.mjs';
import { getNpcVoice, saveNpcVoice, setNpcVoiceScope, analyzeNpcVoice, generateNpcReference, npcAnalysisModel } from '../../../create-story/npc-voice-design.mjs';
import { getProduction, productionInputStory, getVoiceScriptRun } from './production.mjs';
import { loadWorkspace } from './workspaces.mjs';
import { localFilesRoot } from './utils.mjs';

export function countLocalVoiceReferences(voiceDirectory) {
  return fs.existsSync(voiceDirectory)
    ? fs.readdirSync(voiceDirectory, { withFileTypes: true }).filter(entry => {
      const extension = path.extname(entry.name);
      if (!entry.isFile() || !/\.(flac|m4a|mp3|ogg|opus|wav)$/iu.test(extension)) return false;
      if (fs.statSync(path.join(voiceDirectory, entry.name)).size === 0) return false;
      const transcript = path.join(voiceDirectory, path.basename(entry.name, extension) + ".txt");
      return fs.existsSync(transcript) && Boolean(fs.readFileSync(transcript, "utf8").trim());
    }).length
    : 0;
}

const unavailableVoiceReasons = new Set([
  "download-source-missing", "download-source-unsupported", "japanese-voice-missing",
]);

export function isUnavailableVoiceReason(reason) {
  return unavailableVoiceReasons.has(reason);
}

export function automaticNpcSpeakerKeys(items) {
  const npcSpeakers = new Set();
  const characterRoot = path.join(localFilesRoot, "ba-characters");
  const collectiveMembers = new Set(items.flatMap(item =>
    item.resolution?.type === "collective" ? item.resolution.members ?? [] : []));
  for (const item of items) {
    if (Number.isSafeInteger(item.storyIndex)) continue;
    const { resolution, stableKey, characterName } = item;
    // Keep the identity mapping when the scan already established that this
    // target has no downloadable voice. A newly added local reference wins.
    const target = item.aliasTarget ?? stableKey;
    if (resolution?.type !== "character" || resolution.stableKey !== target ||
        !characterName || resolution.characterName !== characterName ||
        item.available !== false || !isUnavailableVoiceReason(item.reason) ||
        collectiveMembers.has(target)) continue;
    if (presidentVoiceReference(target, characterRoot) ||
        countLocalVoiceReferences(path.join(characterRoot, characterName, "语音"))) continue;
    npcSpeakers.add(target);
  }
  return npcSpeakers;
}

export function workspaceNpcAnalysisModel(workspaceId, selected) {
  const production = getProduction(workspaceId, { includeStory: false, includeHistory: false });
  const runId = production.voice.script.lastRunId;
  const scriptModel = runId ? getVoiceScriptRun(workspaceId, runId).model : '';
  return npcAnalysisModel(selected, scriptModel);
}

function npcVoiceEntry(item, automaticKeys, storyId) {
  const { resolution, sourceSpeaker, stableKey } = item;
  const automatic = resolution?.type === 'character' && automaticKeys.has(resolution.stableKey);
  if (!automatic && resolution?.type !== 'npc') return null;
  const speaker = automatic ? resolution.stableKey : sourceSpeaker || stableKey;
  return { options: { storyId, speaker }, item, automatic };
}

export function npcVoiceOptions(workspaceId, stableKey) {
  const workspace = loadWorkspace(workspaceId);
  const { items } = getProduction(workspaceId, { includeStory: false, includeHistory: false }).voice.speakers;
  const item = items.find(item => item.stableKey === stableKey);
  const entry = item && npcVoiceEntry(item, automaticNpcSpeakerKeys(items), workspace.identity.storyId);
  if (!entry) throw new Error('当前说话人未配置为 NPC');
  return entry;
}
function publicProfile(workspaceId, stableKey, profile) {
  const { audioPath, ...result } = profile;
  return { ...result, audioUrl: profile.audioReady ? `/api/workspaces/${encodeURIComponent(workspaceId)}/production/npc-voices/${encodeURIComponent(stableKey)}?audio=1&v=${profile.reference.audioFingerprint}` : null };
}
export function listNpcVoices(workspaceId) {
  const workspace = loadWorkspace(workspaceId);
  const { items } = getProduction(workspaceId, { includeStory: false, includeHistory: false }).voice.speakers;
  const automaticKeys = automaticNpcSpeakerKeys(items);
  const listed = new Set();
  const voices = [];
  for (const item of items) {
    const entry = npcVoiceEntry(item, automaticKeys, workspace.identity.storyId);
    if (!entry || (entry.automatic && listed.has(entry.options.speaker))) continue;
    if (entry.automatic) listed.add(entry.options.speaker);
    voices.push({
      stableKey: item.stableKey,
      characterName: item.resolution.characterName || item.characterName || item.sourceSpeaker,
      ...publicProfile(workspaceId, item.stableKey, getNpcVoice(entry.options)),
      sourceSpeaker: item.sourceSpeaker || entry.options.speaker,
    });
  }
  return voices;
}

export async function updateNpcVoice(workspaceId, stableKey, action, body = {}) {
  const { options, item } = npcVoiceOptions(workspaceId, stableKey);
  let result;
  if (action === 'scope') result = setNpcVoiceScope(options, body.scope);
  else if (action === 'save') result = saveNpcVoice(options, { description: body.description });
  else if (action === 'analyze') result = await analyzeNpcVoice(options, {
    model: workspaceNpcAnalysisModel(workspaceId, body.model),
    guidance: body.guidance,
    contextSpeaker: item.sourceSpeaker,
    story: productionInputStory(workspaceId, { includeCn: true, includeScript: true }), characterName: item.characterName,
  });
  else if (action === 'generate') result = await generateNpcReference(options);
  else throw new Error('Unsupported NPC voice action');
  return { ...publicProfile(workspaceId, stableKey, result), sourceSpeaker: item.sourceSpeaker || options.speaker };
}
