import { activateVersion as restoreSourceVersion } from './lib/workspaces.mjs';
import { migrateCnSourceVoices } from './lib/cn-source-migration.mjs';
import { presidentVoiceProfile, presidentVoiceReference } from '../../create-story/president-voice.mjs';
import { normalizeVoiceCatalogSummary, summarizeVoiceCatalog } from "../../create-story/gamekee-voice-summary.mjs";
import { enterVoiceOutput, withVoiceOutput, hasVoiceOutputContext, runVoiceOutputOperations } from "./lib/voice-outputs.mjs";
import { voiceScriptProfile, voiceScriptRulesVersion } from "../../create-story/voice-script-rules.mjs";
import { inferCollectiveSpeakers } from "../../create-story/collective-speaker-inference.mjs";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { automaticNpcSpeakerKeys, countLocalVoiceReferences, isUnavailableVoiceReason, workspaceNpcAnalysisModel } from './lib/npc-voices.mjs';
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  getPlayerCharacterId,
  loadTraditionalToSimplifiedCharacterNameMap,
  syncPlayerExcelTablesFromUnpacked,
} from "../../create-story/ba-character-catalog.mjs";
import {
  inspectGlobalStoryAvailability,
} from "../../create-story/ba-l10n-translations.mjs";
import {
  fetchCharacterList,
  fetchContentJson,
  GameKeeAmbiguousCharacterError,
  GameKeeContentUnavailableError,
  readPlayerStudents,
  searchCharacterWithStudentAliases,
} from "../../create-story/download-ba-character.mjs";
import {
  fillMissingTextCnFromTextTw,
  markOpenCcTranslationSource,
  normalizeExistingTextCnCharacterNames,
} from "../../create-story/fill-text-cn-from-tw.mjs";
import { proofreadStoryTextCnWithLlm } from "../../create-story/proofread-text-cn-with-llm.mjs";
import {
  inferScenarioRole,
  isUnknownScenarioSpeaker,
  parseScenarioScriptSpeakers,
  replaceScenarioDialogueSpeaker,
  shouldReviewAsCollectiveScenarioSpeaker,
} from "../../create-story/scenario-script-speakers.mjs";
import { resolveRecordOutputPath } from "../../../scripts/record-story/record-output-path.mjs";
import {
  isInsideDirectory,
  appRoot,
  applyTtsSkipDecision,
  createStoryToolsRoot,
  effectiveTtsText,
  isPunctuationOnlyTtsText,
  jsonDigest,
  loadEnvFiles,
  localFilesRoot,
  missingPlannedVoiceIndices,
  nowIso,
  publicStoryPath,
  readJson,
  resolveTtsSkippedIndices,
  storyDigest,
  validateStoryIdentity,
  writeJsonAtomic,
} from "./lib/utils.mjs";
import {
  adoptExistingStoryBaseline,
  inspectExistingTrackCompletion,
} from "./lib/existing-story-baseline.mjs";
import {
  createRevision,
  ensureWorkspace,
  getLatestRevisionForStage,
  getActiveVersion,
  getRevision,
  loadDraft,
  loadWorkspace,
  saveDraft,
  updateWorkspaceMetadata,
  versionResourcePath,
  versionTtsManifestPath,
} from "./lib/workspaces.mjs";
import { buildCollectiveVoiceConfig } from "./lib/reviews.mjs";
import { reconcileWorkspace } from "./lib/reconcile.mjs";
import {
  getProduction,
  configureVoiceOutputs,
  hasProduction,
  initializeProduction,
  productionInputStory,
  productionPaths,
  recordCnGeneration,
  recordSpeakerScan,
  recordVoiceScriptGeneration,
  updateSpeakerResolution,
  validateProductionPreviewBranches,
  writeReferenceArtifact,
  shareReferenceSelections,
} from "./lib/production.mjs";
import {
  extractCustomStoryTitles,
  findImportedRenderVideo,
  readManifestLenient,
  resolveCustomAssetsDirsForWorkspace,
  resolveCustomTtsSeedSource,
  saveWorkspaceCustomBaseStory,
  seedCustomTtsManifestCache,
} from "./lib/custom-stories.mjs";
import { invalidateStoryCatalogCache } from "./lib/story-catalog.mjs";
import { getNpcVoice } from "../../create-story/npc-voice-design.mjs";

import { registerNextEpisodeCover } from "./lib/next-episode-cover.mjs";

function playerCharacterRows() {
  try {
    syncPlayerExcelTablesFromUnpacked();
  } catch {}
  const tablePath = path.join(localFilesRoot, "player-data", "ScenarioCharacterNameExcelTable.json");
  const payload = readJson(tablePath, []);
  const rows = Array.isArray(payload) ? payload : payload.content ?? payload.DataList ?? [];
  return rows.map(row => row?.Bytes ?? row);
}

function playerCharacterNameByKey(rows = playerCharacterRows()) {
  const byId = new Map(rows.map(row => [Number(row.CharacterName), String(row.NameCN || row.NameJP || "")]));
  return stableKey => byId.get(getPlayerCharacterId(stableKey)) ?? "";
}

export function scenarioVoiceAliases(rows) {
  const namedByAssets = new Map();
  const anonymous = row => isUnknownScenarioSpeaker(row.NameJP) ||
    /(?:^|\s)(?:소녀|소년)$/u.test(String(row.NameKR ?? "").trim());
  const assetKey = row => {
    const portrait = String(row.SmallPortrait ?? "");
    const spine = String(row.SpinePrefabName ?? "");
    if (!/\/Student_Portrait_(?:CH|NP)\d+$/iu.test(portrait) || !spine) return "";
    return JSON.stringify([portrait, spine]);
  };
  for (const row of rows) {
    const stableKey = String(row.NameKR ?? "").trim();
    const assets = assetKey(row);
    if (!assets || !stableKey || !row.NameJP || anonymous(row) ||
        Number(row.CharacterName) !== getPlayerCharacterId(stableKey)) continue;
    const candidates = namedByAssets.get(assets) ?? new Set();
    candidates.add(stableKey);
    namedByAssets.set(assets, candidates);
  }
  const aliases = new Map();
  for (const row of rows) {
    if (!anonymous(row)) continue;
    const candidates = namedByAssets.get(assetKey(row));
    if (candidates?.size === 1) aliases.set(Number(row.CharacterName), [...candidates][0]);
  }
  return stableKey => aliases.get(getPlayerCharacterId(stableKey));
}

function run(command, args, options = {}) {
  console.log(`$ ${[command, ...args].join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: appRoot,
    stdio: "inherit",
    env: process.env,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} failed with exit code ${result.status}`);
  }
}

function cli(name) {
  return path.join(createStoryToolsRoot, name);
}

function temporaryStoryPath(jobDirectory, label) {
  fs.mkdirSync(jobDirectory, { recursive: true });
  return path.join(jobDirectory, `${label}.json`);
}

function reviewedTtsSkippedIndices(workspace, story) {
  const review2 = getLatestRevisionForStage(workspace.id, "review-2");
  const result = review2 ? readJson(review2.resultPath, {}) : {};
  return resolveTtsSkippedIndices(story, result);
}

async function rawImport(workspace, params, jobDirectory) {
  const output = temporaryStoryPath(jobDirectory, "raw-import-story");
  const requestedSourceMode = String(params.sourceMode || "auto").toLowerCase();
  const args = [
    cli("import-ba-raw-story.mjs"),
    workspace.identity.storyId,
    "--type", workspace.identity.type,
    "--source-mode", requestedSourceMode,
    "--output", output,
    "--workbench-raw-import",
    "--force",
  ];
  if (workspace.identity.directoryId) args.push("--directory-id", workspace.identity.directoryId);
  if (params.schema) args.push("--schema", String(params.schema));
  if (params.baL10nInput) args.push("--ba-l10n-input", String(params.baL10nInput));
  run(process.execPath, args);
  const story = readJson(output);
  return createRevision(workspace.id, {
    stage: "raw-import",
    story,
    result: {
      importedAt: nowIso(),
      source: story.sourceMode === "jp" ? "raw-table-jp" : "raw-table-plus-ba-l10n",
      sourceMode: story.sourceMode || "global",
    },
  });
}

function normalizeCustomBaseStory(rawStory, workspace, { sourcePath = null, customAssetsDir = "" } = {}) {
  if (!rawStory || !Array.isArray(rawStory.content) || rawStory.content.length === 0) {
    throw new Error("Custom story JSON must contain a non-empty content[] array");
  }
  const fallbackGroupId = Number(rawStory.GroupId) || (/^\d+$/u.test(workspace.identity.storyId) ? Number(workspace.identity.storyId) : 990001);
  const rawAssetsDir = String(customAssetsDir || rawStory.customAssetsDir || "").trim();
  const resolvedAssetsDir = rawAssetsDir
    ? (path.isAbsolute(rawAssetsDir)
      ? path.resolve(rawAssetsDir)
      : sourcePath
        ? path.resolve(path.dirname(sourcePath), rawAssetsDir)
        : path.resolve(appRoot, rawAssetsDir))
    : (sourcePath && fs.existsSync(path.join(path.dirname(sourcePath), "custom-assets"))
      ? path.join(path.dirname(sourcePath), "custom-assets")
      : "");
  return {
    ...rawStory,
    GroupId: fallbackGroupId,
    customStory: true,
    ...(resolvedAssetsDir && fs.existsSync(resolvedAssetsDir) ? { customAssetsDir: resolvedAssetsDir } : {}),
    content: rawStory.content.map((unit, index) => {
      if (!unit || typeof unit !== "object") {
        throw new Error(`Custom story row ${index} must be an object`);
      }
      return {
        GroupId: unit.GroupId ?? fallbackGroupId,
        SelectionGroup: unit.SelectionGroup ?? 0,
        BGMId: unit.BGMId ?? 0,
        Sound: unit.Sound ?? "",
        Transition: unit.Transition ?? 0,
        BGName: unit.BGName ?? 0,
        BGEffect: unit.BGEffect ?? 0,
        PopupFileName: unit.PopupFileName ?? "",
        ScriptKr: unit.ScriptKr ?? "",
        TextJp: unit.TextJp ?? "",
        VoiceJp: unit.VoiceJp ?? "",
        ...unit,
      };
    }),
  };
}

function resolveCustomBaseStoryInput(workspace, params = {}) {
  const customAssetsDir = String(params.customAssetsDir || workspace.customAssetsDir || "").trim();
  if (params.story && typeof params.story === "object") {
    return {
      story: normalizeCustomBaseStory(params.story, workspace, { customAssetsDir }),
      sourcePath: params.customStoryPath ? path.resolve(String(params.customStoryPath)) : null,
    };
  }
  const explicitPath = params.customStoryPath
    ? path.resolve(String(params.customStoryPath))
    : workspace.customStoryPath
      ? path.resolve(String(workspace.customStoryPath))
      : "";
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) throw new Error(`Custom story file does not exist: ${explicitPath}`);
    return {
      story: normalizeCustomBaseStory(readJson(explicitPath), workspace, { sourcePath: explicitPath, customAssetsDir }),
      sourcePath: explicitPath,
    };
  }
  const workspaceCustomPath = path.join(workspace.paths.root, "custom-base-story.json");
  if (fs.existsSync(workspaceCustomPath)) {
    return {
      story: normalizeCustomBaseStory(readJson(workspaceCustomPath), workspace, { sourcePath: workspaceCustomPath, customAssetsDir }),
      sourcePath: workspaceCustomPath,
    };
  }
  return null;
}

