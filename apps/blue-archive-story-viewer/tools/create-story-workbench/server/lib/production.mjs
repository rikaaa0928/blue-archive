import { presidentVoiceProfile } from '../../../create-story/president-voice.mjs';
import { readVoiceVolumes } from "./voice-volume.mjs";
import { scopeVoiceOutputPaths, saveVoiceOutputSelection, withVoiceOutput, hasVoiceOutputContext } from "./voice-outputs.mjs";
import { findImportedRenderVideo } from "./custom-stories.mjs";
import fs from "node:fs";
import path from "node:path";

import {
  findRecordingOptionPages,
  parseRecordingOptions,
} from "../../../create-story/recording-selections.mjs";
import { getPlayerCharacterId, readPlayerStudents } from "../../../create-story/ba-character-catalog.mjs";
import { parseScenarioScriptSpeakers } from "../../../create-story/scenario-script-speakers.mjs";
import { normalizeCollectiveMemberKeys } from "../../lib/collective-members.mjs";
import { updateGeneratedMainStoryIndex } from "../../../create-story/generate-main-story-index.mjs";

import {
  applyTtsSkipDecision,
  jsonDigest,
  localFilesRoot,
  nowIso,
  publicStoryPath,
  readJson,
  resolveTtsSkippedIndices,
  storyDigest,
  writeJsonAtomic,
} from "./utils.mjs";
import { loadWorkspace } from "./workspaces.mjs";

const schemaVersion = 1;

function pathsFor(identityOrId) {
  const workspace = loadWorkspace(identityOrId);
  const root = path.join(
    workspace.paths.root,
    "versions",
    workspace.activeVersionId,
    "production",
  );
  return scopeVoiceOutputPaths({
    workspace,
    root,
    state: path.join(root, "state.json"),
    baseStory: path.join(root, "base-story.json"),
    cn: path.join(root, "tracks", "cn", "current.json"),
    cnRuns: path.join(root, "tracks", "cn", "llm-runs"),
    cnEdits: path.join(root, "tracks", "cn", "edits"),
    speakers: path.join(root, "tracks", "voice", "speakers.json"),
    speakerEdits: path.join(root, "tracks", "voice", "speaker-edits"),
    customCharacters: path.join(root, "tracks", "voice", "custom-characters.json"),
    references: path.join(root, "tracks", "voice", "references.json"),
    referenceEdits: path.join(root, "tracks", "voice", "reference-edits"),
    script: path.join(root, "tracks", "voice", "script.json"),
    scriptRuns: path.join(root, "tracks", "voice", "script-runs"),
    scriptEdits: path.join(root, "tracks", "voice", "script-edits"),
    ttsRoot: path.join(root, "tracks", "voice", "tts"),
    ttsInputStory: path.join(root, "tracks", "voice", "tts", "input-story.json"),
    ttsOutputStory: path.join(root, "tracks", "voice", "tts", "story-with-voice.json"),
    ttsManifest: path.join(root, "tracks", "voice", "tts", "manifest.json"),
    ttsState: path.join(root, "tracks", "voice", "tts", "state.json"),
    ttsSpeakerConfig: path.join(root, "tracks", "voice", "tts", "speaker-config.json"),
    ttsReferenceSelections: path.join(root, "tracks", "voice", "tts", "reference-selections.json"),
    assemblyRoot: path.join(root, "assembly"),
    assemblyStory: path.join(root, "assembly", "story.json"),
    assemblyManifest: path.join(root, "assembly", "manifest.json"),
    preview: path.join(root, "preview.json"),
    branchDecisions: path.join(root, "branch-decisions.json"),
    branchEdits: path.join(root, "branch-edits"),
    recording: path.join(root, "recording.json"),
    eventIndex: path.join(root, "event-index.json"),
  });
}

function ensureProduction(identityOrId) {
  const paths = pathsFor(identityOrId);
  if (!fs.existsSync(paths.state)) {
    throw new Error("The independent-track production has not been prepared");
  }
  return paths;
}

function textRows(story, field) {
  return story.content.map((unit, index) => ({ index, text: String(unit[field] ?? "") }));
}

export function buildStoryCharacterNameReferences(story, characterTable = [], customCharacters = []) {
  const rowsById = new Map(characterTable.map(rawRow => {
    const row = rawRow?.Bytes ?? rawRow;
    return [Number(row?.CharacterName), row];
  }));
  const seen = new Set();
  const references = [];
  for (const unit of story?.content ?? []) {
    for (const stableKey of parseScenarioScriptSpeakers(unit).speakers) {
      if (seen.has(stableKey)) continue;
      seen.add(stableKey);
      const row = rowsById.get(getPlayerCharacterId(stableKey));
      if (!row) continue;
      references.push({
        stableKey,
        nameCn: String(row.NameCN ?? ""),
        nameJp: String(row.NameJP ?? ""),
        nameKr: String(row.NameKR ?? stableKey),
      });
    }
  }
  const byKey = new Map(references.map(item => [item.stableKey, item]));
  for (const item of customCharacters) byKey.set(item.stableKey, { ...item, custom: true });
  return [...byKey.values()];
}

function readCharacterReferenceTable() {
  const tablePath = path.join(
    localFilesRoot,
    "player-data",
    "ScenarioCharacterNameExcelTable.json",
  );
  const payload = readJson(tablePath, []);
  const rows = Array.isArray(payload)
    ? payload
    : payload.content ?? payload.DataList ?? [];
  return rows;
}

export function searchCharacterReferences(query, characterTable = readCharacterReferenceTable(), students = readPlayerStudents()) {
  const normalize = value => String(value || "").normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
  const needle = normalize(query).slice(0, 120);
  if (!needle) return [];
  const rows = characterTable.map(item => item?.Bytes ?? item);
  const byId = new Map(rows.map(row => [Number(row.CharacterName), row]));
  const studentsByJp = new Map(students.map(student => [student.name?.jp, student]));
  const keys = new Set([...rows.map(row => row.NameKR), "총학생회장", "총학생회장 언노운", "가짜 총학생회장", "가짜 총학생회장 언노운"]);
  const matches = [];
  for (const stableKey of keys) {
    if (!stableKey) continue;
    const row = byId.get(getPlayerCharacterId(stableKey));
    if (!row) continue;
    const profile = presidentVoiceProfile(stableKey);
    const characterName = String(profile?.characterName || row.NameCN || row.NameJP || "").trim();
    if (!characterName || /^[?？]+$/u.test(characterName)) continue;
    const nameCn = profile?.fake ? "伪会长" : characterName;
    const student = studentsByJp.get(row.NameJP);
    const fullNames = student ? ["cn", "tw", "jp"].map(language => `${student.familyName?.[language] || ""}${student.name?.[language] || ""}`) : [];
    const names = [nameCn, characterName, row.NameTW, row.NameJP, stableKey, ...fullNames, ...(student?.nickname || [])].map(normalize);
    const score = Math.min(...names.map(name => {
      if (name === needle) return 0;
      if (name.includes(needle)) return 1;
      let position = 0;
      for (const char of name) if (char === needle[position]) position++;
      return position === needle.length ? 2 : Infinity;
    }));
    if (Number.isFinite(score)) matches.push({ stableKey, nameCn, nameJp: row.NameJP || "", characterName, score });
  }
  return matches.sort((a, b) => a.score - b.score || a.nameCn.localeCompare(b.nameCn, "zh-CN") || a.stableKey.localeCompare(b.stableKey)).slice(0, 30).map(({ score, ...item }) => item);
}

