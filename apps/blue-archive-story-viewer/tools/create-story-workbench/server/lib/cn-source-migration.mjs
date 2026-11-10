import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseScenarioScriptSpeakers } from '../../../create-story/scenario-script-speakers.mjs';
import { getProduction, productionPaths, recordSpeakerScan, scriptDigest } from './production.mjs';
import { voiceOutputSelection, voiceProviders, withVoiceOutput } from './voice-outputs.mjs';
import { jsonDigest, readJson, writeJsonAtomic, nowIso, storyDigest } from './utils.mjs';

function japaneseKey(story, row) {
  const text = String(row.TextJp || '').normalize('NFC').replace(/\r\n?/gu, '\n').trim();
  if (!text) return null;
  return JSON.stringify([Number(row.GroupId ?? story.GroupId ?? 0), Number(row.SelectionGroup || 0),
    parseScenarioScriptSpeakers(row).dialogueSpeaker, text]);
}

// A repeated phrase also needs unique neighbouring Japanese lines. Matching
// occurrence numbers alone can silently swap two different deliveries.
export function matchJapaneseRows(before, after) {
  const describe = story => {
    const keys = story.content.map(row => japaneseKey(story, row));
    const rows = keys.flatMap((key, index) => key ? [{ key, index }] : []);
    const groups = new Map();
    rows.forEach((row, position) => {
      const context = JSON.stringify([rows[position - 1]?.key || null,
        String(story.content[row.index].ScriptKr || ''), rows[position + 1]?.key || null]);
      const entries = groups.get(row.key) || [];
      entries.push({ index: row.index, context });
      groups.set(row.key, entries);
    });
    return groups;
  };
  const oldGroups = describe(before), newGroups = describe(after), mapping = new Map();
  for (const [key, rows] of newGroups) {
    const oldRows = oldGroups.get(key) || [];
    if (oldRows.length === 1 && rows.length === 1) {
      mapping.set(oldRows[0].index, rows[0].index);
      continue;
    }
    for (const row of rows) {
      const oldMatches = oldRows.filter(old => old.context === row.context);
      const newMatches = rows.filter(next => next.context === row.context);
      if (oldMatches.length === 1 && newMatches.length === 1) mapping.set(oldMatches[0].index, row.index);
    }
  }
  return mapping;
}

function remapIndices(values, mapping) {
  return (values || []).filter(index => mapping.has(Number(index))).map(index => mapping.get(Number(index)));
}

function migrateTask(task, index, targetDirectory, copied) {
  function visit(value) {
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
    if (typeof value !== 'string' || !/\.(mp3|wav|ogg|flac|m4a|opus)$/iu.test(value) || !fs.existsSync(value)) return value;
    if (!copied.has(value)) {
      const name = crypto.createHash('sha256').update(value).digest('hex').slice(0, 16) + '-' + path.basename(value);
      const destination = path.join(targetDirectory, name);
      fs.mkdirSync(targetDirectory, { recursive: true });
      fs.copyFileSync(value, destination);
      copied.set(value, destination);
    }
    return copied.get(value);
  }
  const next = visit(task);
  next.index = index;
  if (next.members) for (const member of Object.values(next.members)) member.index = index;
  return next;
}