export async function productionPrepare(workspace, params = {}, jobDirectory) {
  const customInput = resolveCustomBaseStoryInput(workspace, params);
  if (customInput) {
    const story = customInput.story;
    story.sourceMode = "custom";
    const titles = extractCustomStoryTitles(story, params.title || workspace.title || workspace.identity.storyId);
    const title = String(params.title || workspace.title || titles.titleCn || "").trim();
    const completion = inspectExistingTrackCompletion(story);
    const approveCnBaseline = params.approveCnBaseline !== undefined
      ? Boolean(params.approveCnBaseline)
      : completion.cnComplete;
    const approveVoiceScriptBaseline = params.approveVoiceScriptBaseline !== undefined
      ? Boolean(params.approveVoiceScriptBaseline)
      : completion.voiceScriptComplete;
    if (title || customInput.sourcePath || story.customAssetsDir) {
      updateWorkspaceMetadata(workspace.id, {
        ...(title ? { title } : {}),
        ...(customInput.sourcePath ? { customStoryPath: customInput.sourcePath } : {}),
        ...(story.customAssetsDir ? { customAssetsDir: story.customAssetsDir } : {}),
      });
    }
    initializeProduction(workspace.id, story, {
      preparedAt: nowIso(),
      source: "custom-story",
      sourceMode: "custom",
      title,
      customStoryPath: customInput.sourcePath,
      customAssetsDir: story.customAssetsDir || null,
      baseline: {
        compatible: true,
        adopted: false,
        customStory: true,
        matchedRows: story.content.length,
        cnComplete: completion.cnComplete,
        missingCnIndices: completion.missingCnIndices,
        voiceScriptComplete: completion.voiceScriptComplete,
        voiceTargetIndices: completion.voiceTargetIndices,
        missingVoiceScriptIndices: completion.missingVoiceScriptIndices,
        preservedVoiceIndices: completion.preservedVoiceIndices,
      },
    }, {
      approveCnBaseline,
      approveVoiceScriptBaseline,
    });
    invalidateStoryCatalogCache();
    return {
      stage: "production-prepare",
      customStory: true,
      rows: story.content.length,
      baseStoryPath: productionPaths(workspace.id).baseStory,
    };
  }
  const version = getActiveVersion(workspace.id);
  const freshImport = version.freshImport === true;
  const output = temporaryStoryPath(jobDirectory, "production-base-import");
  const requestedSourceMode = String(params.sourceMode || version.sourceMode || "auto").toLowerCase();
  const args = [
    cli("import-ba-raw-story.mjs"),
    workspace.identity.storyId,
    "--type", workspace.identity.type,
    "--source-mode", requestedSourceMode,
    "--output", output,
    "--workbench-raw-import",
    "--force",
  ];
  if (workspace.identity.directoryId) args.push("--directory-id", workspace.identity.directoryId);
  if (params.schema) args.push("--schema", String(params.schema));
  if (params.baL10nInput) args.push("--ba-l10n-input", String(params.baL10nInput));
  run(process.execPath, args);
  const importedStory = readJson(output);
  const sourceAvailability = freshImport ? null
    : await inspectGlobalStoryAvailability({ storyId: workspace.identity.storyId });
  const resolvedSourceMode = importedStory.sourceMode ||
    (sourceAvailability?.globalAvailable ? "global" : "jp");
  const existingPath = publicStoryPath(workspace.identity);
  const existingStory = readJson(existingPath, null);
  const baseline = adoptExistingStoryBaseline(importedStory, existingStory, { freshImport });
  const story = baseline.story;
  story.sourceMode = resolvedSourceMode;
  const baselineCompletion = inspectExistingTrackCompletion(story);
  let fill = {
    filled: 0,
    mappedNameOccurrences: 0,
    mappedNames: 0,
    missingTextTwOnDisplayTextRows: story.content.filter(
      row => row.TextJp && !row.TextCn && !row.TextTw,
    ).length,
  };
  let names = { changedRows: 0, mappedNameOccurrences: 0, mappedNames: 0 };
  if (resolvedSourceMode !== "jp") {
    const mappings = await loadTraditionalToSimplifiedCharacterNameMap();
    fill = fillMissingTextCnFromTextTw(story.content, mappings);
    names = normalizeExistingTextCnCharacterNames(story.content, mappings);
    markOpenCcTranslationSource(story, fill);
  }
  const completion = inspectExistingTrackCompletion(story);
  const adopted = baseline.summary.compatible && baseline.summary.matchedRows > 0;
  initializeProduction(workspace.id, story, {
    preparedAt: nowIso(),
    source: resolvedSourceMode === "jp" ? "raw-table-jp" : "raw-table-plus-ba-l10n",
    sourceMode: resolvedSourceMode,
    requestedSourceMode,
    sourceAvailability,
    normalization: { fill, names },
    baseline: {
      ...baseline.summary,
      adopted,
      sourcePath: existingStory ? existingPath : null,
      inheritedCnComplete: baselineCompletion.cnComplete,
      inheritedVoiceScriptComplete: baselineCompletion.voiceScriptComplete,
      cnComplete: completion.cnComplete,
      missingCnIndices: completion.missingCnIndices,
      voiceScriptComplete: completion.voiceScriptComplete,
      voiceTargetIndices: completion.voiceTargetIndices,
      missingVoiceScriptIndices: completion.missingVoiceScriptIndices,
      preservedVoiceIndices: completion.preservedVoiceIndices,
    },
  }, {
    approveCnBaseline: adopted && baseline.summary.inherited.TextCn > 0 &&
      baselineCompletion.cnComplete,
    approveVoiceScriptBaseline: adopted && baselineCompletion.voiceScriptComplete && (
      baselineCompletion.voiceTargetIndices.length === 0 ||
      baseline.summary.inherited.TextJpVoice + baseline.summary.inherited.VoiceJp > 0
    ),
  });
  return {
    stage: "production-prepare",
    rows: story.content.length,
    baseStoryPath: productionPaths(workspace.id).baseStory,
    baseline: baseline.summary,
  };
}

export async function productionCnReimport(workspace, params, jobDirectory) {
  const version = getActiveVersion(workspace.id);
  if (!params.sourceVersionId || version.parentVersionId !== params.sourceVersionId || !version.freshImport) {
    throw new Error("字幕换源必须从已有制作版本新建版本");
  }
  const targetRoot = productionPaths(workspace.id).sharedRoot;
  try {
    await productionPrepare(workspace, params, jobDirectory);
    if (getActiveVersion(workspace.id).id !== version.id) throw new Error("制作版本在导入期间发生变化，请重新尝试");
    const migration = migrateCnSourceVoices(workspace, params.sourceVersionId, params.sourceCurrent);
    return { stage: "production-cn-reimport", sourceMode: params.sourceMode, migration };
  } catch (error) {
    fs.rmSync(targetRoot, { recursive: true, force: true });
    fs.rmSync(path.join(workspace.paths.resources, version.id), { recursive: true, force: true });
    if (getActiveVersion(workspace.id).id === version.id) restoreSourceVersion(workspace.id, params.sourceVersionId);
    throw error;
  }
}

async function productionCnGenerate(workspace, params) {
  const story = productionInputStory(workspace.id, { includeCn: false, includeScript: false });
  const result = await proofreadStoryTextCnWithLlm(story, {
    passes: 2,
    model: params.model,
    guidance: params.guidance,
    thinkingLevel: params.thinkingLevel,
    project: params.project,
    location: params.location,
    refreshCache: Boolean(params.refreshCache),
    logger: console,
  });
  recordCnGeneration(workspace.id, story, result, {
    model: params.model,
    guidance: params.guidance,
  });
  return {
    stage: "production-cn-generate",
    model: result.model,
    passes: result.passes,
    changedRows: result.netChanges.length,
  };
}

function productionVoiceScriptGenerate(workspace, params, jobDirectory) {
  const input = temporaryStoryPath(jobDirectory, "production-voice-script-input");
  const output = temporaryStoryPath(jobDirectory, "production-voice-script-output");
  const story = productionInputStory(workspace.id, { includeCn: false, includeScript: false });
  const production = getProduction(workspace.id, { includeStory: false, includeHistory: false });
  const profile = voiceScriptProfile(params.voiceProfile ||
    (production.voiceOutput.providers.includes("gufo") ? "drama-3" : "standard"));
  const pendingBaselineIndices = new Set(
    production.base.baseline?.missingVoiceScriptIndices ?? [],
  );
  const generationIndices = production.voice.script.generationCount === 0 &&
      production.base.baseline?.adopted
    ? [...pendingBaselineIndices]
    : productionVoiceIndices(story).filter(index =>
      !String(story.content[index]?.VoiceJp ?? "").trim());
  writeJsonAtomic(input, story);
  const args = [
    cli("enrich-story-with-llm.mjs"), input,
    "--output", output,
    "--force",
    "--no-apply-overrides",
    "--voice-profile", profile,
  ];
  if (generationIndices.length) args.push("--indices", generationIndices.join(","));
  if (params.model) args.push("--model", String(params.model));
  if (params.guidance) args.push("--guidance", String(params.guidance));
  if (params.project) args.push("--project", String(params.project));
  if (params.location) args.push("--location", String(params.location));
  run(process.execPath, args);
  const generated = readJson(output);
  const changes = generated.content.flatMap((unit, index) => {
    const before = String(story.content[index]?.TextJpVoice ?? story.content[index]?.TextJp ?? "");
    const after = String(unit.TextJpVoice ?? "");
    return before === after ? [] : [{ index, before, after }];
  });
  recordVoiceScriptGeneration(workspace.id, generated, {
    changedRows: changes.length,
    changes,
  }, {
    model: params.model || process.env.GEMINI_MODEL || "gemini-3.7-flash",
    guidance: params.guidance,
    voiceProfile: profile,
    voiceScriptRulesVersion,
  });
  return {
    stage: "production-voice-script-generate",
    voiceProfile: profile,
    changedRows: changes.length,
  };
}

function productionVoiceIndices(story) {
  return story.content.flatMap((unit, index) => {
    if (!new Set(["dialogue", "narration"]).has(inferScenarioRole(unit))) return [];
    if (!parseScenarioScriptSpeakers(unit).dialogueSpeaker) return [];
    const existingVoice = String(unit.VoiceJp ?? "").trim();
    const text = effectiveTtsText(unit) || (existingVoice ? String(unit.TextJp ?? "").trim() : "");
    return text && !isPunctuationOnlyTtsText(text) ? [index] : [];
  });
}