export function addCustomCharacterReference(identityOrId, input, characterTable = readCharacterReferenceTable()) {
  const paths = ensureProduction(identityOrId);
  const stableKey = String(input?.stableKey || "").trim();
  if (!stableKey || stableKey.length > 120 || /[;\r\n]/u.test(stableKey)) throw new Error("请填写有效的韩文稳定 key");
  const row = characterTable.map(item => item?.Bytes ?? item).find(item => Number(item.CharacterName) === getPlayerCharacterId(stableKey));
  if (!row) throw new Error("角色库找不到此稳定 key，请检查拼写或先同步角色表");
  const profile = presidentVoiceProfile(stableKey);
  const characterName = String(profile?.characterName || row.NameCN || row.NameJP || "").trim();
  if (!characterName || /^[?？]+$/u.test(characterName)) throw new Error("此稳定 key 尚未关联具名角色，请使用目标角色的稳定 key");
  const nameCn = String(input.nameCn || "").trim() || (profile?.fake ? "伪会长" : characterName);
  if (nameCn.length > 120) throw new Error("角色中文名过长");
  const item = { stableKey, nameCn, nameJp: String(row.NameJP || ""), nameKr: String(row.NameKR || stableKey), characterName };
  const current = readJson(paths.customCharacters, { items: [] });
  const items = current.items.filter(existing => existing.stableKey !== stableKey);
  items.push(item);
  writeJsonAtomic(paths.customCharacters, { schemaVersion: 1, items, updatedAt: nowIso() });
  return getProduction(identityOrId, { includeStory: false });
}

function trackDigest(rows, extra = {}) {
  return jsonDigest({ rows: rows.map(row => [row.index, row.text]), ...extra });
}

export function scriptDigest(rows, ttsSkippedIndices = [], ttsForcedIndices = []) {
  return trackDigest(rows, {
    ttsSkippedIndices: [...ttsSkippedIndices].map(Number).sort((left, right) => left - right),
    ttsForcedIndices: [...ttsForcedIndices].map(Number).sort((left, right) => left - right),
  });
}

function structuralDigest(story) {
  return jsonDigest(story.content.map((unit, index) => [
    index,
    Number(unit.GroupId ?? story.GroupId ?? 0),
    String(unit.ScriptKr ?? ""),
    String(unit.TextJp ?? ""),
    Number(unit.SelectionGroup ?? 0),
  ]));
}

function nextRecordPath(directory, prefix) {
  fs.mkdirSync(directory, { recursive: true });
  const next = fs.readdirSync(directory)
    .map(name => new RegExp(`^${prefix}(\\d{6})-`, "u").exec(name))
    .filter(Boolean)
    .reduce((max, match) => Math.max(max, Number(match[1])), 0) + 1;
  return path.join(
    directory,
    `${prefix}${String(next).padStart(6, "0")}-${Date.now()}.json`,
  );
}

function appendRecord(directory, prefix, value) {
  const recordPath = nextRecordPath(directory, prefix);
  writeJsonAtomic(recordPath, value);
  return path.basename(recordPath);
}

function listRecords(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory)
    .filter(name => name.endsWith(".json"))
    .sort()
    .map(name => ({ id: name.replace(/\.json$/u, ""), ...readJson(path.join(directory, name)) }));
}

function findRecord(directory, id, label) {
  const normalizedId = String(id ?? "").replace(/\.json$/u, "");
  const record = listRecords(directory).find(candidate => candidate.id === normalizedId);
  if (!record) throw new Error(`${label} does not exist: ${id}`);
  return record;
}

function rowsForGenerationRun(paths, run, field, label) {
  const baseStory = readJson(paths.baseStory);
  const rows = Array.isArray(run.rows) && run.rows.length === baseStory.content.length
    ? run.rows.map((row, index) => ({ index, text: String(row?.text ?? "") }))
    : textRows(baseStory, field).map(row => ({
      ...row,
      text: field === "TextJpVoice"
        ? row.text || String(baseStory.content[row.index]?.TextJp ?? "")
        : row.text,
    }));
  if (!Array.isArray(run.rows)) {
    const changes = Array.isArray(run.result?.netChanges)
      ? run.result.netChanges
      : Array.isArray(run.result?.changes) ? run.result.changes : [];
    for (const change of changes) {
      const index = Number(change.index);
      if (!Number.isSafeInteger(index) || !rows[index]) {
        throw new Error(`${label} ${run.id} contains an invalid story index: ${change.index}`);
      }
      rows[index] = { index, text: String(change.after ?? "") };
    }
  }
  const digests = new Set([trackDigest(rows), scriptDigest(rows)]);
  if (run.afterDigest && !digests.has(run.afterDigest)) {
    throw new Error(`${label} ${run.id} cannot be reconstructed from its saved changes`);
  }
  return rows;
}

function cnRowsForRun(paths, run) {
  return rowsForGenerationRun(paths, run, "TextCn", "CN run");
}

function voiceScriptRowsForRun(paths, run) {
  return rowsForGenerationRun(paths, run, "TextJpVoice", "Voice-script run");
}

function writeState(paths, state) {
  writeJsonAtomic(paths.state, { ...state, updatedAt: nowIso() });
}

function readState(paths) {
  return readJson(paths.state);
}

function validateRows(baseStory, changes, fieldName) {
  if (!Array.isArray(changes) || !changes.length) {
    throw new Error("At least one changed line is required");
  }
  const seen = new Set();
  return changes.map(change => {
    const index = Number(change.index);
    const text = String(change.text ?? "");
    if (!Number.isSafeInteger(index) || index < 0 || !baseStory.content[index]) {
      throw new Error(`Invalid ${fieldName} story index: ${change.index}`);
    }
    if (seen.has(index)) throw new Error(`Duplicate ${fieldName} story index: ${index}`);
    seen.add(index);
    return { index, text };
  });
}

function mergeRowsIntoStory(story, rows, field) {
  for (const row of rows) {
    if (story.content[row.index]) story.content[row.index][field] = row.text;
  }
}