export function migrateCnSourceVoices(workspace, sourceVersionId, sourceCurrent = {}) {
  const paths = productionPaths(workspace.id);
  const oldRoot = path.join(workspace.paths.root, 'versions', sourceVersionId, 'production');
  const before = readJson(path.join(oldRoot, 'base-story.json'));
  const after = readJson(paths.baseStory);
  const mapping = matchJapaneseRows(before, after);
  const matchedIndices = new Set(mapping.values());
  const unmatched = after.content.flatMap((row, index) => japaneseKey(after, row) && !matchedIndices.has(index) ? [index] : []);
  const oldState = readJson(path.join(oldRoot, 'state.json'));
  for (const [oldIndex, newIndex] of mapping) {
    if (before.content[oldIndex].VoiceJp) {
      after.content[newIndex].VoiceJp = before.content[oldIndex].VoiceJp;
      after.content[newIndex].VoiceJpGainDb = before.content[oldIndex].VoiceJpGainDb || 0;
    }
  }
  writeJsonAtomic(paths.baseStory, after);
  const initialState = readJson(paths.state);
  initialState.base.digest = storyDigest(after);
  initialState.base.baseline ||= {};
  initialState.base.baseline.preservedVoiceIndices = remapIndices(oldState.base.baseline?.preservedVoiceIndices, mapping);
  writeJsonAtomic(paths.state, initialState);
  const oldScript = readJson(path.join(oldRoot, 'tracks/voice/script.json'));
  const script = readJson(paths.script);
  for (const row of oldScript.rows) if (mapping.has(row.index)) script.rows[mapping.get(row.index)].text = row.text;
  script.sourceDigest = initialState.base.digest;
  script.ttsSkippedIndices = remapIndices(oldScript.ttsSkippedIndices, mapping);
  script.ttsForcedIndices = remapIndices(oldScript.ttsForcedIndices, mapping);
  script.digest = scriptDigest(script.rows, script.ttsSkippedIndices, script.ttsForcedIndices);
  script.approvedAt = unmatched.length ? null : oldScript.approvedAt;
  script.approvedDigest = script.approvedAt ? script.digest : null;
  script.approvalSource = script.approvedAt ? 'cn-source-migration' : null;
  const runId = `run-000001-${Date.now()}.json`;
  script.lastRunId = runId;
  writeJsonAtomic(path.join(paths.scriptRuns, runId), {
    schemaVersion: 1, generatedAt: nowIso(), model: "source-migration", rows: script.rows,
    afterDigest: script.digest, result: { sourceVersionId },
  });
  writeJsonAtomic(paths.script, script);

  const oldSpeakers = readJson(path.join(oldRoot, 'tracks/voice/speakers.json'), { items: [] });
  const items = oldSpeakers.items.flatMap(item => {
    if (Number.isInteger(item.storyIndex) && !mapping.has(item.storyIndex)) return [];
    const next = { ...item, storyIndices: remapIndices(item.storyIndices, mapping) };
    if (Number.isInteger(item.storyIndex)) {
      next.storyIndex = mapping.get(item.storyIndex);
      next.stableKey = `line:${next.storyIndex}`;
    }
    // Inference contexts refer to the old layout. Saved resolutions stay valid.
    delete next.inference;
    return [next];
  });
  recordSpeakerScan(workspace.id, items);
  const speakers = readJson(paths.speakers);
  speakers.scannedAt = unmatched.length ? null : oldSpeakers.scannedAt;
  writeJsonAtomic(paths.speakers, speakers);
  const references = readJson(path.join(oldRoot, 'tracks/voice/references.json'), readJson(paths.references));
  writeJsonAtomic(paths.references, references);
  const customCharacters = path.join(oldRoot, 'tracks/voice/custom-characters.json');
  if (fs.existsSync(customCharacters)) fs.copyFileSync(customCharacters, paths.customCharacters);
  for (const name of ['speaker-map.json', 'reference-selections.json']) {
    const resourceRoot = workspace.paths.resources;
    const versionFile = path.join(resourceRoot, sourceVersionId, name);
    const file = fs.existsSync(versionFile) ? versionFile
      : sourceVersionId === 'v001' ? path.join(resourceRoot, name) : versionFile;
    if (fs.existsSync(file)) {
      const target = path.join(resourceRoot, paths.workspace.activeVersionId, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(file, target);
    }
  }
  const selection = voiceOutputSelection(oldRoot);
  writeJsonAtomic(path.join(paths.sharedRoot, 'voice-outputs.json'), selection);
  const report = { sourceVersionId, matchedRows: mapping.size, unmatchedIndices: unmatched, outputs: {} };
  const providers = voiceProviders.filter(provider => {
    const manifestPath = provider === selection.legacyProvider
      ? path.join(oldRoot, 'tracks/voice/tts/manifest.json')
      : path.join(oldRoot, 'voice-outputs', provider, 'tts/manifest.json');
    return selection.providers.includes(provider) || fs.existsSync(manifestPath);
  });
  for (const provider of providers) withVoiceOutput(provider, () => {
    const target = productionPaths(workspace.id);
    const sourceRoot = provider === selection.legacyProvider ? oldRoot : path.join(oldRoot, 'voice-outputs', provider);
    const sourceTts = provider === selection.legacyProvider ? path.join(sourceRoot, 'tracks/voice/tts') : path.join(sourceRoot, 'tts');
    const manifest = readJson(path.join(sourceTts, 'manifest.json'), null);
    const oldVoice = readJson(path.join(sourceTts, 'story-with-voice.json'), before);
    const copied = new Map();
    if (manifest) {
      manifest.tasks = Object.fromEntries(Object.entries(manifest.tasks || {}).flatMap(([index, task]) => {
        const next = mapping.get(Number(index));
        return next === undefined ? [] : [[String(next), migrateTask(task, next, path.join(target.ttsRoot, 'inherited'), copied)]];
      }));
      manifest.storyPath = target.ttsInputStory;
      manifest.localFileRoot = path.join(target.ttsRoot, 'audio');
      writeJsonAtomic(target.ttsManifest, manifest);
    }
    const volume = readJson(path.join(sourceRoot, 'voice-volume.json'), null);
    if (volume) {
      volume.lines = Object.fromEntries(Object.entries(volume.lines || {}).flatMap(([index, gain]) =>
        mapping.has(Number(index)) ? [[mapping.get(Number(index)), gain]] : []));
      writeJsonAtomic(path.join(target.root, 'voice-volume.json'), volume);
    }
    const output = structuredClone(after);
    for (const [oldIndex, newIndex] of mapping) {
      output.content[newIndex].VoiceJp = oldVoice.content[oldIndex]?.VoiceJp || '';
      output.content[newIndex].VoiceJpGainDb = oldVoice.content[oldIndex]?.VoiceJpGainDb || 0;
    }
    writeJsonAtomic(target.ttsOutputStory, output);
    const current = getProduction(workspace.id, { includeStory: false, includeHistory: false });
    if (sourceCurrent[provider] && !unmatched.length) writeJsonAtomic(target.ttsState, {
      schemaVersion: 1, completedAt: nowIso(),
      inputs: { speakers: current.voice.speakers.digest, references: current.voice.references.digest,
        script: current.voice.script.digest, skipped: jsonDigest(current.voice.script.effectiveSkippedIndices) },
      storyDigest: storyDigest(output),
    });
    report.outputs[provider] = { tasks: Object.keys(manifest?.tasks || {}).length,
      audioFiles: copied.size, reusedVoices: output.content.filter(row => row.VoiceJp).length };
  });
  writeJsonAtomic(paths.baseStory, after);
  const state = readJson(paths.state);
  state.base.voiceMigration = report;
  state.voice.scriptGeneration = 1;
  // CN starts from the newly imported source. Its approval and history belong to
  // the new version, while the previous production remains available to switch to.
  writeJsonAtomic(paths.state, state);
  writeJsonAtomic(path.join(paths.sharedRoot, 'voice-migration.json'), report);
  return report;
}