export function productionTtsIndices(production, story) {
  const regenerateSpeakers = new Set(production.voice.references?.regenerateSpeakers ?? []);
  const preserved = new Set(production.base.baseline?.preservedVoiceIndices ?? []);
  const excluded = new Set([
    ...(production.voice.script.effectiveSkippedIndices ?? []),
  ]);
  return productionVoiceIndices(story).filter(index => {
    if (excluded.has(index)) return false;
    if (production.voiceOutput && production.voiceOutput.provider !== production.voiceOutput.legacyProvider) return true;
    if (!preserved.has(index)) return true;
    const sourceSpeaker = parseScenarioScriptSpeakers(story.content[index]).dialogueSpeaker;
    if (regenerateSpeakers.has(sourceSpeaker)) return true;
    return (production.voice.speakers?.items ?? []).some(item => {
      if (!item.storyIndices?.includes(index)) return false;
      if (item.resolution?.type === "character") return regenerateSpeakers.has(item.resolution.stableKey);
      if (item.resolution?.type === "collective") {
        return item.resolution.members?.some(member => regenerateSpeakers.has(member));
      }
      return false;
    });
  });
}

async function cnNormalize(workspace) {
  const current = getRevision(workspace.id);
  if (!current) throw new Error("Raw import revision is required");
  const story = structuredClone(current.story);
  const isJpSource = story.sourceMode === "jp" ||
    !story.content.some(row => String(row?.TextTw ?? "").trim());
  let fill = {
    filled: 0,
    mappedNameOccurrences: 0,
    mappedNames: 0,
    missingTextTwOnDisplayTextRows: story.content.filter(
      row => row.TextJp && !row.TextCn && !row.TextTw,
    ).length,
  };
  let names = { changedRows: 0, mappedNameOccurrences: 0, mappedNames: 0 };
  if (!isJpSource) {
    const mappings = await loadTraditionalToSimplifiedCharacterNameMap();
    fill = fillMissingTextCnFromTextTw(story.content, mappings);
    names = normalizeExistingTextCnCharacterNames(story.content, mappings);
    markOpenCcTranslationSource(story, fill);
  }
  return createRevision(workspace.id, {
    stage: "cn-normalize",
    story,
    result: { fill, names, sourceMode: isJpSource ? "jp" : "global" },
    inputRevision: current.name,
  });
}

async function cnProofread(workspace, stage, params) {
  const current = getRevision(workspace.id);
  if (!current) throw new Error("A story revision is required");
  const story = structuredClone(current.story);
  const result = await proofreadStoryTextCnWithLlm(story, {
    passes: 1,
    model: params.model,
    thinkingLevel: params.thinkingLevel,
    project: params.project,
    location: params.location,
    refreshCache: Boolean(params.refreshCache),
    logger: console,
  });
  return createRevision(workspace.id, {
    stage,
    story,
    result,
    inputRevision: current.name,
  });
}

async function voiceDraft(workspace, params, jobDirectory) {
  const current = getRevision(workspace.id);
  const output = temporaryStoryPath(jobDirectory, "voice-draft-story");
  const args = [cli("enrich-story-with-llm.mjs"), current.storyPath, "--output", output];
  if (params.force) args.push("--force");
  if (params.model) args.push("--model", String(params.model));
  if (params.project) args.push("--project", String(params.project));
  if (params.location) args.push("--location", String(params.location));
  run(process.execPath, args);
  const story = readJson(output);
  const review1Revision = getLatestRevisionForStage(workspace.id, "review-1");
  if (!review1Revision) throw new Error("Tool 1 approval is required before generating the voice draft");
  const speakerReviews = readJson(review1Revision.resultPath, {}).speakerReviews ?? [];
  const collectiveConfig = buildCollectiveVoiceConfig(workspace, story, speakerReviews);
  return createRevision(workspace.id, {
    stage: "voice-draft",
    story,
    result: { generatedAt: nowIso(), changedRows: story.content.filter((unit, index) =>
      unit.TextJpVoice !== current.story.content[index]?.TextJpVoice).length },
    inputRevision: current.name,
    extraJsonFiles: { "collective-voice-config.json": collectiveConfig },
  });
}

async function voiceRegenerate(workspace, params, jobDirectory) {
  const initialDraft = loadDraft(workspace.id, "tool2");
  if (!initialDraft || !Array.isArray(initialDraft.story?.content)) {
    throw new Error("An active tool2 review draft is required");
  }
  const allowed = new Set((initialDraft.issues ?? [])
    .filter(issue => issue.kind === "voice-script")
    .map(issue => issue.index));
  const indices = [...new Set((params.indices ?? []).map(Number))]
    .filter(index => Number.isSafeInteger(index) && allowed.has(index))
    .sort((a, b) => a - b);
  if (!indices.length) throw new Error("Select at least one voice-script line to regenerate");

  const input = temporaryStoryPath(jobDirectory, "voice-regenerate-input");
  const output = temporaryStoryPath(jobDirectory, "voice-regenerate-output");
  writeJsonAtomic(input, initialDraft.story);
  const args = [
    cli("enrich-story-with-llm.mjs"), input,
    "--output", output,
    "--force",
    "--indices", indices.join(","),
    "--no-apply-overrides",
  ];
  if (params.model) args.push("--model", String(params.model));
  if (params.project) args.push("--project", String(params.project));
  if (params.location) args.push("--location", String(params.location));
  run(process.execPath, args);

  const generated = readJson(output);
  const latestDraft = loadDraft(workspace.id, "tool2");
  if (!latestDraft || latestDraft.baseRevision !== initialDraft.baseRevision) {
    throw new Error("The tool2 review draft changed to another base revision while regenerating");
  }
  const next = structuredClone(latestDraft);
  const changes = [];
  for (const index of indices) {
    const before = String(next.story.content[index]?.TextJpVoice ?? "");
    const after = String(generated.content[index]?.TextJpVoice ?? "");
    next.story.content[index].TextJpVoice = after;
    for (const issue of next.issues.filter(issue => issue.index === index)) {
      next.decisions[issue.id] = "pending";
    }
    changes.push({ index, before, after, changed: before !== after });
  }
  const model = String(params.model || process.env.GEMINI_MODEL || "gemini-3.7-flash");
  next.regenerationHistory = [...(next.regenerationHistory ?? []), {
    regeneratedAt: nowIso(),
    model,
    indices,
    changes,
  }];
  saveDraft(workspace.id, "tool2", next);
  return {
    stage: "voice-regenerate",
    result: {
      model,
      requestedRows: indices.length,
      changedRows: changes.filter(change => change.changed).length,
      indices,
    },
  };
}

export async function scanVoiceAvailability(story, {
  skipVoiced = false, aliasFor = () => undefined, characterRows,
} = {}) {
  const sourceKeys = [...new Set(story.content
    .filter(unit => !skipVoiced || !String(unit.VoiceJp ?? "").trim())
    .map(unit => parseScenarioScriptSpeakers(unit).dialogueSpeaker)
    .filter(Boolean))]
    .filter(stableKey => !/^\?{2,}$/u.test(stableKey));
  const stableKeys = [...new Set(sourceKeys.map(key => aliasFor(key) ?? key))];
  if (!stableKeys.length) return [];
  const cachePath = path.join(
    localFilesRoot,
    "create-story",
    "_shared",
    "gamekee-voice-catalog-cache.json",
  );
  const cache = readJson(cachePath, { schemaVersion: 1, characters: null, content: {} });
  const cacheAge = cache.characters?.checkedAt
    ? Date.now() - Date.parse(cache.characters.checkedAt)
    : Number.POSITIVE_INFINITY;
  let remoteCharacters = cacheAge < 24 * 60 * 60 * 1000 && Array.isArray(cache.characters?.items)
    ? cache.characters.items
    : null;
  const characterNameFor = playerCharacterNameByKey(characterRows);
  const students = readPlayerStudents();
  const items = [];
  for (const stableKey of stableKeys) {
    const custom = presidentVoiceReference(stableKey, path.join(localFilesRoot, "ba-characters"));
    if (custom) {
      items.push({ stableKey, characterName: custom.characterName, available: true, reason: custom.source, voiceLineCount: 1, japaneseAudioCount: 1 });
      continue;
    }
    const characterName = characterNameFor(stableKey);
    if (!characterName) {
      items.push({ stableKey, characterName: "", available: false, reason: "player-character-unresolved" });
      continue;
    }
    const voiceDirectory = path.join(localFilesRoot, "ba-characters", characterName, "语音");
    const localCount = countLocalVoiceReferences(voiceDirectory);
    if (localCount > 0) {
      items.push({
        stableKey, characterName, available: true, reason: "local-reference",
        voiceLineCount: localCount, japaneseAudioCount: localCount,
      });
      continue;
    }
    if (!remoteCharacters) {
      remoteCharacters = await fetchCharacterList();
      cache.characters = { checkedAt: nowIso(), items: remoteCharacters };
      writeJsonAtomic(cachePath, cache);
    }
    let remoteCharacter;
    try {
      remoteCharacter = searchCharacterWithStudentAliases(remoteCharacters, characterName, students);
    } catch (error) {
      if (!(error instanceof GameKeeAmbiguousCharacterError)) throw error;
      items.push({ stableKey, characterName, available: false, reason: "download-source-ambiguous" });
      continue;
    }
    if (!remoteCharacter) {
      items.push({ stableKey, characterName, available: false, reason: "download-source-missing" });
      continue;
    }
    const contentId = String(remoteCharacter.content_id);
    let contentSummary = normalizeVoiceCatalogSummary(cache.content?.[contentId]);
    if (
      contentSummary?.checkedAt &&
      Date.now() - Date.parse(contentSummary.checkedAt) >= 7 * 24 * 60 * 60 * 1000
    ) {
      contentSummary = null;
    }
    if (!contentSummary) {
      let content;
      try {
        content = await fetchContentJson(remoteCharacter.content_id);
      } catch (error) {
        const noVersions = error instanceof GameKeeContentUnavailableError;
        if (noVersions ||
            /illustrated-book.*暂不支持/iu.test(String(error.message))) {
          items.push({
            stableKey,
            characterName,
            available: false,
            reason: noVersions ? "download-source-no-version" : "download-source-unsupported",
            remoteName: remoteCharacter.name,
            contentId: remoteCharacter.content_id,
          });
          continue;
        }
        throw error;
      }
      contentSummary = summarizeVoiceCatalog(content, { checkedAt: nowIso() });
      cache.content ??= {};
      cache.content[contentId] = contentSummary;
      writeJsonAtomic(cachePath, cache);
    }
    const { voiceLineCount, japaneseAudioCount } = contentSummary;
    items.push({
      stableKey,
      characterName,
      available: japaneseAudioCount > 0,
      reason: japaneseAudioCount > 0 ? "japanese-voice-found" : "japanese-voice-missing",
      remoteName: remoteCharacter.name,
      contentId: remoteCharacter.content_id,
      voiceLineCount,
      japaneseAudioCount,
    });
  }
  const byKey = new Map(items.map(item => [item.stableKey, item]));
  return sourceKeys.map(stableKey => {
    const target = aliasFor(stableKey);
    const item = byKey.get(target ?? stableKey);
    return target ? { ...item, stableKey, aliasTarget: target } : item;
  });
}

