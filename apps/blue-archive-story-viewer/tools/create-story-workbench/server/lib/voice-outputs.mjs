import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { readJson, writeJsonAtomic } from './utils.mjs';

const context = new AsyncLocalStorage();
export const voiceProviders = ['zerotts', 'gufo'];
export function normalizeVoiceProviders(providers) {
  if (!Array.isArray(providers) || !providers.length || providers.some(value => !voiceProviders.includes(value))) {
    throw new Error('Select ZeroTTS, GUFO, or both');
  }
  return [...new Set(providers)];
}
export function withVoiceOutput(provider, operation) {
  if (provider != null && !voiceProviders.includes(provider)) throw new Error('Invalid voice output provider');
  return context.run(provider || null, operation);
}
export function enterVoiceOutput(provider) {
  if (!voiceProviders.includes(provider)) throw new Error('Invalid voice output provider');
  context.enterWith(provider);
}
export function hasVoiceOutputContext() { return Boolean(context.getStore()); }
export function voiceOutputSelection(root) {
  const legacy = readJson(path.join(root, 'tracks/voice/tts/manifest.json'), {});
  const stored = readJson(path.join(root, 'voice-outputs.json'), null);
  const baseline = readJson(path.join(root, 'base-story.json'), {});
  const state = readJson(path.join(root, 'state.json'), {});
  const inheritedProvider = voiceProviders.includes(baseline.voiceProvider) ? baseline.voiceProvider
    : state.base?.baseline?.adopted && baseline.content?.some(row => String(row.VoiceJp || '').trim()) ? 'zerotts' : null;
  const legacyProvider = stored?.legacyProvider || (voiceProviders.includes(legacy.provider) ? legacy.provider
    : Object.keys(legacy).length ? 'zerotts' : inheritedProvider || 'gufo');
  const providers = stored ? normalizeVoiceProviders(stored.providers) : [legacyProvider];
  return { providers, legacyProvider, activeProvider: providers.includes(stored?.activeProvider) ? stored.activeProvider : providers[0] };
}
export function saveVoiceOutputSelection(root, patch) {
  const previous = voiceOutputSelection(root);
  const providers = patch.providers === undefined ? previous.providers : normalizeVoiceProviders(patch.providers);
  const activeProvider = patch.activeProvider || (providers.includes(previous.activeProvider) ? previous.activeProvider : providers[0]);
  if (!providers.includes(activeProvider)) throw new Error('Active voice output must be selected');
  const next = { ...previous, providers, activeProvider };
  writeJsonAtomic(path.join(root, 'voice-outputs.json'), next);
  return next;
}
export function scopeVoiceOutputPaths(paths) {
  const selection = voiceOutputSelection(paths.root);
  const provider = context.getStore() || selection.activeProvider;
  const isolated = provider !== selection.legacyProvider;
  const root = isolated ? path.join(paths.root, 'voice-outputs', provider) : paths.root;
  const result = { ...paths, sharedRoot: paths.root, root, voiceProvider: provider, voiceSelection: selection, isolatedVoiceOutput: isolated };
  if (!isolated) return result;
  const ttsRoot = path.join(root, 'tts');
  Object.assign(result, {
    ttsRoot, ttsInputStory: path.join(ttsRoot, 'input-story.json'), ttsOutputStory: path.join(ttsRoot, 'story-with-voice.json'),
    ttsManifest: path.join(ttsRoot, 'manifest.json'), ttsState: path.join(ttsRoot, 'state.json'),
    ttsSpeakerConfig: path.join(ttsRoot, 'speaker-config.json'), ttsReferenceSelections: path.join(ttsRoot, 'reference-selections.json'),
    assemblyRoot: path.join(root, 'assembly'), assemblyStory: path.join(root, 'assembly/story.json'), assemblyManifest: path.join(root, 'assembly/manifest.json'),
    recording: path.join(root, 'recording.json'), preview: path.join(root, 'preview.json'),
  });
  return result;
}

export async function runVoiceOutputOperations(providers, operation, { parallel = true } = {}) {
  const selected = normalizeVoiceProviders(providers);
  const settled = [];
  if (parallel) settled.push(...await Promise.allSettled(selected.map(provider => Promise.resolve().then(() => withVoiceOutput(provider, () => operation(provider))))));
  else for (const provider of selected) {
    try { settled.push({ status: 'fulfilled', value: await withVoiceOutput(provider, () => operation(provider)) }); }
    catch (reason) { settled.push({ status: 'rejected', reason }); }
  }
  const failures = settled.flatMap((result, index) => result.status === 'rejected' ? [new Error(`${selected[index]}: ${result.reason?.message || result.reason}`)] : []);
  if (failures.length) throw new AggregateError(failures, failures.map(error => error.message).join('; '));
  return Object.fromEntries(selected.map((provider, index) => [provider, settled[index].value]));
}