export function inspectAssembly(story) {
  const errors = [];
  const choices = findRecordingOptionPages(story.content).map(page => {
    const unit = story.content[page.storyIndex];
    const jpByGroup = new Map(parseRecordingOptions(unit.TextJp)
      .map(option => [option.selectionGroup, option.text]));
    const options = page.options.map(option => {
      const responseIndex = option.selectionGroup > 0
        ? story.content.findIndex((candidate, candidateIndex) =>
          candidateIndex > page.storyIndex &&
          Number(candidate.SelectionGroup) === option.selectionGroup)
        : -1;
      if (option.selectionGroup > 0 && responseIndex < 0) {
        errors.push(
          `选择页 #${page.storyIndex} 的 SelectionGroup ${option.selectionGroup} 没有响应入口`,
        );
      }
      return {
        ...option,
        textJp: jpByGroup.get(option.selectionGroup) ?? "",
        responseIndex: responseIndex < 0 ? null : responseIndex,
        key: `${page.storyIndex}:${option.selectionGroup}`,
      };
    });
    return { index: page.storyIndex, options };
  });
  story.content.forEach((unit, index) => {
    if (!unit || typeof unit !== "object") errors.push(`第 ${index} 行不是剧情对象`);
  });
  return { errors, choices };
}

export function resolveRecordingBranches(branches, choices) {
  const defaultSelectionGroups = { ...branches.defaultSelectionGroups };
  for (const choice of choices) {
    const options = choice.options.filter(option => option.selectionGroup > 0);
    if (options.length && !options.some(option =>
      option.selectionGroup === Number(defaultSelectionGroups[choice.index]))) {
      defaultSelectionGroups[choice.index] = options[0].selectionGroup;
    }
  }
  return { ...branches, defaultSelectionGroups };
}

export function productionPaths(identityOrId) {
  return pathsFor(identityOrId);
}

export function initializeProduction(identityOrId, baseStory, metadata = {}, options = {}) {
  if (!baseStory || !Array.isArray(baseStory.content)) {
    throw new Error("A complete normalized base story is required");
  }
  const paths = pathsFor(identityOrId);
  if (fs.existsSync(paths.state)) {
    throw new Error(
      `Production ${paths.workspace.activeVersionId} already exists; create a new production version to restart`,
    );
  }
  fs.mkdirSync(paths.root, { recursive: true });
  const createdAt = nowIso();
  const approveCnBaseline = Boolean(options.approveCnBaseline);
  const approveVoiceScriptBaseline = Boolean(options.approveVoiceScriptBaseline);
  const cnRows = textRows(baseStory, "TextCn");
  const scriptRows = textRows(baseStory, "TextJpVoice").map(row => ({
    ...row,
    text: row.text || String(baseStory.content[row.index]?.TextJp ?? ""),
  }));
  const cn = {
    schemaVersion,
    sourceDigest: storyDigest(baseStory),
    rows: cnRows,
    digest: trackDigest(cnRows),
    approvedAt: approveCnBaseline ? createdAt : null,
    approvedDigest: approveCnBaseline ? trackDigest(cnRows) : null,
    approvalSource: approveCnBaseline ? "existing-viewer-baseline" : null,
    updatedAt: createdAt,
  };
  const script = {
    schemaVersion,
    sourceDigest: storyDigest(baseStory),
    rows: scriptRows,
    ttsSkippedIndices: [],
    ttsForcedIndices: [],
    digest: scriptDigest(scriptRows),
    approvedAt: approveVoiceScriptBaseline ? createdAt : null,
    approvedDigest: approveVoiceScriptBaseline ? scriptDigest(scriptRows) : null,
    approvalSource: approveVoiceScriptBaseline ? "existing-viewer-baseline" : null,
    updatedAt: createdAt,
  };
  writeJsonAtomic(paths.baseStory, baseStory);
  writeJsonAtomic(paths.cn, cn);
  writeJsonAtomic(paths.script, script);
  writeJsonAtomic(paths.speakers, {
    schemaVersion,
    sourceDigest: storyDigest(baseStory),
    scannedAt: null,
    items: [],
    digest: null,
  });
  writeJsonAtomic(paths.references, {
    schemaVersion,
    selections: {},
    preparedAt: null,
    digest: jsonDigest({}),
  });
  const state = {
    schemaVersion,
    createdAt,
    updatedAt: createdAt,
    base: {
      digest: storyDigest(baseStory),
      structuralDigest: structuralDigest(baseStory),
      rows: baseStory.content.length,
      ...metadata,
    },
    cn: { generation: 0 },
    voice: { speakerScan: 0, scriptGeneration: 0 },
  };
  writeState(paths, state);
  return getProduction(identityOrId, { includeStory: false });
}

export function hasProduction(identityOrId) {
  return fs.existsSync(pathsFor(identityOrId).state);
}

export function silentSpeakerIndices(story, items = []) {
  const silent = items.filter(item => item.resolution?.type === "silent");
  return story.content.flatMap((unit, index) => silent.some(item =>
    Number.isSafeInteger(item.storyIndex)
      ? item.storyIndex === index
      : parseScenarioScriptSpeakers(unit).dialogueSpeaker === item.sourceSpeaker,
  ) ? [index] : []);
}