async function voiceCatalog(workspace) {
  const current = getRevision(workspace.id);
  if (!current) throw new Error("A story revision is required");
  const items = await scanVoiceAvailability(current.story);
  const result = {
    schemaVersion: 1,
    checkedAt: nowIso(),
    sourceRevision: current.name,
    storyDigest: storyDigest(current.story),
    items,
  };
  writeJsonAtomic(versionResourcePath(workspace.id, "voice-availability.json"), result);
  return { stage: "voice-catalog", ...result };
}

export async function productionSpeakerScan(workspace, { scanAvailability = scanVoiceAvailability } = {}) {
  const currentProduction = hasProduction(workspace.id)
    ? getProduction(workspace.id, { includeStory: false, includeHistory: false })
    : null;
  const isCustomStory = currentProduction?.base?.source === "custom-story";
  const story = productionInputStory(workspace.id, { includeCn: false, includeScript: false });
  const characterRows = playerCharacterRows();
  const aliasFor = scenarioVoiceAliases(characterRows);
  const availability = await scanAvailability(story, { skipVoiced: !isCustomStory, aliasFor, characterRows });
  const availabilityByKey = new Map(availability.map(item => [item.stableKey, item]));
  const nameByKey = playerCharacterNameByKey(characterRows);
  const inferences = await inferCollectiveSpeakers(story, {
    resolveCharacterName: key => availabilityByKey.get(key)?.characterName || nameByKey(key),
  });
  const storyIndicesBySpeaker = new Map();
  story.content.forEach((unit, storyIndex) => {
    if (!isCustomStory && String(unit.VoiceJp ?? "").trim()) return;
    const { dialogueSpeaker } = parseScenarioScriptSpeakers(unit);
    if (!dialogueSpeaker) return;
    const indices = storyIndicesBySpeaker.get(dialogueSpeaker) ?? [];
    indices.push(storyIndex);
    storyIndicesBySpeaker.set(dialogueSpeaker, indices);
  });
  const items = [];
  const known = new Set();
  story.content.forEach((unit, storyIndex) => {
    if (!isCustomStory && String(unit.VoiceJp ?? "").trim()) return;
    if (!new Set(["dialogue", "narration"]).has(inferScenarioRole(unit))) return;
    const { dialogueSpeaker } = parseScenarioScriptSpeakers(unit);
    if (!dialogueSpeaker) return;
    const catalog = availabilityByKey.get(dialogueSpeaker) ?? {
      stableKey: dialogueSpeaker,
      characterName: "",
      available: false,
      reason: "player-character-unresolved",
    };
    const useNpc = ["download-source-no-version", "download-source-ambiguous"].includes(catalog.reason);
    const exceptional = !useNpc && (isUnknownScenarioSpeaker(dialogueSpeaker) ||
      shouldReviewAsCollectiveScenarioSpeaker(
        dialogueSpeaker,
        catalog.characterName,
      ));
    if (exceptional) {
      items.push({
        stableKey: `line:${storyIndex}`,
        storyIndex,
        storyIndices: [storyIndex],
        sourceSpeaker: dialogueSpeaker,
        characterName: "",
        available: false,
        requiresHuman: true,
        reason: isUnknownScenarioSpeaker(dialogueSpeaker)
          ? "unknown-speaker"
          : "collective-speaker",
        resolution: null,
        ...(inferences.has(storyIndex) ? { inference: inferences.get(storyIndex) } : {}),
      });
      return;
    }
    if (known.has(dialogueSpeaker)) return;
    known.add(dialogueSpeaker);
    const hasCharacterResolution = catalog.available === true ||
      (catalog.aliasTarget && isUnavailableVoiceReason(catalog.reason));
    const resolution = useNpc ? { type: "npc" } : hasCharacterResolution ? {
      type: "character",
      stableKey: catalog.aliasTarget ?? dialogueSpeaker,
      characterName: catalog.characterName,
    } : null;
    items.push({
      ...catalog,
      sourceSpeaker: dialogueSpeaker,
      storyIndices: [...(storyIndicesBySpeaker.get(dialogueSpeaker) ?? [])],
      requiresHuman: !resolution,
      resolution,
    });
  });
  recordSpeakerScan(workspace.id, items, { catalogCheckedAt: nowIso() });
  return {
    stage: "production-speaker-scan",
    total: items.length,
    automatic: items.filter(item => !item.requiresHuman).length,
    requiresHuman: items.filter(item => item.requiresHuman).length,
  };
}

function replaceScriptSpeaker(unit, sourceSpeaker, nextSpeaker) {
  unit.ScriptKr = replaceScenarioDialogueSpeaker(
    unit.ScriptKr,
    nextSpeaker,
    sourceSpeaker,
  );
}

function namedNpcSpeakers(items) {
  const keys = automaticNpcSpeakerKeys(items);
  for (const item of items) {
    if (!Number.isSafeInteger(item.storyIndex) && item.resolution?.type === "npc") {
      keys.add(item.stableKey);
    }
  }
  return keys;
}

export function prepareProductionVoiceInput(workspace, { requireScript = true } = {}) {
  const production = getProduction(workspace.id, { includeStory: false, includeHistory: false });
  if (!production.voice.speakers.ready) throw new Error("Resolve all speaker exceptions first");
  if (requireScript && !production.voice.script.ready) {
    throw new Error("Approve the overall voice script first");
  }
  const story = productionInputStory(workspace.id, { includeCn: true, includeScript: true });
  const items = production.voice.speakers.items;
  if (productionPaths(workspace.id).isolatedVoiceOutput && production.base.baseline?.adopted) {
    const missing = productionTtsIndices(production, story).filter(index => !items.some(item =>
      item.resolution && item.storyIndices?.includes(index)));
    if (missing.length) throw new Error(`新增 ${productionPaths(workspace.id).voiceProvider} 配音需要覆盖继承语音的说话人：请切换到该后端，重新扫描说话人并准备参考音（${missing.length} 行）`);
  }

  for (const index of production.voice.script.speakerSkippedIndices) {
    story.content[index].TextJpVoice = "";
    story.content[index].VoiceJp = "";
  }
  const speakerReviews = [];
  const npcSpeakers = namedNpcSpeakers(items);
  for (const item of items) {
    const resolution = item.resolution;
    if (!resolution) continue;
    if (resolution.type === "collective") {
      const members = [...new Set((resolution.members ?? []).map(String).map(value => value.trim()).filter(Boolean))];
      if (members.length < 2) {
        throw new Error(`Collective speaker at line ${item.storyIndex} requires at least two members`);
      }
      if (effectiveTtsText(story.content[item.storyIndex] ?? {})) {
        speakerReviews.push({
          storyIndex: item.storyIndex,
          kind: "collective",
          members,
          evidence: "人工确认的团体发言成员",
        });
      }
      continue;
    }
    if (!new Set(["character", "npc"]).has(resolution.type)) continue;
    const nextSpeaker = resolution.type === "npc"
      ? "__anonymous_npc__"
      : String(resolution.stableKey ?? "").trim();
    if (!nextSpeaker) throw new Error(`Speaker ${item.sourceSpeaker} needs a stable character key`);
    const applicableIndices = story.content.flatMap((unit, index) => {
      const applies = Number.isSafeInteger(item.storyIndex)
        ? index === item.storyIndex
        : parseScenarioScriptSpeakers(unit).dialogueSpeaker === item.sourceSpeaker;
      return applies ? [index] : [];
    });
    const useNpcVoice = resolution.type === "npc" || npcSpeakers.has(nextSpeaker);
    const needsReviewedLine = useNpcVoice || item.reason === "unknown-speaker";
    if (needsReviewedLine) {
      for (const storyIndex of applicableIndices) {
        if (!effectiveTtsText(story.content[storyIndex] ?? {})) continue;
        speakerReviews.push({
          storyIndex,
          kind: "unknown-speaker",
          resolution: useNpcVoice ? "anonymous" : "character",
          resolvedSpeaker: nextSpeaker,
          evidence: useNpcVoice
            ? "使用已确认角色的 NPC 音色"
            : `人工确认未知说话人为 ${resolution.characterName || nextSpeaker}`,
        });
      }
      continue;
    }
    for (const storyIndex of applicableIndices) {
      replaceScriptSpeaker(story.content[storyIndex], item.sourceSpeaker, nextSpeaker);
    }
  }
  const config = buildCollectiveVoiceConfig(workspace, story, speakerReviews);
  return { production, story, config };
}

function ensureProductionCharacterResources(production) {
  const characterNameFor = playerCharacterNameByKey();
  const stableKeys = new Set();
  for (const item of production.voice.speakers.items) {
    const resolution = item.resolution;
    if (resolution?.type === "character") stableKeys.add(String(resolution.stableKey));
    if (resolution?.type === "collective") {
      for (const member of resolution.members ?? []) stableKeys.add(String(member));
    }
  }
  const downloaded = [];
  const npcSpeakers = namedNpcSpeakers(production.voice.speakers.items);
  const characterRoot = path.join(localFilesRoot, "ba-characters");
  for (const stableKey of stableKeys) {
    if (npcSpeakers.has(stableKey)) {
      console.log(`Reference ${stableKey}: use designed NPC voice`);
      continue;
    }
    if (presidentVoiceReference(stableKey, characterRoot)) continue;
    const item = production.voice.speakers.items.find(candidate =>
      candidate.resolution?.type === "character" && candidate.resolution.stableKey === stableKey);
    const characterName = String(presidentVoiceProfile(stableKey)?.characterName || item?.resolution?.characterName || characterNameFor(stableKey)).trim();
    if (!characterName) throw new Error(`Cannot resolve a Chinese character name for ${stableKey}`);
    const voiceDirectory = path.join(characterRoot, characterName, "语音");
    if (!countLocalVoiceReferences(voiceDirectory)) {
      downloadCharacter({ characterName, useRequestedDirectory: true });
      downloaded.push(characterName);
    }
  }
  return downloaded;
}

export function ttsProviderArguments(params = {}, manifest = {}) {
  const provider = params.ttsProvider || manifest.provider || process.env.STORY_TTS_PROVIDER || "zerotts";
  if (!["zerotts", "gufo"].includes(provider)) throw new Error("Unsupported TTS provider");
  const args = ["--tts-provider", provider];
  if (provider === "gufo") {
    const gufoUrl = params.gufoUrl || (manifest.provider === "gufo" ? manifest.ttsBaseUrl : "");
    const gufoModel = params.gufoModel || (manifest.provider === "gufo" ? manifest.model : "");
    if (gufoUrl) {
      const parsed = new URL(gufoUrl);
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("GUFO URL must use HTTP or HTTPS");
      args.push("--tts-base-url", String(gufoUrl));
    }
    if (gufoModel) args.push("--model", String(gufoModel));
    if (params.gufoSeed !== undefined) {
      if (!Number.isInteger(params.gufoSeed) || params.gufoSeed < 0 || params.gufoSeed > 0xffffffff) throw new Error("GUFO seed must be a uint32");
      args.push("--seed", String(params.gufoSeed));
    }
  }
  return args;
}

function runProductionTts(workspace, stage, params = {}) {
  const paths = productionPaths(workspace.id);
  const { production, story, config } = prepareProductionVoiceInput(workspace, {
    requireScript: stage !== "prepare",
  });
  fs.mkdirSync(paths.ttsRoot, { recursive: true });
  writeJsonAtomic(paths.ttsInputStory, story);
  writeJsonAtomic(paths.ttsSpeakerConfig, config);
  writeJsonAtomic(paths.ttsReferenceSelections, production.voice.references.selections ?? {});
  const args = [
    cli("voice-zero-tts.mjs"), paths.ttsInputStory,
    "--type", workspace.identity.type,
    "--story-id", workspace.identity.storyId,
    "--stage", stage,
    "--npc-analysis-model", workspaceNpcAnalysisModel(workspace.id, params.npcAnalysisModel),
    "--manifest", paths.ttsManifest,
    "--collective-config", paths.ttsSpeakerConfig,
    "--reference-selection", paths.ttsReferenceSelections,
    ...ttsProviderArguments({ ...params, ttsProvider: paths.voiceProvider }, readJson(paths.ttsManifest, {})),
  ];
  if (paths.isolatedVoiceOutput || production.base.voiceMigration) args.push("--local-file-root", path.join(paths.ttsRoot, "audio"));
  if (workspace.identity.directoryId) args.push("--directory-id", workspace.identity.directoryId);
  if (production.voice.script.effectiveSkippedIndices.length) {
    args.push("--skip-indices", production.voice.script.effectiveSkippedIndices.join(","));
  }
  const availableIndices = stage === "prepare"
    ? productionVoiceIndices(story).filter(index =>
      !production.voice.script.effectiveSkippedIndices.includes(index))
    : productionTtsIndices(production, story);
  const requestedIndices = Array.isArray(params.indices) && params.indices.length
    ? params.indices.map(Number).filter(index => availableIndices.includes(index))
    : availableIndices;
  if (requestedIndices.length) {
    args.push("--indices", requestedIndices.join(","));
  }
  if (params.force) args.push("--force");
  run(process.execPath, args);
  return { paths, production };
}

export function productionReferencePrepare(workspace, params = {}) {
  const before = prepareProductionVoiceInput(workspace, { requireScript: false }).production;
  const story = productionInputStory(workspace.id, { includeCn: true, includeScript: true });
  if (!productionVoiceIndices(story).some(index => !before.voice.script.effectiveSkippedIndices.includes(index))) {
    writeReferenceArtifact(workspace.id, {}, {
      note: "当前台词已有语音或已标记无语音，无需准备参考音",
      source: "existing-viewer-baseline",
    });
    return { stage: "production-reference-prepare", downloaded: [], speakers: 0 };
  }
  const downloaded = ensureProductionCharacterResources(before);
  const { paths } = runProductionTts(workspace, "prepare", params);
  const manifest = readJson(paths.ttsManifest);
  const selections = Object.fromEntries(Object.entries(manifest.references ?? {})
    .filter(([, reference]) => !reference.presetReference)
    .map(([speaker, reference]) => [speaker, (reference.clips ?? []).map(clip => String(clip.name))]));
  shareReferenceSelections(workspace.id, selections, { defaultOnly: true });
  writeReferenceArtifact(workspace.id, selections, {
    note: "一键拉取并自动选择参考音",
    source: "automatic",
    manifestDigest: jsonDigest(manifest.references ?? {}),
  });
  return { stage: "production-reference-prepare", downloaded, speakers: Object.keys(selections).length };
}

function productionTtsOne(workspace, params = {}) {
  const current = getProduction(workspace.id, { includeStory: false, includeHistory: false });
  const canonicalInput = productionInputStory(workspace.id, { includeCn: true, includeScript: true });
  if (!productionTtsIndices(current, canonicalInput).length) {
    const paths = productionPaths(workspace.id);
    fs.mkdirSync(paths.ttsRoot, { recursive: true });
    writeJsonAtomic(paths.ttsOutputStory, canonicalInput);
    writeJsonAtomic(paths.ttsState, {
      schemaVersion: 1,
      completedAt: nowIso(),
      inputs: {
        speakers: current.voice.speakers.digest,
        references: current.voice.references.digest,
        script: current.voice.script.digest,
        skipped: jsonDigest(current.voice.script.effectiveSkippedIndices),
      },
      storyDigest: storyDigest(canonicalInput),
    });
    return {
      stage: "production-tts",
      manifestPath: paths.ttsManifest,
      outputStoryPath: paths.ttsOutputStory,
      voicedRows: canonicalInput.content.filter(unit => String(unit.VoiceJp ?? "").trim()).length,
      reusedExistingVoice: true,
    };
  }
  const { paths, production } = runProductionTts(workspace, "all", params);
  const publishedTransformed = path.join(paths.ttsRoot, "published-transformed-story.json");
  const publishArgs = [
    cli("publish-voice-r2.mjs"), paths.ttsInputStory,
    "--type", workspace.identity.type,
    "--output", publishedTransformed,
    "--manifest", paths.ttsManifest,
  ];
  if (paths.isolatedVoiceOutput) publishArgs.push(
    "--local-file-root", path.join(paths.ttsRoot, "audio"),
    "--key-prefix", `${process.env.R2_KEY_PREFIX || "ba-story-viewer"}/voice-outputs/${workspace.identity.type}/${workspace.identity.storyId}/${workspace.activeVersionId}/${paths.voiceProvider}`,
  );
  if (workspace.identity.directoryId) publishArgs.push("--directory-id", workspace.identity.directoryId);
  if (production.voice.script.effectiveSkippedIndices.length) {
    publishArgs.push("--skip-indices", production.voice.script.effectiveSkippedIndices.join(","));
  }
  if (params.proxy) publishArgs.push("--proxy", String(params.proxy));
  run(process.execPath, publishArgs);
  const published = readJson(publishedTransformed);
  const canonical = productionInputStory(workspace.id, { includeCn: true, includeScript: true });
  canonical.content.forEach((unit, index) => {
    unit.VoiceJp = String(published.content?.[index]?.VoiceJp ?? "");
    unit.VoiceJpGainDb = Number(published.content?.[index]?.VoiceJpGainDb || 0);
  });
  writeJsonAtomic(paths.ttsOutputStory, canonical);
  const latest = getProduction(workspace.id, { includeStory: false, includeHistory: false });
  writeJsonAtomic(paths.ttsState, {
    schemaVersion: 1,
    completedAt: nowIso(),
    inputs: {
      speakers: latest.voice.speakers.digest,
      references: production.voice.references.digest,
      script: latest.voice.script.digest,
      skipped: jsonDigest(latest.voice.script.effectiveSkippedIndices),
    },
    storyDigest: storyDigest(canonical),
  });
  return {
    stage: "production-tts",
    manifestPath: paths.ttsManifest,
    outputStoryPath: paths.ttsOutputStory,
    voicedRows: canonical.content.filter(unit => String(unit.VoiceJp ?? "").trim()).length,
  };
}

function runVoiceOutputChild(workspace, action, provider, params, jobDirectory) {
  const directory = path.join(jobDirectory, provider);
  fs.mkdirSync(directory, { recursive: true });
  const paramsPath = path.join(directory, "params.json");
  writeJsonAtomic(paramsPath, { ...params, voiceOutput: provider, ttsProvider: provider });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), workspace.id, action, paramsPath, directory], {
      cwd: appRoot, env: process.env, stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => process.stdout.write(`[${provider}] ${chunk}`));
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(readJson(path.join(directory, "stage-result.json"), {})) : reject(new Error(`${action} exited ${code}`)));
  });
}

export function productionTts(workspace, params = {}, jobDirectory) {
  if (hasVoiceOutputContext()) return productionTtsOne(workspace, params);
  if (params.ttsProviders || params.ttsProvider) configureVoiceOutputs(workspace.id, { providers: params.ttsProviders || [params.ttsProvider] });
  const paths = productionPaths(workspace.id);
  const providers = paths.voiceSelection.providers;
  if (providers.length === 1) return withVoiceOutput(providers[0], () => productionTtsOne(workspace, params));
  return runVoiceOutputOperations(providers, provider => runVoiceOutputChild(workspace, "production-tts-provider", provider, params, jobDirectory));
}

async function productionRecord(workspace, params, jobDirectory) {
  const paths = productionPaths(workspace.id);
  const providers = paths.voiceSelection.providers;
  if (providers.length === 1) return withVoiceOutput(providers[0], () => productionRecordOne(workspace, params));
  // Record each voice output in order and reuse the player built once for this run.
  run("pnpm", ["build"], { cwd: path.resolve(appRoot, "../../lib/ba-story-player") });
  return runVoiceOutputOperations(providers, provider => {
    const existing = getProduction(workspace.id, { includeStory: false, includeHistory: false }).recording;
    if (existing.current && !params.force) return { reused: true, output: existing.output };
    return runVoiceOutputChild(workspace, "production-record-provider", provider, { ...params, skipPlayerBuild: true }, jobDirectory);
  }, { parallel: false });
}

function tts(workspace, params, jobDirectory) {
  const current = getRevision(workspace.id);
  const stage = String(params.ttsStage || "prepare");
  if (!new Set(["prepare", "upload", "tasks", "poll", "all"]).has(stage)) {
    throw new Error(`Invalid TTS stage: ${stage}`);
  }
  const manifestPath = versionTtsManifestPath(workspace.id, { migrateLegacy: true });
  const args = [
    cli("voice-zero-tts.mjs"), current.storyPath,
    "--type", workspace.identity.type,
    "--story-id", workspace.identity.storyId,
    "--stage", stage,
    "--manifest", manifestPath,
  ];
  const skippedIndices = reviewedTtsSkippedIndices(workspace, current.story);
  if (skippedIndices.length) args.push("--skip-indices", skippedIndices.join(","));
  let collectiveConfig = path.join(current.root, "collective-voice-config.json");
  if (!fs.existsSync(collectiveConfig)) {
    // Revisions created before the workbench stored this artifact must remain runnable.
    // Rebuild it in the disposable job directory without mutating the immutable revision.
    const review1Revision = getLatestRevisionForStage(workspace.id, "review-1");
    if (!review1Revision) {
      throw new Error("Tool 1 speaker review is required before preparing voice resources");
    }
    const speakerReviews = readJson(review1Revision.resultPath, {}).speakerReviews ?? [];
    collectiveConfig = path.join(jobDirectory, "collective-voice-config.json");
    writeJsonAtomic(
      collectiveConfig,
      buildCollectiveVoiceConfig(workspace, current.story, speakerReviews),
    );
  }
  args.push("--collective-config", collectiveConfig);
  const referenceSelections = versionResourcePath(
    workspace.id, "reference-selections.json", { legacyFallback: true },
  );
  if (fs.existsSync(referenceSelections)) {
    args.push("--reference-selection", referenceSelections);
  }
  if (workspace.identity.directoryId) args.push("--directory-id", workspace.identity.directoryId);
  if (params.missingOnly) args.push("--missing-only");
  if (params.changedOnly) args.push("--changed-only");
  if (Array.isArray(params.indices) && params.indices.length) {
    args.push("--indices", params.indices.join(","));
  }
  if (params.force) args.push("--force");
  args.push(...ttsProviderArguments(params, readJson(manifestPath, {})));
  run(process.execPath, args);
  const archived = archiveTtsAudio(workspace, manifestPath);
  return { stage: "tts", ttsStage: stage, manifestPath, archived };
}