export function getProduction(identityOrId, { includeStory = true, includeHistory = true } = {}) {
  const paths = ensureProduction(identityOrId);
  const state = readState(paths);
  const baseStory = readJson(paths.baseStory);
  const cn = readJson(paths.cn);
  const script = readJson(paths.script);
  const speakers = readJson(paths.speakers);
  const speakerStoryIndices = new Map();
  baseStory.content.forEach((unit, index) => {
    const speaker = parseScenarioScriptSpeakers(unit).dialogueSpeaker;
    if (!speaker) return;
    const indices = speakerStoryIndices.get(speaker) ?? [];
    indices.push(index);
    speakerStoryIndices.set(speaker, indices);
  });
  const speakerItems = speakers.items.map(item => ({
    ...item,
    storyIndices: Number.isSafeInteger(item.storyIndex)
      ? [item.storyIndex]
      : [...(speakerStoryIndices.get(item.sourceSpeaker) ?? [])],
  }));
  const references = effectiveReferences(readJson(paths.references), speakerItems);
  const speakerSkippedIndices = silentSpeakerIndices(baseStory, speakerItems);
  const effectiveSkippedIndices = [...new Set([...speakerSkippedIndices, ...resolveTtsSkippedIndices(
    { ...baseStory, content: baseStory.content.map((unit, index) => ({
      ...unit,
      TextJpVoice: script.rows[index]?.text ?? unit.TextJpVoice,
    })) },
    script,
  )])].sort((a, b) => a - b);
  const unresolvedSpeakers = speakerItems.filter(item => item.requiresHuman && !item.resolution);
  const assemblyManifest = readJson(paths.assemblyManifest, null);
  const currentInputs = {
    base: state.base.digest,
    cn: cn.digest,
    ...(cn.speakerNamesCn || assemblyManifest?.inputs?.cnSpeakerNames
      ? { cnSpeakerNames: cn.speakerNamesCn ? jsonDigest(cn.speakerNamesCn) : null }
      : {}),
    speakers: speakers.digest,
    references: references.digest,
    script: script.digest,
    skipped: jsonDigest(effectiveSkippedIndices),
  };
  const preview = readJson(paths.preview, null);
  const storedBranchDecisions = readJson(paths.branchDecisions, {
    defaultSelectionGroups: {}, checkedSelectionKeys: [], updatedAt: null,
  });
  const ttsManifest = readJson(paths.ttsManifest, null);
  const ttsState = readJson(paths.ttsState, null);
  const ttsOutputStory = readJson(paths.ttsOutputStory, null);
  const volume = readVoiceVolumes(paths, ttsManifest || {});
  if (volume.digest || assemblyManifest?.inputs?.voiceVolume) currentInputs.voiceVolume = volume.digest;
  const skippedIndices = new Set(effectiveSkippedIndices);
  const ttsTasks = Object.entries(ttsManifest?.tasks ?? {})
    .filter(([index]) => !skippedIndices.has(Number(index))).map(([, task]) => task);
  const ttsCompleted = ttsTasks.filter(task => String(task?.status).toUpperCase() === "COMPLETED").length;
  const ttsInputs = {
    speakers: speakers.digest,
    references: references.digest,
    script: script.digest,
    skipped: jsonDigest(effectiveSkippedIndices),
  };
  const ttsCurrent = Boolean(ttsState && Object.entries(ttsInputs)
    .every(([key, digest]) => ttsState.inputs?.[key] === digest));
  currentInputs.voice = ttsCurrent ? ttsState.storyDigest : null;
  const assemblyCurrent = Boolean(
    assemblyManifest &&
    Object.entries(currentInputs).every(([key, digest]) => assemblyManifest.inputs?.[key] === digest),
  );
  const assemblyStory = assemblyCurrent ? readJson(paths.assemblyStory) : null;
  const inspection = assemblyStory ? inspectAssembly(assemblyStory) : { errors: [], choices: [] };
  const branchDecisions = resolveRecordingBranches(storedBranchDecisions, inspection.choices);
  const publicPath = publicStoryPath(paths.workspace.identity);
  const publicStory = readJson(publicPath, null);
  const recording = readJson(paths.recording, null);
  const eventIndex = readJson(paths.eventIndex, null);
  const recordingCurrent = Boolean(
    assemblyCurrent && recording?.assemblyDigest === assemblyManifest?.storyDigest &&
    recording?.branchDigest === jsonDigest(branchDecisions) &&
    recording?.validation?.ffprobe === true &&
    (recording?.validation?.fullDecode === true || recording?.validation?.metadataOnly === true) &&
    recording?.output && fs.existsSync(recording.output),
  );
  const result = {
    state,
    paths: {
      root: paths.root,
      baseStory: paths.baseStory,
      assemblyStory: paths.assemblyStory,
    },
    base: {
      ...state.base,
      importedRecording: (() => {
        const imported = findImportedRenderVideo(paths.workspace.id);
        return imported ? { available: true, name: imported.name, size: imported.size } : null;
      })(),
    },
    cn: {
      ...cn,
      ready: Boolean(cn.approvedAt),
      generationCount: Number(state.cn?.generation ?? 0),
      editCount: listRecords(paths.cnEdits).length,
    },
    voice: {
      speakers: {
        ...speakers,
        items: speakerItems,
        characterNameReferences: buildStoryCharacterNameReferences(baseStory, readCharacterReferenceTable(), readJson(paths.customCharacters, { items: [] }).items),
        ready: Boolean(speakers.scannedAt && unresolvedSpeakers.length === 0),
        unresolvedCount: unresolvedSpeakers.length,
      },
      references: {
        ...references,
        ready: Boolean(references.preparedAt),
        editCount: listRecords(paths.referenceEdits).length,
      },
      script: {
        ...script,
        ready: Boolean(script.approvedAt),
        generationCount: Number(state.voice?.scriptGeneration ?? 0),
        editCount: listRecords(paths.scriptEdits).length,
        effectiveSkippedIndices,
        speakerSkippedIndices,
      },
      tts: {
        exists: Boolean(ttsManifest || ttsState),
        completed: ttsCompleted,
        total: ttsTasks.length,
        current: ttsCurrent,
        voiceStoryReady: Boolean(ttsOutputStory && ttsCurrent),
        manifestPath: paths.ttsManifest,
      },
    },
    assembly: {
      exists: Boolean(assemblyManifest && fs.existsSync(paths.assemblyStory)),
      current: assemblyCurrent,
      manifest: assemblyManifest,
      inspection,
    },
    preview: {
      ...preview,
      complete: Boolean(preview?.completedAt && recordingCurrent && assemblyCurrent &&
        preview.assemblyDigest === assemblyManifest?.storyDigest &&
        preview.branchDigest === jsonDigest(branchDecisions)),
      branches: branchDecisions,
    },
    publicArtifact: {
      path: publicPath,
      current: Boolean(publicStory && assemblyCurrent && storyDigest(publicStory) === assemblyManifest?.storyDigest),
    },
    recording: { ...recording, current: recordingCurrent },
    eventIndex: {
      ...eventIndex,
      current: Boolean(eventIndex?.assemblyDigest === assemblyManifest?.storyDigest &&
        publicStory && storyDigest(publicStory) === assemblyManifest?.storyDigest),
    },
  };
  if (includeHistory) {
    result.cn.llmRuns = listRecords(paths.cnRuns).map(({ rows, ...run }) => ({
      ...run,
      rowCount: Array.isArray(rows) ? rows.length : state.base.rows,
    }));
    result.cn.edits = listRecords(paths.cnEdits);
    result.voice.speakers.edits = listRecords(paths.speakerEdits);
    result.voice.references.edits = listRecords(paths.referenceEdits);
    result.voice.script.llmRuns = listRecords(paths.scriptRuns).map(({ rows, ...run }) => ({
      ...run,
      rowCount: Array.isArray(rows) ? rows.length : state.base.rows,
    }));
    result.voice.script.edits = listRecords(paths.scriptEdits);
  }
  if (includeStory) {
    result.story = baseStory.content.map((unit, index) => ({
      index,
      ScriptKr: String(unit.ScriptKr ?? ""),
      TextJp: String(unit.TextJp ?? ""),
      TextTw: String(unit.TextTw ?? ""),
      TextCn: cn.rows[index]?.text ?? "",
      TextJpVoice: script.rows[index]?.text ?? "",
      VoiceJp: String(unit.VoiceJp ?? ""),
    }));
  }
  result.voiceOutput = { provider: paths.voiceProvider, ...paths.voiceSelection };
  if (!hasVoiceOutputContext()) {
    result.voice.outputs = Object.fromEntries(paths.voiceSelection.providers.map(provider => {
      const item = withVoiceOutput(provider, () => getProduction(identityOrId, { includeStory: false, includeHistory: false }));
      return [provider, { tts: item.voice.tts, assembly: item.assembly, recording: item.recording, preview: item.preview }];
    }));
    const outputs = Object.values(result.voice.outputs);
    result.voice.tts.allReady = outputs.every(item => item.tts.voiceStoryReady);
    result.assembly.allCurrent = outputs.every(item => item.assembly.current);
    result.recording.allCurrent = outputs.every(item => item.recording.current);
  }
  return result;
}