function ttsLineRevise(workspace, params, jobDirectory) {
  const current = getRevision(workspace.id);
  const review2 = getLatestRevisionForStage(workspace.id, "review-2");
  if (!current || !review2) throw new Error("An approved Japanese voice script is required");
  const index = Number(params.index);
  const text = String(params.ttsText ?? "").trim();
  const note = String(params.note ?? "").trim();
  if (!Number.isSafeInteger(index) || index < 0 || !current.story.content[index]) {
    throw new Error("A valid voice line index is required");
  }
  if (!text || text.length > 2000) throw new Error("TTS text must contain 1-2000 characters");
  if (!note || note.length > 500) throw new Error("A 1-500 character revision note is required");
  const previousResult = readJson(review2.resultPath, {});
  const planIndex = (previousResult.ttsPlan ?? []).findIndex(item => Number(item.index) === index);
  if (planIndex < 0) throw new Error(`Story line ${index} is not an approved voice line`);

  const story = structuredClone(current.story);
  const before = String(story.content[index].TextJpVoice ?? story.content[index].TextJp ?? "").trim();
  story.content[index].TextJpVoice = text;
  const ttsPlan = structuredClone(previousResult.ttsPlan);
  ttsPlan[planIndex] = {
    ...ttsPlan[planIndex],
    expected: { ...ttsPlan[planIndex].expected, ttsText: text },
    contentLength: text.length,
    scanDigest: jsonDigest([String(story.content[index].ScriptKr ?? ""), text]),
  };
  const review1 = getLatestRevisionForStage(workspace.id, "review-1");
  const speakerReviews = review1
    ? readJson(review1.resultPath, {}).speakerReviews ?? []
    : [];
  const revision = createRevision(workspace.id, {
    stage: "review-2",
    story,
    result: {
      approvedAt: nowIso(),
      reviewDigest: jsonDigest({ inputRevision: current.name, index, before, after: text, note }),
      summary: { localizedRevision: true, changedLines: before === text ? 0 : 1 },
      ttsPlan,
      ttsSkippedIndices: previousResult.ttsSkippedIndices ?? [],
      ttsForcedIndices: previousResult.ttsForcedIndices ?? [],
      localizedRevision: { index, before, after: text, note, revisedAt: nowIso() },
    },
    inputRevision: current.name,
    metadata: { humanReviewed: true, localizedVoiceRevision: true },
    extraJsonFiles: {
      "collective-voice-config.json": buildCollectiveVoiceConfig(workspace, story, speakerReviews),
    },
  });
  const synthesis = tts(loadWorkspace(workspace.id), {
    ttsStage: "all",
    indices: [index],
    force: true,
  }, jobDirectory);
  return {
    stage: "tts-line-revise",
    revision: revision.name,
    index,
    before,
    after: text,
    note,
    synthesis,
  };
}

function ttsLineSkip(workspace, params) {
  const current = getRevision(workspace.id);
  const review2 = getLatestRevisionForStage(workspace.id, "review-2");
  if (!current || !review2) throw new Error("An approved Japanese voice script is required");
  const index = Number(params.index);
  const skipped = params.skipped === true;
  if (!Number.isSafeInteger(index) || index < 0 || !current.story.content[index]) {
    throw new Error("A valid voice line index is required");
  }
  const previousResult = readJson(review2.resultPath, {});
  const skipDecision = applyTtsSkipDecision(
    current.story,
    previousResult,
    index,
    skipped,
  );
  const skippedIndices = new Set(skipDecision.ttsSkippedIndices);
  const existingPlan = structuredClone(previousResult.ttsPlan ?? []);
  if (skipped === skipDecision.wasSkipped) {
    throw new Error(`Story line ${index} is already ${skipped ? "skipped" : "enabled"}`);
  }
  const story = structuredClone(current.story);
  let ttsPlan = existingPlan.filter(item => Number(item.index) !== index);
  if (skipped) {
    story.content[index].VoiceJp = "";
  } else {
    const text = effectiveTtsText(story.content[index]);
    const speaker = parseScenarioScriptSpeakers(story.content[index]).dialogueSpeaker;
    if (!text || !speaker) throw new Error(`Story line ${index} cannot be restored to TTS`);
    ttsPlan.push({
      index,
      speakerKr: speaker,
      expected: { ttsText: text },
      contentLength: text.length,
      scanDigest: jsonDigest([String(story.content[index].ScriptKr ?? ""), text]),
    });
    ttsPlan.sort((left, right) => left.index - right.index);
  }
  const review1 = getLatestRevisionForStage(workspace.id, "review-1");
  const speakerReviews = review1 ? readJson(review1.resultPath, {}).speakerReviews ?? [] : [];
  const revision = createRevision(workspace.id, {
    stage: "review-2",
    story,
    result: {
      approvedAt: nowIso(),
      reviewDigest: jsonDigest({ inputRevision: current.name, index, skipped }),
      summary: { localizedSkipDecision: true },
      ttsPlan,
      ttsSkippedIndices: skipDecision.ttsSkippedIndices,
      ttsForcedIndices: skipDecision.ttsForcedIndices,
      localizedSkipDecision: { index, skipped, decidedAt: nowIso() },
    },
    inputRevision: current.name,
    metadata: { humanReviewed: true, localizedVoiceRevision: true },
    extraJsonFiles: {
      "collective-voice-config.json": buildCollectiveVoiceConfig(workspace, story, speakerReviews),
    },
  });
  return { stage: "tts-line-skip", revision: revision.name, index, skipped };
}

function archiveTtsAudio(workspace, manifestPath) {
  if (!fs.existsSync(manifestPath)) return 0;
  const manifest = readJson(manifestPath);
  const archiveRoot = path.join(
    workspace.paths.root, "versions", workspace.activeVersionId, "tts", "audio",
  );
  let archived = 0;
  const visit = (task, suffix = "") => {
    if (!task || typeof task !== "object") return;
    const source = String(task.audioPath ?? "");
    if (source && fs.existsSync(source)) {
      const token = String(task.downloadedTaskId || task.taskId || task.mix?.inputsHash || "audio")
        .replace(/[^A-Za-z0-9._-]+/gu, "-")
        .slice(0, 80);
      const index = String(Number.isSafeInteger(task.index) ? task.index : "line").padStart(4, "0");
      const destination = path.join(archiveRoot, `${index}${suffix}-${token}.mp3`);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      if (path.resolve(source) !== path.resolve(destination) && !fs.existsSync(destination)) {
        fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
      }
      task.audioPath = destination;
      archived += 1;
    }
    for (const [speaker, member] of Object.entries(task.members ?? {})) {
      visit(member, `-${String(speaker).replace(/[^A-Za-z0-9._-]+/gu, "-").slice(0, 40)}`);
    }
  };
  Object.values(manifest.tasks ?? {}).forEach(task => visit(task));
  writeJsonAtomic(manifestPath, manifest);
  return archived;
}

function downloadCharacter(params) {
  const characterName = String(params.characterName ?? "").trim();
  if (!characterName || characterName.length > 80 || /[\\/]/u.test(characterName)) {
    throw new Error("A valid characterName is required");
  }
  const args = [cli("download-ba-character.mjs"), characterName];
  if (params.useRequestedDirectory) args.push("--output-name", characterName);
  run(process.execPath, args);
  return { stage: "download-character", characterName };
}

function downloadMissingCharacters(workspace) {
  const resources = reconcileWorkspace(workspace.id).resources;
  const characterNames = [...new Set(resources.items
    .filter(item => !item.resourceReady && item.manualSelectionAvailable && item.characterId)
    .map(item => String(item.characterName ?? "").trim())
    .filter(Boolean))];
  console.log(`Missing character resource directories: ${characterNames.length}`);
  characterNames.forEach((characterName, index) => {
    console.log(`\n═══ Character ${index + 1}/${characterNames.length}: ${characterName} ═══`);
    downloadCharacter({ characterName });
  });
  return {
    stage: "download-missing-characters",
    total: characterNames.length,
    downloaded: characterNames,
  };
}

function syncTables(params) {
  const args = [cli("sync-ba-story-data.mjs")];
  if (params.skipDownload) args.push("--skip-download");
  if (params.dataDir) args.push("--data-dir", String(params.dataDir));
  if (params.region) args.push("--region", String(params.region));
  if (params.proxy) args.push("--proxy", String(params.proxy));
  run(process.execPath, args);
  return { stage: "sync" };
}

function eventIndex(workspace, params) {
  if (workspace.identity.type !== "event") throw new Error("Event index only applies to event stories");
  const place = String(params.place ?? "").toLowerCase();
  if (!new Set(["shanhaijing", "millennium", "trinity"]).has(place)) {
    throw new Error("place must be shanhaijing, millennium, or trinity");
  }
  run(process.execPath, [
    cli("generate-event-story-index.mjs"), workspace.identity.storyId,
    "--place", place,
  ]);
  const output = path.join(appRoot, "src", "index", "eventStoryIndex.generated.json");
  if (!fs.existsSync(output)) throw new Error(`Event index output is missing: ${output}`);
  return { stage: "event-index", place, output, size: fs.statSync(output).size };
}

function productionEventIndex(workspace, params) {
  if (workspace.identity.type !== "event") {
    throw new Error("Only event stories use the generated event index");
  }
  const production = getProduction(workspace.id, { includeStory: false, includeHistory: false });
  if (!production.publicArtifact.current) throw new Error("Publish the current assembly first");
  const result = eventIndex(workspace, params);
  writeJsonAtomic(productionPaths(workspace.id).eventIndex, {
    schemaVersion: 1,
    completedAt: nowIso(),
    assemblyDigest: production.assembly.manifest.storyDigest,
    place: result.place,
    output: result.output,
  });
  return { ...result, stage: "production-event-index" };
}

function recordStory(workspace, params) {
  const typePrefix = {
    event: "eventStory", group: "groupStory", favor: "favorStory",
    main: "mainStory", mini: "miniStory", other: "otherStory",
  }[workspace.identity.type];
  const recordingStoryPath = `${typePrefix}/${workspace.identity.storyId}`;
  const args = [recordingStoryPath, `--subtitle=${params.subtitle || "cn"}`, ...recordingModeArguments(params)];
  const review1 = getLatestRevisionForStage(workspace.id, "review-1");
  const recordingPreSelections = review1
    ? readJson(review1.resultPath, {}).recordingPreSelections ?? []
    : [];
  const preselectionArguments = [cli("preselect-options.mjs"), recordingStoryPath];
  for (const selection of recordingPreSelections) {
    preselectionArguments.push(`--selection=${selection.storyIndex}:${selection.selectionGroup}`);
  }
  run(process.execPath, preselectionArguments);
  if (params.headed) args.push("--no-headless");
  run(path.join(appRoot, "run-record.sh"), args, {
    env: { ...process.env, ...(params.skipPlayerBuild ? { BA_SKIP_PLAYER_BUILD: "1" } : {}) },
  });
  const resolved = resolveRecordOutputPath(args[0], {
    subtitleLanguage: params.subtitle || "cn",
    appRoot,
  });
  const output = path.join(appRoot, "scripts", "record-story", "videos", `${resolved.relativeBasePath}.mp4`);
  if (!fs.existsSync(output) || fs.statSync(output).size === 0) {
    throw new Error(`Recording output is missing: ${output}`);
  }
  const archive = path.join(
    workspace.paths.root, "versions", workspace.activeVersionId, "record",
    `${path.basename(output, ".mp4")}-${Date.now()}.mp4`,
  );
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.copyFileSync(output, archive, fs.constants.COPYFILE_EXCL);
  return {
    stage: "record",
    story: args[0],
    subtitle: params.subtitle || "cn",
    output: archive,
    sourceOutput: output,
    size: fs.statSync(archive).size,
  };
}

export function recordingModeArguments(params = {}) {
  const mode = params.recordingMode ?? 'canvas';
  if (mode !== 'canvas') throw new Error(`Unsupported recording mode: ${mode}`);
  if (params.adaptiveFrames !== undefined && typeof params.adaptiveFrames !== 'boolean') throw new Error('adaptiveFrames must be boolean');
  const encoderBackend = params.encoderBackend ?? 'webcodecs';
  const encoderQueue = params.encoderQueue ?? 12;
  if (!['webcodecs', 'svt-av1'].includes(encoderBackend)) throw new Error(`Unsupported encoder backend: ${encoderBackend}`);
  if (!Number.isInteger(encoderQueue) || encoderQueue < 4 || encoderQueue > 32) throw new Error('encoderQueue must be an integer from 4 to 32');
  return ['--recording-mode=canvas', `--adaptive-frames=${params.adaptiveFrames !== false}`, `--encoder-backend=${encoderBackend}`, `--encoder-queue=${encoderQueue}`];
}

function productionBaseAssets(workspace, params = {}) {
  const paths = productionPaths(workspace.id);
  const storyPath = fs.existsSync(paths.assemblyStory)
    ? paths.assemblyStory
    : paths.baseStory;
  if (!fs.existsSync(storyPath)) {
    throw new Error("Prepare the production base story first");
  }
  const args = [cli("ensure-story-base-assets.mjs"), storyPath];
  if (params.checkOnly) args.push("--check-only");
  run(process.execPath, args);
  return {
    stage: "production-base-assets",
    storyPath,
    checkedAt: nowIso(),
  };
}

function productionRecordOne(workspace, params) {
  params = { ...params, recordingMode: params.recordingMode ?? "canvas" };
  const modeArguments = recordingModeArguments(params);
  const production = validateProductionPreviewBranches(workspace.id);
  const paths = productionPaths(workspace.id);
  run(process.execPath, [cli("ensure-story-base-assets.mjs"), paths.assemblyStory]);
  const typePrefix = {
    event: "eventStory", group: "groupStory", favor: "favorStory",
    main: "mainStory", mini: "miniStory", other: "otherStory",
  }[workspace.identity.type];
  const recordingStoryPath = `${typePrefix}/${workspace.identity.storyId}`;
  const preselectionArguments = [
    cli("preselect-options.mjs"), recordingStoryPath,
    `--story-file=${paths.assemblyStory}`,
  ];
  for (const [storyIndex, selectionGroup] of Object.entries(
    production.preview.branches.defaultSelectionGroups ?? {},
  )) {
    preselectionArguments.push(`--selection=${storyIndex}:${selectionGroup}`);
  }
  run(process.execPath, preselectionArguments);
  const customAssetsDirs = resolveCustomAssetsDirsForWorkspace(workspace.id);
  const args = [
    recordingStoryPath,
    `--subtitle=${params.subtitle || "cn"}`,
    `--story-file=${paths.assemblyStory}`,
    ...(customAssetsDirs.length ? [`--custom-assets-dir=${customAssetsDirs.join(",")}`] : []),
    ...modeArguments,
  ];
  if (params.headed) args.push("--no-headless");
  run(path.join(appRoot, "run-record.sh"), args, {
    env: { ...process.env, ...(params.skipPlayerBuild ? { BA_SKIP_PLAYER_BUILD: "1" } : {}) },
  });
  const resolved = resolveRecordOutputPath(args[0], {
    subtitleLanguage: params.subtitle || "cn",
    appRoot,
    storyFile: paths.assemblyStory,
  });
  const output = path.join(
    appRoot, "scripts", "record-story", "videos", `${resolved.relativeBasePath}.mp4`,
  );
  if (!fs.existsSync(output) || fs.statSync(output).size === 0) {
    throw new Error(`Recording output is missing: ${output}`);
  }
  run("ffprobe", [
    "-v", "error", "-show_entries", "format=duration,size",
    "-of", "json", output,
  ]);
  const previewOutput = path.join(paths.root, "preview-video.mp4");
  const temporaryPreviewOutput = `${previewOutput}.tmp-${process.pid}`;
  fs.rmSync(temporaryPreviewOutput, { force: true });
  try {
    fs.linkSync(output, temporaryPreviewOutput);
  } catch {
    fs.copyFileSync(output, temporaryPreviewOutput);
  }
  fs.renameSync(temporaryPreviewOutput, previewOutput);
  const nextEpisodeCover = paths.voiceProvider === paths.voiceSelection.providers[0] ? registerNextEpisodeCover(workspace.identity, output) : null;
  fs.rmSync(paths.preview, { force: true }); // A changed render requires a fresh visual approval.
  writeJsonAtomic(paths.recording, {
    schemaVersion: 1,
    recordingMode: "canvas",
    videoCodec: "av1",
    adaptiveFrames: params.adaptiveFrames !== false,
    encoderBackend: params.encoderBackend ?? "webcodecs", encoderQueue: params.encoderQueue ?? 12,
    nextEpisodeCover,
    completedAt: nowIso(),
    assemblyDigest: production.assembly.manifest.storyDigest,
    branchDigest: jsonDigest(production.preview.branches),
    output: previewOutput,
    sourceOutput: output,
    size: fs.statSync(previewOutput).size,
    validation: { ffprobe: true, fullDecode: false, metadataOnly: true },
  });
  return {
    stage: "production-record",
    recordingMode: "canvas",
    videoCodec: "av1",
    adaptiveFrames: params.adaptiveFrames !== false,
    encoderBackend: params.encoderBackend ?? "webcodecs", encoderQueue: params.encoderQueue ?? 12,
    nextEpisodeCover,
    output: previewOutput,
    sourceOutput: output,
    size: fs.statSync(previewOutput).size,
    validated: true,
  };
}

function productionCoverGenerate(workspace, params, jobDirectory) {
  const production = getProduction(workspace.id, { includeStory: false, includeHistory: false });
  const paths = productionPaths(workspace.id);
  if (!production.assembly.current || !fs.existsSync(paths.assemblyStory)) {
    throw new Error("The current subtitle and voice tracks must be assembled before cover generation");
  }
  const resultPath = path.join(jobDirectory, "cover-generation-result.json");
  const args = [
    cli("generate-story-cover.mjs"),
    paths.assemblyStory,
    "--story-id", workspace.identity.storyId,
    "--analysis-model", String(params.analysisModel || "gemini-3.7-flash"),
    "--image-model", String(params.imageModel || "gemini-3.1-flash-image"),
    "--qa-model", String(params.qaModel || "gemini-3.7-flash"),
    "--resolution", String(params.resolution || "2K"),
    "--result-json", resultPath,
  ];
  if (fs.existsSync(paths.speakers)) args.push("--speaker-config", paths.speakers);
  if (String(params.guidance || "").trim()) args.push("--guidance", String(params.guidance).trim());
  if (params.includeLobby) args.push("--include-lobby");
  run(process.execPath, args);
  const result = readJson(resultPath);
  return {
    stage: "production-cover-generate",
    ...result,
  };
}

function r2(workspace, params, jobDirectory) {
  const current = getRevision(workspace.id);
  const output = temporaryStoryPath(jobDirectory, "r2-story");
  const args = [
    cli("publish-voice-r2.mjs"), current.storyPath,
    "--type", workspace.identity.type,
    "--output", output,
    "--manifest", versionTtsManifestPath(workspace.id, { migrateLegacy: true }),
  ];
  const skippedIndices = reviewedTtsSkippedIndices(workspace, current.story);
  if (skippedIndices.length) args.push("--skip-indices", skippedIndices.join(","));
  if (workspace.identity.directoryId) args.push("--directory-id", workspace.identity.directoryId);
  if (params.skipUpload) args.push("--skip-upload");
  if (params.missingOnly) args.push("--missing-only");
  if (params.proxy) args.push("--proxy", String(params.proxy));
  run(process.execPath, args);
  const story = readJson(output);
  return createRevision(workspace.id, {
    stage: "r2",
    story,
    result: { publishedVoiceRows: story.content.filter(unit => String(unit.VoiceJp ?? "").trim()).length },
    inputRevision: current.name,
  });
}

function releaseValidate(workspace) {
  const current = getRevision(workspace.id);
  if (current.stage !== "r2") {
    throw new Error("The current revision must be the R2-published revision");
  }
  const requiredStages = ["review-1", "review-2", "r2"];
  const absent = requiredStages.filter(stage => !getLatestRevisionForStage(workspace.id, stage));
  if (absent.length) throw new Error(`Missing required reviewed revisions: ${absent.join(", ")}`);
  const review2 = getLatestRevisionForStage(workspace.id, "review-2");
  const review2Result = readJson(review2.resultPath, {});
  const skippedIndices = reviewedTtsSkippedIndices(workspace, current.story);
  const missing = missingPlannedVoiceIndices(
    current.story,
    review2Result.ttsPlan,
    skippedIndices,
  );
  if (missing.length) throw new Error(`VoiceJp is missing at rows: ${missing.slice(0, 30).join(", ")}`);
  return createRevision(workspace.id, {
    stage: "release-validate",
    story: current.story,
    result: {
      validatedAt: nowIso(),
      rows: current.story.content.length,
      plannedVoiceRows: review2Result.ttsPlan?.length ?? 0,
      skippedVoiceRows: skippedIndices.length,
      missingVoiceRows: [],
    },
    inputRevision: current.name,
  });
}