export function configureVoiceOutputs(identityOrId, patch) {
  const paths = ensureProduction(identityOrId);
  saveVoiceOutputSelection(paths.sharedRoot, patch);
  return getProduction(identityOrId, { includeStory: false });
}

export function recordCnGeneration(identityOrId, story, result, options = {}) {
  const paths = ensureProduction(identityOrId);
  const state = readState(paths);
  const baseStory = readJson(paths.baseStory);
  if (structuralDigest(story) !== state.base.structuralDigest) {
    throw new Error("CN generation changed the base story structure");
  }
  const previous = readJson(paths.cn);
  const rows = textRows(story, "TextCn");
  const generatedAt = nowIso();
  const run = {
    schemaVersion,
    generatedAt,
    model: options.model ?? result.model ?? "",
    guidance: String(options.guidance ?? ""),
    beforeDigest: previous.digest,
    afterDigest: scriptDigest(rows),
    rows,
    speakerNamesCn: story.speakerNamesCn,
    result,
  };
  const runId = appendRecord(paths.cnRuns, "run-", run);
  writeJsonAtomic(paths.cn, {
    ...previous,
    rows,
    speakerNamesCn: run.speakerNamesCn,
    digest: run.afterDigest,
    approvedAt: null,
    approvedDigest: null,
    approvalSource: null,
    lastRunId: runId,
    updatedAt: generatedAt,
  });
  writeState(paths, {
    ...state,
    cn: { ...state.cn, generation: Number(state.cn?.generation ?? 0) + 1 },
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function getCnRun(identityOrId, runId) {
  const paths = ensureProduction(identityOrId);
  const run = findRecord(paths.cnRuns, runId, "CN generation run");
  return { ...run, rows: cnRowsForRun(paths, run) };
}

export function approveCn(identityOrId, runId = "", note = "") {
  const paths = ensureProduction(identityOrId);
  const current = readJson(paths.cn);
  if (!current.lastRunId) throw new Error("Run the two-pass CN generation before approval");
  const selected = getCnRun(identityOrId, runId || current.lastRunId);
  const approvedAt = nowIso();
  writeJsonAtomic(paths.cn, {
    ...current,
    rows: selected.rows,
    speakerNamesCn: selected.speakerNamesCn,
    digest: selected.afterDigest,
    lastRunId: selected.id,
    selectedRunId: selected.id,
    approvedRunId: selected.id,
    approvedAt,
    approvedDigest: selected.afterDigest,
    approvalSource: "llm-run",
    approvalNote: String(note ?? "").trim(),
    updatedAt: approvedAt,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function revokeCnApproval(identityOrId) {
  const paths = ensureProduction(identityOrId);
  const current = readJson(paths.cn);
  if (!current.approvedAt) throw new Error("The CN candidate has not been approved");
  const selected = getCnRun(
    identityOrId,
    current.approvedRunId || current.selectedRunId || current.lastRunId,
  );
  const editFiles = fs.existsSync(paths.cnEdits)
    ? fs.readdirSync(paths.cnEdits).filter(name => name.endsWith(".json"))
    : [];
  for (const name of editFiles) fs.unlinkSync(path.join(paths.cnEdits, name));
  const revokedAt = nowIso();
  writeJsonAtomic(paths.cn, {
    ...current,
    rows: selected.rows,
    speakerNamesCn: selected.speakerNamesCn,
    digest: selected.afterDigest,
    lastRunId: selected.id,
    selectedRunId: selected.id,
    approvedRunId: null,
    approvedAt: null,
    approvedDigest: null,
    approvalSource: null,
    approvalNote: "",
    lastEditId: null,
    approvalRevokedAt: revokedAt,
    revokedApprovedRunId: selected.id,
    clearedEditCount: editFiles.length,
    updatedAt: revokedAt,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function editCn(identityOrId, changes, note) {
  const paths = ensureProduction(identityOrId);
  const baseStory = readJson(paths.baseStory);
  const normalized = validateRows(baseStory, changes, "CN edit");
  const reason = String(note ?? "").trim();
  if (!reason) throw new Error("A CN edit note is required");
  const current = readJson(paths.cn);
  if (!current.approvedAt) throw new Error("Approve the overall CN result before fine-tuning");
  const rows = structuredClone(current.rows);
  const edits = [];
  for (const change of normalized) {
    const before = String(rows[change.index]?.text ?? "");
    if (before === change.text) continue;
    rows[change.index] = { index: change.index, text: change.text };
    edits.push({ index: change.index, before, after: change.text });
  }
  if (!edits.length) throw new Error("The CN edit does not change any text");
  const editedAt = nowIso();
  const editId = appendRecord(paths.cnEdits, "edit-", {
    schemaVersion,
    editedAt,
    note: reason,
    beforeDigest: current.digest,
    afterDigest: trackDigest(rows),
    changes: edits,
  });
  writeJsonAtomic(paths.cn, {
    ...current,
    rows,
    digest: trackDigest(rows),
    lastEditId: editId,
    updatedAt: editedAt,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function recordVoiceScriptGeneration(identityOrId, story, result, options = {}) {
  const paths = ensureProduction(identityOrId);
  const state = readState(paths);
  const baseStory = readJson(paths.baseStory);
  if (structuralDigest(story) !== state.base.structuralDigest) {
    throw new Error("Voice-script generation changed the base story structure");
  }
  const previous = readJson(paths.script);
  const rows = textRows(story, "TextJpVoice");
  const generatedAt = nowIso();
  const run = {
    schemaVersion,
    generatedAt,
    model: String(options.model ?? ""),
    guidance: String(options.guidance ?? ""),
    voiceProfile: options.voiceProfile || "standard",
    voiceScriptRulesVersion: options.voiceScriptRulesVersion || "",
    beforeDigest: previous.digest,
    afterDigest: trackDigest(rows),
    rows,
    result,
  };
  const runId = appendRecord(paths.scriptRuns, "run-", run);
  writeJsonAtomic(paths.script, {
    ...previous,
    rows,
    ttsSkippedIndices: [],
    ttsForcedIndices: [],
    digest: run.afterDigest,
    approvedAt: null,
    approvedDigest: null,
    approvalSource: null,
    lastRunId: runId,
    updatedAt: generatedAt,
  });
  writeState(paths, {
    ...state,
    voice: {
      ...state.voice,
      scriptGeneration: Number(state.voice?.scriptGeneration ?? 0) + 1,
    },
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function approveVoiceScript(identityOrId, runId = "", note = "") {
  const paths = ensureProduction(identityOrId);
  const current = readJson(paths.script);
  if (!current.lastRunId) throw new Error("Generate the voice script before approval");
  const selected = getVoiceScriptRun(identityOrId, runId || current.lastRunId);
  const approvedAt = nowIso();
  writeJsonAtomic(paths.script, {
    ...current,
    rows: selected.rows,
    ttsSkippedIndices: [],
    ttsForcedIndices: [],
    digest: selected.afterDigest,
    lastRunId: selected.id,
    selectedRunId: selected.id,
    approvedRunId: selected.id,
    approvedAt,
    approvedDigest: selected.afterDigest,
    approvalSource: "llm-run",
    approvalNote: String(note ?? "").trim(),
    updatedAt: approvedAt,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function getVoiceScriptRun(identityOrId, runId) {
  const paths = ensureProduction(identityOrId);
  const run = findRecord(paths.scriptRuns, runId, "Voice-script generation run");
  return { ...run, rows: voiceScriptRowsForRun(paths, run) };
}

export function revokeVoiceScriptApproval(identityOrId) {
  const paths = ensureProduction(identityOrId);
  const current = readJson(paths.script);
  if (!current.approvedAt) throw new Error("The voice-script candidate has not been approved");
  const selected = getVoiceScriptRun(
    identityOrId,
    current.approvedRunId || current.selectedRunId || current.lastRunId,
  );
  const editFiles = fs.existsSync(paths.scriptEdits)
    ? fs.readdirSync(paths.scriptEdits).filter(name => name.endsWith(".json"))
    : [];
  for (const name of editFiles) fs.unlinkSync(path.join(paths.scriptEdits, name));
  const revokedAt = nowIso();
  writeJsonAtomic(paths.script, {
    ...current,
    rows: selected.rows,
    ttsSkippedIndices: [],
    ttsForcedIndices: [],
    digest: selected.afterDigest,
    lastRunId: selected.id,
    selectedRunId: selected.id,
    approvedRunId: null,
    approvedAt: null,
    approvedDigest: null,
    approvalSource: null,
    approvalNote: "",
    lastEditId: null,
    approvalRevokedAt: revokedAt,
    revokedApprovedRunId: selected.id,
    clearedEditCount: editFiles.length,
    updatedAt: revokedAt,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function editVoiceScript(identityOrId, changes, note) {
  const paths = ensureProduction(identityOrId);
  const baseStory = readJson(paths.baseStory);
  const normalized = validateRows(baseStory, changes, "voice-script edit");
  const reason = String(note ?? "").trim();
  if (!reason) throw new Error("A voice-script edit note is required");
  const current = readJson(paths.script);
  if (!current.approvedAt) throw new Error("Approve the overall voice script before fine-tuning");
  const rows = structuredClone(current.rows);
  const edits = [];
  for (const change of normalized) {
    const before = String(rows[change.index]?.text ?? "");
    if (before === change.text) continue;
    rows[change.index] = { index: change.index, text: change.text };
    edits.push({ index: change.index, before, after: change.text });
  }
  if (!edits.length) throw new Error("The voice-script edit does not change any text");
  const editedAt = nowIso();
  const digest = scriptDigest(
    rows,
    current.ttsSkippedIndices,
    current.ttsForcedIndices,
  );
  const editId = appendRecord(paths.scriptEdits, "edit-", {
    schemaVersion,
    editedAt,
    note: reason,
    beforeDigest: current.digest,
    afterDigest: digest,
    changes: edits,
  });
  writeJsonAtomic(paths.script, {
    ...current,
    rows,
    digest,
    lastEditId: editId,
    updatedAt: editedAt,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function setVoiceScriptSkip(identityOrId, indexValue, skipped, note = "") {
  const paths = ensureProduction(identityOrId);
  const baseStory = readJson(paths.baseStory);
  const current = readJson(paths.script);
  if (!current.approvedAt) throw new Error("Approve the overall voice script before fine-tuning");
  const index = Number(indexValue);
  if (!Number.isSafeInteger(index) || index < 0 || !baseStory.content[index]) {
    throw new Error("A valid voice-script index is required");
  }
  const story = {
    ...baseStory,
    content: baseStory.content.map((unit, rowIndex) => ({
      ...unit,
      TextJpVoice: current.rows[rowIndex]?.text ?? unit.TextJpVoice,
    })),
  };
  const decision = applyTtsSkipDecision(story, current, index, Boolean(skipped));
  const next = {
    ...current,
    ttsSkippedIndices: decision.ttsSkippedIndices,
    ttsForcedIndices: decision.ttsForcedIndices,
  };
  next.digest = scriptDigest(
    next.rows,
    next.ttsSkippedIndices,
    next.ttsForcedIndices,
  );
  const editedAt = nowIso();
  const editId = appendRecord(paths.scriptEdits, "edit-", {
    schemaVersion,
    editedAt,
    note: String(note ?? "").trim() || (skipped ? "标记为无语音" : "恢复 TTS"),
    beforeDigest: current.digest,
    afterDigest: next.digest,
    skipDecision: { index, skipped: Boolean(skipped) },
  });
  writeJsonAtomic(paths.script, { ...next, lastEditId: editId, updatedAt: editedAt });
  return getProduction(identityOrId, { includeStory: false });
}

export function recordSpeakerScan(identityOrId, items, metadata = {}) {
  const paths = ensureProduction(identityOrId);
  const state = readState(paths);
  const scannedAt = nowIso();
  const previous = readJson(paths.speakers, null);
  const previousByKey = new Map(previous?.sourceDigest === state.base.digest
    ? (previous.items ?? []).map(item => [item.stableKey, item]) : []);
  const normalizedItems = (items ?? []).map(item => {
    const saved = previousByKey.get(item.stableKey);
    // A new inference is a draft. An explicitly saved choice survives rescans.
    return saved?.resolution && saved.resolvedAt && saved.sourceSpeaker === item.sourceSpeaker
      ? { ...item, resolution: saved.resolution, resolvedAt: saved.resolvedAt }
      : { ...item };
  });
  const artifact = {
    schemaVersion,
    sourceDigest: state.base.digest,
    scannedAt,
    items: normalizedItems,
    digest: jsonDigest(normalizedItems),
    ...metadata,
  };
  writeJsonAtomic(paths.speakers, artifact);
  writeState(paths, {
    ...state,
    voice: { ...state.voice, speakerScan: Number(state.voice?.speakerScan ?? 0) + 1 },
  });
  return getProduction(identityOrId, { includeStory: false });
}

function normalizeSpeakerResolution(item, resolution) {
  const type = String(resolution?.type ?? "");
  if (type === "silent") return { type: "silent" };
  if (type === "npc") {
    return { type: "npc", preset: "anonymous-npc-v4" };
  }
  if (item.reason === "collective-speaker" && type === "collective") {
    const members = normalizeCollectiveMemberKeys(resolution?.members);
    if (members.length < 2) {
      throw new Error("A collective speaker requires at least two stable Korean member keys");
    }
    return { type, members };
  }
  if (type === "character") {
    const resolvedKey = String(resolution?.stableKey ?? "").trim();
    const characterName = String(resolution?.characterName ?? "").trim();
    if (!resolvedKey || !characterName) {
      throw new Error("A character resolution requires both the Korean stable key and Chinese name");
    }
    return { type, stableKey: resolvedKey, characterName };
  }
  throw new Error("Speaker resolution must be character, npc, collective, or silent");
}

export function updateSpeakerResolutions(identityOrId, stableKeys, resolution, note = "") {
  const paths = ensureProduction(identityOrId);
  const current = readJson(paths.speakers);
  const keys = [...new Set((stableKeys ?? []).map(value => String(value).trim()).filter(Boolean))];
  if (!keys.length) throw new Error("Select at least one speaker to update");
  const changes = keys.map(stableKey => {
    const index = current.items.findIndex(item => item.stableKey === stableKey);
    if (index < 0) throw new Error(`Unknown speaker key: ${stableKey}`);
    const item = current.items[index];
    return {
      stableKey,
      index,
      before: item.resolution ?? null,
      after: normalizeSpeakerResolution(item, resolution),
    };
  });
  const items = structuredClone(current.items);
  const editedAt = nowIso();
  for (const change of changes) {
    items[change.index].resolution = change.after;
    items[change.index].resolvedAt = editedAt;
  }
  const digest = jsonDigest(items);
  appendRecord(paths.speakerEdits, "edit-", {
    schemaVersion,
    editedAt,
    stableKeys: keys,
    changes: changes.map(({ stableKey, before, after }) => ({ stableKey, before, after })),
    note: String(note ?? "").trim(),
    beforeDigest: current.digest,
    afterDigest: digest,
  });
  writeJsonAtomic(paths.speakers, { ...current, items, digest, updatedAt: editedAt });
  return getProduction(identityOrId, { includeStory: false });
}

export function updateSpeakerResolution(identityOrId, stableKey, resolution, note = "") {
  return updateSpeakerResolutions(identityOrId, [stableKey], resolution, note);
}

export function referenceVariantsForSpeaker(items, speaker) {
  const characters = items.map(item => item.resolution)
    .filter(resolution => resolution?.type === "character" && resolution.characterName);
  const current = characters.find(resolution => resolution.stableKey === speaker);
  if (!current) return [];
  const president = presidentVoiceProfile(speaker);
  return [...new Set(characters
    .filter(resolution => resolution.stableKey !== speaker
      && resolution.characterName === current.characterName
      && presidentVoiceProfile(resolution.stableKey)?.fake === president?.fake)
    .map(resolution => resolution.stableKey))];
}

function sharedReferencePath(speaker, characterName) {
  const root = process.env.BA_SHARED_REFERENCE_DIR || path.join(localFilesRoot, "tts", "reference-selections");
  return path.join(root, `${jsonDigest([speaker, characterName])}.json`);
}

function referenceDigest(selections, regenerateSpeakers) {
  return regenerateSpeakers.length
    ? jsonDigest({ selections, regenerateSpeakers })
    : jsonDigest(selections);
}

function effectiveReferences(references, items) {
  const selections = { ...references.selections };
  const affected = new Set(references.regenerateSpeakers ?? []);
  let changed = false;
  for (const { resolution } of items) {
    if (resolution?.type !== "character" || !resolution.characterName) continue;
    const { stableKey, characterName } = resolution;
    const shared = readJson(sharedReferencePath(stableKey, characterName), null);
    if (!shared || jsonDigest(selections[stableKey] ?? []) === jsonDigest(shared.clips)) continue;
    selections[stableKey] = shared.clips;
    affected.add(stableKey);
    changed = true;
  }
  if (!changed) return references;
  const normalized = Object.fromEntries(Object.entries(selections).sort(([a], [b]) => a.localeCompare(b)));
  const regenerateSpeakers = [...affected].sort();
  return { ...references, selections: normalized, regenerateSpeakers, digest: referenceDigest(normalized, regenerateSpeakers) };
}

export function shareReferenceSelections(identityOrId, selections, { defaultOnly = false } = {}) {
  const paths = ensureProduction(identityOrId);
  const characters = new Map(readJson(paths.speakers).items
    .map(item => item.resolution)
    .filter(resolution => resolution?.type === "character" && resolution.characterName)
    .map(resolution => [resolution.stableKey, resolution.characterName]));
  for (const [speaker, clips] of Object.entries(selections)) {
    const characterName = characters.get(speaker);
    if (!characterName || !clips.length) continue;
    const file = sharedReferencePath(speaker, characterName);
    const record = { speaker, characterName, clips: [...new Set(clips)].sort() };
    if (!defaultOnly) {
      writeJsonAtomic(file, record);
    } else if (!fs.existsSync(file)) {
      const candidate = `${file}.${process.pid}.seed`;
      writeJsonAtomic(candidate, record);
      try { fs.linkSync(candidate, file); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
      finally { fs.rmSync(candidate, { force: true }); }
    }
  }
}

export function writeReferenceArtifact(identityOrId, selections, metadata = {}) {
  const paths = ensureProduction(identityOrId);
  const current = readJson(paths.references);
  const normalized = Object.fromEntries(Object.entries(selections ?? {})
    .map(([speaker, clips]) => [speaker, [...new Set((clips ?? []).map(String))].sort()])
    .sort(([left], [right]) => left.localeCompare(right)));
  const effective = effectiveReferences(current, readJson(paths.speakers).items);
  const regenerateSpeakers = new Set(effective.regenerateSpeakers ?? []);
  if (metadata.source === "human-fine-tune") {
    for (const speaker of new Set([...Object.keys(current.selections ?? {}), ...Object.keys(normalized)])) {
      if (jsonDigest(current.selections?.[speaker] ?? []) !== jsonDigest(normalized[speaker] ?? [])) {
        regenerateSpeakers.add(speaker);
      }
    }
  }
  const affectedSpeakers = [...regenerateSpeakers].sort();
  const digest = referenceDigest(normalized, affectedSpeakers);
  const preparedAt = nowIso();
  if (current.digest !== digest) {
    appendRecord(paths.referenceEdits, "edit-", {
      schemaVersion,
      editedAt: preparedAt,
      before: current.selections,
      after: normalized,
      beforeDigest: current.digest,
      afterDigest: digest,
      note: String(metadata.note ?? "").trim() || "更新参考音选择",
    });
  }
  writeJsonAtomic(paths.references, {
    schemaVersion,
    selections: normalized,
    regenerateSpeakers: affectedSpeakers,
    preparedAt,
    digest,
    ...metadata,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function buildProductionStory(identityOrId) {
  if (!hasVoiceOutputContext()) {
    const paths = ensureProduction(identityOrId);
    for (const provider of paths.voiceSelection.providers) withVoiceOutput(provider, () => {
      if (!getProduction(identityOrId, { includeStory: false, includeHistory: false }).assembly.current) buildProductionStory(identityOrId);
    });
    return getProduction(identityOrId, { includeStory: false });
  }
  const paths = ensureProduction(identityOrId);
  const production = getProduction(identityOrId, { includeStory: false, includeHistory: false });
  if (!production.cn.ready) throw new Error("Approve the overall CN result first");
  if (!production.voice.script.ready) throw new Error("Approve the overall voice script first");
  if (!production.voice.tts.voiceStoryReady) throw new Error("Generate and upload the current voice track first");
  const story = structuredClone(readJson(paths.baseStory));
  const cn = readJson(paths.cn);
  const script = readJson(paths.script);
  mergeRowsIntoStory(story, cn.rows, "TextCn");
  if (cn.speakerNamesCn) story.speakerNamesCn = cn.speakerNamesCn;
  mergeRowsIntoStory(story, script.rows, "TextJpVoice");
  const voiceStory = readJson(paths.ttsOutputStory);
  const voiceManifest = readJson(paths.ttsManifest, { tasks: {} });
  const volume = readVoiceVolumes(paths, voiceManifest);
  story.content.forEach((unit, index) => {
    unit.VoiceJp = String(voiceStory.content?.[index]?.VoiceJp ?? "");
    unit.VoiceJpGainDb = volume.gain(voiceManifest.tasks?.[String(index)], Number(voiceStory.content?.[index]?.VoiceJpGainDb || 0)).gainDb;
  });
  const skipped = new Set(production.voice.script.effectiveSkippedIndices);
  story.content.forEach((unit, index) => {
    if (skipped.has(index)) unit.VoiceJp = "";
  });
  story.voiceProvider = paths.voiceProvider;
  const inputs = {
    base: production.base.digest,
    cn: production.cn.digest,
    ...(cn.speakerNamesCn ? { cnSpeakerNames: jsonDigest(cn.speakerNamesCn) } : {}),
    speakers: production.voice.speakers.digest,
    references: production.voice.references.digest,
    script: production.voice.script.digest,
    skipped: jsonDigest(production.voice.script.effectiveSkippedIndices),
    voice: readJson(paths.ttsState).storyDigest,
    ...(volume.digest ? { voiceVolume: volume.digest } : {}),
  };
  fs.mkdirSync(paths.assemblyRoot, { recursive: true });
  writeJsonAtomic(paths.assemblyStory, story);
  writeJsonAtomic(paths.assemblyManifest, {
    schemaVersion,
    assembledAt: nowIso(),
    inputs,
    storyDigest: storyDigest(story),
    rows: story.content.length,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function productionInputStory(identityOrId, { includeCn = true, includeScript = true } = {}) {
  const paths = ensureProduction(identityOrId);
  const story = structuredClone(readJson(paths.baseStory));
  if (includeCn) {
    const cn = readJson(paths.cn);
    mergeRowsIntoStory(story, cn.rows, "TextCn");
    if (cn.speakerNamesCn) story.speakerNamesCn = cn.speakerNamesCn;
  }
  if (includeScript) mergeRowsIntoStory(story, readJson(paths.script).rows, "TextJpVoice");
  for (const index of silentSpeakerIndices(story, readJson(paths.speakers).items)) {
    story.content[index].VoiceJp = "";
  }
  if (paths.isolatedVoiceOutput) {
    const baseline = readState(paths).base.baseline;
    if (baseline?.adopted) for (const index of baseline.preservedVoiceIndices || []) {
      if (story.content[index]) story.content[index].VoiceJp = "";
    }
  }
  return story;
}

export function updateProductionBranches(identityOrId, patch = {}) {
  const paths = ensureProduction(identityOrId);
  const production = getProduction(identityOrId, { includeStory: false, includeHistory: false });
  if (!production.assembly.current) throw new Error("Assemble the latest production tracks first");
  const existing = readJson(paths.branchDecisions, {
    defaultSelectionGroups: {}, checkedSelectionKeys: [],
  });
  const next = {
    schemaVersion,
    defaultSelectionGroups: {
      ...existing.defaultSelectionGroups,
      ...(patch.defaultSelectionGroups ?? {}),
    },
    // Keep legacy metadata stable so existing validated recordings remain current.
    checkedSelectionKeys: existing.checkedSelectionKeys,
    updatedAt: nowIso(),
  };
  writeJsonAtomic(paths.branchDecisions, next);
  appendRecord(paths.branchEdits, "branch-edit-", {
    editedAt: nowIso(),
    note: String(patch.note || "最终预览中调整录制默认选项"),
    before: existing,
    after: next,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function validateProductionPreviewBranches(identityOrId) {
  const production = getProduction(identityOrId, { includeStory: false, includeHistory: false });
  if (!production.assembly.current) throw new Error("Assemble the latest production tracks first");
  if (production.assembly.inspection.errors.length) {
    throw new Error(`Story structure errors: ${production.assembly.inspection.errors.join("; ")}`);
  }
  const branches = production.preview.branches;
  const missingDefaults = production.assembly.inspection.choices.filter(choice =>
    choice.options.some(option => option.selectionGroup > 0) &&
    !choice.options.some(option => option.selectionGroup > 0 &&
      option.selectionGroup === Number(branches.defaultSelectionGroups[choice.index])));
  if (missingDefaults.length) {
    throw new Error(`Choice pages without a recording default: ${missingDefaults.map(item => item.index).join(", ")}`);
  }
  return production;
}

export function completeProductionPreview(identityOrId) {
  const paths = ensureProduction(identityOrId);
  const production = validateProductionPreviewBranches(identityOrId);
  if (!production.recording.current) {
    throw new Error("Generate and validate the current preview video first");
  }
  const branches = production.preview.branches;
  writeJsonAtomic(paths.preview, {
    schemaVersion,
    completedAt: nowIso(),
    assemblyDigest: production.assembly.manifest.storyDigest,
    branchDigest: jsonDigest(branches),
    defaultSelectionGroups: branches.defaultSelectionGroups,
  });
  return getProduction(identityOrId, { includeStory: false });
}

export function materializeProductionStory(identityOrId) {
  const paths = ensureProduction(identityOrId);
  const production = getProduction(identityOrId, { includeStory: false, includeHistory: false });
  if (!production.preview.complete) throw new Error("Confirm the current preview video first");
  const story = readJson(paths.assemblyStory);
  const destination = publicStoryPath(paths.workspace.identity);
  writeJsonAtomic(destination, story);
  if (paths.workspace.identity.type === "main") {
    updateGeneratedMainStoryIndex();
  }
  return getProduction(identityOrId, { includeStory: false });
}