function publish(workspace) {
  const current = getRevision(workspace.id);
  if (current.stage !== "release-validate") {
    throw new Error("The current revision must pass release validation before publish");
  }
  const destination = publicStoryPath(workspace.identity);
  writeJsonAtomic(destination, current.story);
  return createRevision(workspace.id, {
    stage: "publish",
    story: current.story,
    result: { publishedAt: nowIso(), destination, digest: storyDigest(current.story) },
    inputRevision: current.name,
  });
}

async function main() {
  loadEnvFiles();
  const [workspaceId, action, paramsPath, jobDirectory] = process.argv.slice(2);
  if (!workspaceId || !action || !paramsPath || !jobDirectory) {
    throw new Error("Usage: stage-runner.mjs <workspace-id> <action> <params-json> <job-dir>");
  }
  const workspace = loadWorkspace(workspaceId);
  const params = readJson(paramsPath, {});
  if (params.voiceOutput) enterVoiceOutput(params.voiceOutput);
  let result;
  switch (action) {
    case "production-prepare": result = await productionPrepare(workspace, params, jobDirectory); break;
    case "production-cn-reimport": result = await productionCnReimport(workspace, params, jobDirectory); break;
    case "production-cn-generate": result = await productionCnGenerate(workspace, params); break;
    case "production-speaker-scan": result = await productionSpeakerScan(workspace); break;
    case "production-voice-script-generate":
      result = productionVoiceScriptGenerate(workspace, params, jobDirectory);
      break;
    case "production-reference-prepare": result = productionReferencePrepare(workspace, params); break;
    case "production-tts": result = await productionTts(workspace, params, jobDirectory); break;
    case "production-tts-provider": result = productionTtsOne(workspace, params); break;
    case "production-base-assets": result = productionBaseAssets(workspace, params); break;
    case "production-record": result = await productionRecord(workspace, params, jobDirectory); break;
    case "production-record-provider": result = productionRecordOne(workspace, params); break;
    case "production-cover-generate": result = productionCoverGenerate(workspace, params, jobDirectory); break;
    case "production-event-index": result = productionEventIndex(workspace, params); break;
    case "raw-import": result = await rawImport(workspace, params, jobDirectory); break;
    case "cn-normalize": result = await cnNormalize(workspace); break;
    case "cn-llm-1": result = await cnProofread(workspace, action, params); break;
    case "cn-llm-2": result = await cnProofread(workspace, action, params); break;
    case "voice-catalog": result = await voiceCatalog(workspace); break;
    case "voice-draft": result = await voiceDraft(workspace, params, jobDirectory); break;
    case "voice-regenerate": result = await voiceRegenerate(workspace, params, jobDirectory); break;
    case "tts": result = tts(workspace, params, jobDirectory); break;
    case "tts-line-revise": result = ttsLineRevise(workspace, params, jobDirectory); break;
    case "tts-line-skip": result = ttsLineSkip(workspace, params); break;
    case "download-character": result = downloadCharacter(params); break;
    case "download-missing-characters": result = downloadMissingCharacters(workspace); break;
    case "sync": result = syncTables(params); break;
    case "event-index": result = eventIndex(workspace, params); break;
    case "record": result = recordStory(workspace, params); break;
    case "r2": result = r2(workspace, params, jobDirectory); break;
    case "release-validate": result = releaseValidate(workspace); break;
    case "publish": result = publish(workspace); break;
    default: throw new Error(`Unsupported stage action: ${action}`);
  }
  writeJsonAtomic(path.join(jobDirectory, "stage-result.json"), {
    action,
    completedAt: nowIso(),
    revision: result?.name ?? result?.revision ?? null,
    stage: result?.stage ?? action,
    summary: result?.result ?? (result?.name ? {} : result),
  });
}

export async function importCustomStoryIntoWorkspace({
  storyId,
  directoryId = "",
  customStoryPath = "",
  story = null,
  customAssetsDir = "",
  title = "",
} = {}) {
  const loadWorkspaceIfExists = id => {
    try { return loadWorkspace(id); } catch { return null; }
  };
  const identity = validateStoryIdentity({ type: "other", storyId: String(storyId || "").trim(), directoryId: String(directoryId || "").trim() });
  const existingWs = loadWorkspaceIfExists(identity);
  let resolvedPath = "";
  let loadedStory = story;
  const requestedPath = String(customStoryPath || existingWs?.customStoryPath || "").trim();
  if (requestedPath && !story) {
    resolvedPath = path.resolve(requestedPath);
    if (!isInsideDirectory(appRoot, resolvedPath)) {
      throw new Error(`Custom story path must stay inside workspace: ${resolvedPath}`);
    }
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
      throw new Error(`Custom story file does not exist: ${resolvedPath}`);
    }
    loadedStory = readJson(resolvedPath);
  } else if (!loadedStory && existingWs) {
    const fallbackPath = path.join(existingWs.paths.root, "custom-base-story.json");
    if (fs.existsSync(fallbackPath)) loadedStory = readJson(fallbackPath);
  }
  if (!loadedStory || !Array.isArray(loadedStory.content) || loadedStory.content.length === 0) {
    throw new Error("Custom story JSON must contain a non-empty content[] array");
  }
  const resolvedAssets = String(customAssetsDir || "").trim()
    ? (path.isAbsolute(String(customAssetsDir).trim())
      ? path.resolve(String(customAssetsDir).trim())
      : resolvedPath
        ? path.resolve(path.dirname(resolvedPath), String(customAssetsDir).trim())
        : path.resolve(appRoot, String(customAssetsDir).trim()))
    : (loadedStory.customAssetsDir
      ? (path.isAbsolute(String(loadedStory.customAssetsDir))
        ? path.resolve(String(loadedStory.customAssetsDir))
        : resolvedPath
          ? path.resolve(path.dirname(resolvedPath), String(loadedStory.customAssetsDir))
          : path.resolve(appRoot, String(loadedStory.customAssetsDir)))
      : (resolvedPath && fs.existsSync(path.join(path.dirname(resolvedPath), "custom-assets"))
        ? path.join(path.dirname(resolvedPath), "custom-assets")
        : ""));
  if (resolvedAssets && !isInsideDirectory(appRoot, resolvedAssets)) {
    throw new Error(`Custom assets directory must stay inside workspace: ${resolvedAssets}`);
  }
  const titles = extractCustomStoryTitles(loadedStory, title || identity.storyId);
  const resolvedTitle = String(title || titles.titleCn || identity.storyId).trim();
  const projectSlug = resolvedPath && isInsideDirectory(path.join(localFilesRoot, "custom-stories"), resolvedPath)
    ? path.basename(path.dirname(resolvedPath))
    : "";

  const workspace = ensureWorkspace(identity, {
    title: resolvedTitle,
    ...(projectSlug ? { projectSlug } : {}),
    ...(resolvedPath ? { customStoryPath: resolvedPath } : {}),
    ...(resolvedAssets && fs.existsSync(resolvedAssets) ? { customAssetsDir: resolvedAssets } : {}),
  });
  if (!resolvedPath) {
    saveWorkspaceCustomBaseStory(workspace, loadedStory);
  }

  if (!hasProduction(workspace.id)) {
    await productionPrepare(workspace, {
      ...(resolvedPath ? { customStoryPath: resolvedPath } : { story: loadedStory }),
      ...(resolvedAssets && fs.existsSync(resolvedAssets) ? { customAssetsDir: resolvedAssets } : {}),
      title: resolvedTitle,
    }, path.join(workspace.paths.jobs, "custom-import"));

    await productionSpeakerScan(workspace);
    let prod = getProduction(workspace.id, { includeStory: false, includeHistory: false });
    const seedSource = resolvedPath
      ? resolveCustomTtsSeedSource({ storyId: identity.storyId, customStoryPath: resolvedPath })
      : null;
    const seedManifest = seedSource?.manifestPath ? readManifestLenient(seedSource.manifestPath) : null;
    const collectiveConfig = seedSource?.collectiveConfigPath ? readJson(seedSource.collectiveConfigPath, null) : null;

    for (const item of prod.voice.speakers.items) {
      if (item.resolution) continue;
      const npcProfile = getNpcVoice({ speaker: item.sourceSpeaker, storyId: identity.storyId });
      const inSeedAsNpc = Boolean(
        Object.values(seedManifest?.tasks || {}).some(t =>
          (t?.speaker === item.sourceSpeaker || t?.sourceSpeaker === item.sourceSpeaker) &&
          String(t?.referenceId || "").startsWith("__npc_designed__:"),
        ) ||
        Object.entries(collectiveConfig?.speakers || {}).some(([k, v]) =>
          k === item.sourceSpeaker && String(v?.characterName || v || "").startsWith("__npc_designed__:"),
        ),
      );
      if (npcProfile?.audioReady || inSeedAsNpc) {
        updateSpeakerResolution(
          workspace.id,
          item.stableKey,
          { type: "npc", preset: "anonymous-npc-v4" },
          "保留既有 NPC 设计音色",
        );
      }
    }

    prod = getProduction(workspace.id, { includeStory: false, includeHistory: false });
    if (prod.voice.speakers.ready) {
      if (seedManifest?.references) {
        const preservedSelections = {};
        for (const item of prod.voice.speakers.items) {
          if (item.resolution?.type !== "character") continue;
          const seedRef = seedManifest.references[item.resolution.stableKey];
          if (!seedRef || seedRef.presetReference || !Array.isArray(seedRef.clips) || !seedRef.clips.length) continue;
          const charName = item.resolution.characterName;
          const voiceDir = charName ? path.join(localFilesRoot, "ba-characters", charName, "语音") : "";
          const hasAllClips = voiceDir && fs.existsSync(voiceDir) && seedRef.clips.every(clip =>
            fs.readdirSync(voiceDir).some(file => path.basename(file, path.extname(file)) === String(clip.name)),
          );
          if (hasAllClips) {
            preservedSelections[item.resolution.stableKey] = seedRef.clips.map(clip => String(clip.name));
          }
        }
        if (Object.keys(preservedSelections).length) {
          shareReferenceSelections(workspace.id, preservedSelections, { defaultOnly: true });
        }
      }
      productionReferencePrepare(workspace);
      if (seedSource?.manifestPath) {
        const preparedPaths = productionPaths(workspace.id);
        seedCustomTtsManifestCache({
          productionPaths: preparedPaths,
          seedManifestPath: seedSource.manifestPath,
          story: loadedStory,
        });
      }
    }
  }

  invalidateStoryCatalogCache();
  return {
    workspace: loadWorkspace(workspace.id),
    status: reconcileWorkspace(workspace.id),
    production: getProduction(workspace.id),
  };
}

const isDirectRun = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  main().catch(error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}
