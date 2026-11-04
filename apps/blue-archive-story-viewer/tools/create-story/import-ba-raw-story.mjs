import { globalScenarioSchemaPath, scenarioSchemaPath } from "./local-paths.mjs";
import fs from "fs";
import path from "path";
import url from "url";

import { applyStoryTextJpVoiceOverrides } from "./shared-config.mjs";
import {
  loadBaL10nStory,
  isGlobalNonDialogueStory,
  supplementFromGlobalScenarioTable,
  supplementMissingTranslations,
} from "./ba-l10n-translations.mjs";
import {
  fillMissingTextCnFromTextTw,
  markOpenCcTranslationSource,
  normalizeExistingTextCnCharacterNames,
} from "./fill-text-cn-from-tw.mjs";
import { loadTraditionalToSimplifiedCharacterNameMap } from "./ba-character-catalog.mjs";
import { proofreadStoryTextCnWithLlm } from "./proofread-text-cn-with-llm.mjs";
import { findMainStoryEpisode, loadMainStoryEpisodes } from "./main-story-modes.mjs";
import { insertMainStoryBattleTransition } from "./main-story-battle-transition.mjs";
import { normalizeStorySubtitlePrefixes } from "./normalize-subtitle-prefixes.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, "..", "..");
const repoRoot = path.resolve(appRoot, "..", "..");
loadEnvFile(path.join(appRoot, ".env"));
loadEnvFile(path.join(repoRoot, ".env"));

const defaultSchemaPath =
  scenarioSchemaPath();
const defaultBaL10nBaseUrl =
  process.env.BA_L10N_BASE_URL || "https://ba-l10n.cnfast.top";
const defaultBaL10nSourceKind =
  process.env.BA_L10N_SOURCE_KIND || "normal";
const defaultCnProofreadModel =
  process.env.CN_PROOFREAD_MODEL || "gemini-3.7-flash";
const defaultCnProofreadThinkingLevel =
  process.env.CN_PROOFREAD_THINKING_LEVEL || "MEDIUM";
const defaultCnProofreadPasses = Number(
  process.env.CN_PROOFREAD_PASSES || "2",
);
const defaultBaL10nCacheRoot = path.join(
  appRoot,
  ".local-files",
  "ba-l10n",
  "story",
);
const supportedFlatStoryTypes = new Set(["main", "other"]);
const supportedNestedStoryTypes = new Set(["favor", "event", "group", "mini"]);
const standardRawFields = new Set([
  "GroupId",
  "SelectionGroup",
  "BGMId",
  "Sound",
  "Transition",
  "BGName",
  "BGEffect",
  "PopupFileName",
  "ScriptKr",
  "TextJp",
  "TextCn",
  "TextTh",
  "TextTw",
  "TextEn",
  "VoiceJp",
  "TextJpVoice",
]);
const extractionOnlyFields = new Set([
  "rowid",
  "payload_size",
  "payload_sha256",
]);
function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) {
    return;
  }

  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u.exec(trimmed);
    if (!match) {
      continue;
    }

    const key = match[1];
    let value = match[2].trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function printUsage() {
  console.log(`Usage:
  node ./tools/create-story/import-ba-raw-story.mjs <story-id> [options]

Options:
  --schema <file>        ScenarioScriptDBSchema.json or a group extraction
                         default: BA_SCENARIO_SCHEMA_PATH or ${defaultSchemaPath}
  --scenario-mode-schema <file>
                         ScenarioModeDBSchema.json used to merge all scenario
                         groups that belong to one main-story episode
  --no-main-episode-merge
                         import only the requested GroupId (legacy behavior)
  --type <type>          output story type, default: main
  --out-id <id>          output story id, default: source story id
  --directory-id <id>    required for nested output types: favor/event/group/mini
  --output <file>        write to an explicit output json path
  --ba-l10n-input <file> use a local ba-l10n story JSON instead of fetching
  --ba-l10n-base-url <url>
                         default: BA_L10N_BASE_URL or ${defaultBaL10nBaseUrl}
  --ba-l10n-source-kind <kind>
                         default: BA_L10N_SOURCE_KIND or ${defaultBaL10nSourceKind}
  --source-mode <mode>   auto | global | jp (default: auto)
  --refresh-ba-l10n      refresh the local ba-l10n translation cache
  --no-ba-l10n           do not supplement missing translation fields
  --require-ba-l10n      compatibility flag; ba-l10n is required by default
  --no-cn-llm-proofread  skip the final Simplified Chinese LLM review
  --workbench-raw-import supplement source languages, but defer Simplified
                         Chinese normalization, TextJpVoice overrides and LLM
                         review to later versioned workbench stages
  --cn-proofread-model <model>
                         default: CN_PROOFREAD_MODEL or ${defaultCnProofreadModel}
  --cn-proofread-thinking-level <level>
                         default: CN_PROOFREAD_THINKING_LEVEL or ${defaultCnProofreadThinkingLevel.toLowerCase()}
  --cn-proofread-passes <n>
                         independent review passes, default: ${defaultCnProofreadPasses}
  --cn-proofread-project <project>
                         Vertex project id, defaults to environment
  --cn-proofread-location <location>
                         Vertex location, defaults to environment or us-central1
  --refresh-cn-proofread ignore cached Simplified Chinese review responses
  --force, -f            overwrite an existing output
  --dry-run              validate and print summary without writing
  --help, -h             show this help

Examples:
  node ./tools/create-story/import-ba-raw-story.mjs 1103 --type group --dry-run
  node ./tools/create-story/import-ba-raw-story.mjs 1103 --type group --force
  node ./tools/create-story/import-ba-raw-story.mjs 1103 \\
    --schema /tmp/scenario-1103-db.json --type group --dry-run

The raw database export is the sole source of story rows and stage directions.
Missing language fields are supplemented from ba-l10n without overwriting
official non-empty text. Existing viewer JSON is never read or merged.
`);
}

function readOptionValue(argv, index, optionName) {
  const value = argv[index];
  if (!value || value.startsWith("-")) {
    throw new Error(`${optionName} requires a value`);
  }
  return value;
}

function positiveInteger(value, optionName) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${optionName} must be a positive integer`);
  }
  return parsed;
}

function parseArgs(argv) {
  const args = {
    storyId: "",
    schema: defaultSchemaPath,
    globalSchema: globalScenarioSchemaPath(),
    scenarioModeSchema: "",
    mergeMainEpisode: true,
    type: "main",
    outId: "",
    directoryId: "",
    output: "",
    baL10nInput: "",
    baL10nBaseUrl: defaultBaL10nBaseUrl,
    baL10nSourceKind: defaultBaL10nSourceKind,
    sourceMode: String(process.env.BA_STORY_SOURCE_MODE || "auto").toLowerCase(),
    refreshBaL10n: false,
    useBaL10n: process.env.BA_L10N_DISABLE !== "1",
    requireBaL10n: true,
    useCnLlmProofread: process.env.CN_PROOFREAD_DISABLE !== "1",
    cnProofreadModel: defaultCnProofreadModel,
    cnProofreadThinkingLevel: defaultCnProofreadThinkingLevel,
    cnProofreadPasses: defaultCnProofreadPasses,
    cnProofreadProject: "",
    cnProofreadLocation: "",
    refreshCnProofread: false,
    workbenchRawImport: false,
    force: false,
    dryRun: false,
    help: false,
  };
  const positional = [];

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    switch (arg) {
      case "--schema":
      case "--input":
        args.schema = readOptionValue(argv, ++index, arg);
        break;
      case "--global-schema":
        args.globalSchema = readOptionValue(argv, ++index, arg);
        break;
      case "--scenario-mode-schema":
        args.scenarioModeSchema = readOptionValue(argv, ++index, arg);
        break;
      case "--no-main-episode-merge":
        args.mergeMainEpisode = false;
        break;
      case "--type":
        args.type = readOptionValue(argv, ++index, arg);
        break;
      case "--out-id":
        args.outId = readOptionValue(argv, ++index, arg);
        break;
      case "--directory-id":
        args.directoryId = readOptionValue(argv, ++index, arg);
        break;
      case "--output":
        args.output = readOptionValue(argv, ++index, arg);
        break;
      case "--ba-l10n-input":
        args.baL10nInput = readOptionValue(argv, ++index, arg);
        break;
      case "--ba-l10n-base-url":
        args.baL10nBaseUrl = readOptionValue(argv, ++index, arg);
        break;
      case "--ba-l10n-source-kind":
        args.baL10nSourceKind = readOptionValue(argv, ++index, arg);
        break;
      case "--source-mode": {
        const mode = readOptionValue(argv, ++index, arg).toLowerCase();
        if (!["auto", "global", "jp"].includes(mode)) {
          throw new Error(`--source-mode must be auto, global, or jp (received: ${mode})`);
        }
        args.sourceMode = mode;
        break;
      }
      case "--refresh-ba-l10n":
        args.refreshBaL10n = true;
        break;
      case "--no-ba-l10n":
        args.useBaL10n = false;
        break;
      case "--require-ba-l10n":
        args.requireBaL10n = true;
        break;
      case "--no-cn-llm-proofread":
        args.useCnLlmProofread = false;
        break;
      case "--workbench-raw-import":
        args.workbenchRawImport = true;
        args.useCnLlmProofread = false;
        break;
      case "--cn-proofread-model":
        args.cnProofreadModel = readOptionValue(argv, ++index, arg);
        break;
      case "--cn-proofread-thinking-level":
        args.cnProofreadThinkingLevel = readOptionValue(argv, ++index, arg);
        break;
      case "--cn-proofread-passes":
        args.cnProofreadPasses = positiveInteger(
          readOptionValue(argv, ++index, arg),
          arg,
        );
        break;
      case "--cn-proofread-project":
        args.cnProofreadProject = readOptionValue(argv, ++index, arg);
        break;
      case "--cn-proofread-location":
        args.cnProofreadLocation = readOptionValue(argv, ++index, arg);
        break;
      case "--refresh-cn-proofread":
        args.refreshCnProofread = true;
        break;
      case "--force":
      case "-f":
        args.force = true;
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        if (arg.startsWith("-")) {
          throw new Error(`Unknown option: ${arg}`);
        }
        positional.push(arg);
    }
  }

  args.storyId = positional[0] ?? "";
  if (positional.length > 1) {
    throw new Error(
      `Unexpected positional arguments: ${positional.slice(1).join(" ")}`,
    );
  }
  return args;
}

function buildDefaultOutputPath(args, outId) {
  if (supportedFlatStoryTypes.has(args.type)) {
    return path.join(appRoot, "public", "story", args.type, `${outId}.json`);
  }

  if (supportedNestedStoryTypes.has(args.type)) {
    const directoryId = args.directoryId || String(outId).slice(0, 5);
    return path.join(
      appRoot,
      "public",
      "story",
      args.type,
      directoryId,
      `${outId}.json`,
    );
  }

  throw new Error(
    `Unsupported output type: ${args.type}. Expected one of: ${[
      ...supportedFlatStoryTypes,
      ...supportedNestedStoryTypes,
    ].join(", ")}`,
  );
}

function resolveInputPath(inputPath) {
  return path.resolve(process.cwd(), inputPath);
}

function readJson(filePath, label) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read ${label} ${filePath}: ${error.message}`);
  }
}

function decodeRawRows(source, storyIds) {
  const normalizedStoryIds = [...new Set(storyIds.map(String))];
  const numericStoryIds = new Set(normalizedStoryIds.map(Number));
  const matchesStoryId = value =>
    normalizedStoryIds.includes(String(value)) || numericStoryIds.has(Number(value));
  let candidates;

  if (Array.isArray(source)) {
    const wrapperRows = source.filter(
      row =>
        row &&
        typeof row === "object" &&
        Object.hasOwn(row, "Bytes") &&
        matchesStoryId(row.GroupId),
    );
    candidates =
      wrapperRows.length > 0
        ? wrapperRows.map(row => row.Bytes)
        : source.filter(
          row =>
            row &&
              typeof row === "object" &&
              matchesStoryId(row.GroupId),
        );
  } else if (source && Array.isArray(source.content)) {
    if (
      source.GroupId !== undefined &&
      !matchesStoryId(source.GroupId)
    ) {
      throw new Error(
        `Group extraction contains GroupId ${source.GroupId}, expected one of ${normalizedStoryIds.join(", ")}`,
      );
    }
    candidates = source.content.filter(
      row =>
        row &&
        typeof row === "object" &&
        (row.GroupId === undefined || matchesStoryId(row.GroupId)),
    );
  } else {
    throw new Error(
      "Raw source must be ScenarioScriptDBSchema.json or an object with content[]",
    );
  }

  if (candidates.length === 0) {
    throw new Error(`No raw rows found for GroupId(s) ${normalizedStoryIds.join(", ")}`);
  }

  const validated = candidates.map((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new Error(`Raw row ${index} is not an object`);
    }
    if (
      row.GroupId !== undefined &&
      !matchesStoryId(row.GroupId)
    ) {
      throw new Error(
        `Raw row ${index} contains GroupId ${row.GroupId}, expected one of ${normalizedStoryIds.join(", ")}`,
      );
    }
    return row;
  });
  const rowsByGroupId = new Map(normalizedStoryIds.map(groupId => [groupId, []]));
  for (const row of validated) {
    const groupId = String(row.GroupId ?? normalizedStoryIds[0]);
    rowsByGroupId.get(groupId)?.push(row);
  }
  const missing = normalizedStoryIds.filter(groupId => !rowsByGroupId.get(groupId)?.length);
  if (missing.length) throw new Error(`No raw rows found for GroupId(s) ${missing.join(", ")}`);
  return normalizedStoryIds.flatMap(groupId => rowsByGroupId.get(groupId));
}

function asString(value) {
  return typeof value === "string" ? value : "";
}

function asNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function convertDisplayText(value) {
  return asString(value).replace(/#n/gu, "\n");
}

function convertRawRow(rawRow, storyId) {
  const extras = {};
  for (const [key, value] of Object.entries(rawRow)) {
    if (!standardRawFields.has(key) && !extractionOnlyFields.has(key)) {
      extras[key] = value;
    }
  }

  const textJpVoice = asString(rawRow.TextJpVoice);
  return {
    GroupId: asNumber(rawRow.GroupId ?? storyId),
    SelectionGroup: asNumber(rawRow.SelectionGroup),
    BGMId: asNumber(rawRow.BGMId),
    Sound: asString(rawRow.Sound),
    Transition: asNumber(rawRow.Transition),
    BGName: asNumber(rawRow.BGName),
    BGEffect: asNumber(rawRow.BGEffect),
    PopupFileName: asString(rawRow.PopupFileName),
    ScriptKr: asString(rawRow.ScriptKr),
    TextJp: convertDisplayText(rawRow.TextJp),
    TextCn: convertDisplayText(rawRow.TextCn),
    TextTh: convertDisplayText(rawRow.TextTh),
    TextTw: convertDisplayText(rawRow.TextTw),
    TextEn: convertDisplayText(rawRow.TextEn),
    VoiceJp: "",
    ...(textJpVoice.trim() ? { TextJpVoice: textJpVoice } : {}),
    ...extras,
  };
}

function printSummary(summary) {
  console.log(`Raw source: ${summary.schemaPath}`);
  console.log(`GroupId: ${summary.storyId}`);
  if (summary.sourceGroupIds.length > 1) {
    console.log(`Merged scenario GroupIds: ${summary.sourceGroupIds.join(", ")}`);
  }
  console.log(`Raw rows: ${summary.rawRows}`);
  if (summary.outputRows !== summary.rawRows) {
    console.log(`Assembled rows: ${summary.outputRows}`);
  }
  console.log(`Output: ${summary.outputPath}`);
  if (summary.baL10n) {
    console.log(`ba-l10n source: ${summary.baL10n.source}`);
    console.log(
      `ba-l10n matches: ${summary.baL10n.stats.matchedRows}/` +
      `${summary.baL10n.stats.textRows} text rows`,
    );
    console.log(
      `ba-l10n filled: ${Object.entries(summary.baL10n.stats.filled)
        .map(([field, count]) => `${field}=${count}`)
        .join(", ")}`,
    );
    if (summary.baL10n.stats.unmatchedRows.length > 0) {
      console.log(
        "ba-l10n unmatched viewer rows: " +
        summary.baL10n.stats.unmatchedRows
          .map(row => row.viewerIndex)
          .join(", "),
      );
    }
  } else {
    console.log("ba-l10n supplementation: disabled or unavailable");
  }
  console.log(
    `OpenCC tw2sp filled TextCn: ${summary.openCc.filled}; ` +
    `mapped character names: ${summary.openCc.mappedNameOccurrences} ` +
    `occurrences across ${summary.openCc.mappedNames} names; ` +
    "still missing on display-text rows without TextTw: " +
    `${summary.openCc.missingTextTwOnDisplayTextRows}`,
  );
  if (summary.cnProofread) {
    console.log(
      `Gemini TextCn review (${summary.cnProofread.model}, ` +
      `${summary.cnProofread.thinkingLevel.toLowerCase()} thinking): ` +
      `${summary.cnProofread.netChanges.length} net changes across ` +
      `${summary.cnProofread.textUnits} rows; ` +
      `${summary.cnProofread.passes} passes; ` +
      `${summary.cnProofread.cacheHits}/${summary.cnProofread.batches} cached batches`,
    );
  } else if (summary.cnProofreadSkipped) {
    console.log(`Gemini TextCn review: skipped (${summary.cnProofreadSkipped})`);
  }
}

function mergeSupplementStats(items, viewerRows) {
  return {
    sourceRows: items.reduce((sum, item) => sum + item.stats.sourceRows, 0),
    viewerRows,
    textRows: items.reduce((sum, item) => sum + item.stats.textRows, 0),
    matchedRows: items.reduce((sum, item) => sum + item.stats.matchedRows, 0),
    unmatchedRows: items.flatMap(item => item.stats.unmatchedRows),
    filled: Object.fromEntries(Object.keys(items[0]?.stats.filled ?? {}).map(field => [
      field,
      items.reduce((sum, item) => sum + item.stats.filled[field], 0),
    ])),
  };
}

async function supplementFromBaL10n(args, content, sourceGroupIds) {
  if (!args.useBaL10n) {
    return undefined;
  }
  const inputPath = args.baL10nInput
    ? resolveInputPath(args.baL10nInput)
    : "";
  try {
    if (inputPath) {
      const source = await loadBaL10nStory({
        storyId: args.storyId,
        sourceKind: args.baL10nSourceKind,
        baseUrl: args.baL10nBaseUrl,
        cachePath: "",
        inputPath,
        refresh: args.refreshBaL10n,
      });
      return { ...source, nonDialogueGlobal: isGlobalNonDialogueStory(source.rows), stats: supplementMissingTranslations(content, source.rows) };
    }
    const sources = [];
    for (const groupId of sourceGroupIds) {
      const cachePath = path.join(
        defaultBaL10nCacheRoot,
        args.baL10nSourceKind,
        `${groupId}.json`,
      );
      const source = await loadBaL10nStory({
        storyId: groupId,
        sourceKind: args.baL10nSourceKind,
        baseUrl: args.baL10nBaseUrl,
        cachePath,
        inputPath: "",
        refresh: args.refreshBaL10n,
      });
      const groupRows = content.filter(row => String(row.GroupId) === String(groupId));
      sources.push({ ...source, groupId, stats: supplementMissingTranslations(groupRows, source.rows) });
    }
    return {
      source: sources.map(item => item.source).join(", "),
      sources,
      nonDialogueGlobal: isGlobalNonDialogueStory(sources.flatMap(source => source.rows)),
      fromCache: sources.every(item => item.fromCache),
      stats: mergeSupplementStats(sources, content.length),
    };
  } catch (error) {
    if (args.requireBaL10n) {
      throw error;
    }
    console.warn(`Warning: ba-l10n supplementation failed: ${error.message}`);
    return undefined;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }
  if (!/^\d+$/u.test(args.storyId)) {
    throw new Error("story-id must be a numeric GroupId");
  }

  const outId = args.outId || args.storyId;
  const defaultOutputPath = buildDefaultOutputPath(args, outId);
  const outputPath = args.output
    ? resolveInputPath(args.output)
    : defaultOutputPath;
  if (fs.existsSync(outputPath) && !args.force && !args.dryRun) {
    throw new Error(
      `Output already exists: ${outputPath}. Pass --force to overwrite.`,
    );
  }
  const schemaPath = resolveInputPath(args.schema);
  const source = readJson(schemaPath, "raw scenario schema");
  let sourceGroupIds = [args.storyId];
  let mainEpisode = null;
  let scenarioModePath = "";
  if (args.type === "main" && args.mergeMainEpisode) {
    const catalog = loadMainStoryEpisodes(schemaPath, args.scenarioModeSchema);
    scenarioModePath = catalog.path;
    mainEpisode = findMainStoryEpisode(catalog.episodes, args.storyId);
    if (mainEpisode) sourceGroupIds = mainEpisode.groupIds;
  }
  const rawSourceRows = decodeRawRows(source, sourceGroupIds);
  let content = rawSourceRows.map(row =>
    convertRawRow(row, args.storyId),
  );
  if (args.sourceMode === "jp") {
    args.useBaL10n = false;
    for (const row of content) {
      row.TextTw = "";
      row.TextCn = "";
      row.TextEn = "";
      row.TextTh = "";
    }
  } else if (args.sourceMode === "auto") {
    args.requireBaL10n = false;
  }
  let globalTableSupplement;
  if (args.useBaL10n && !args.baL10nInput && args.globalSchema) {
    globalTableSupplement = supplementFromGlobalScenarioTable(content, sourceGroupIds, {
      glSchemaPath: resolveInputPath(args.globalSchema),
    });
    if (
      globalTableSupplement &&
      (globalTableSupplement.stats.filled.TextTw > 0 || globalTableSupplement.nonDialogueGlobal)
    ) {
      args.requireBaL10n = false;
    }
  }
  const baL10n = await supplementFromBaL10n(args, content, sourceGroupIds);
  const hasGlobalText = content.some(row => row.TextTw || row.TextCn);
  const hasGlobalSource =
    hasGlobalText ||
    Boolean(globalTableSupplement?.nonDialogueGlobal) ||
    Boolean(baL10n?.nonDialogueGlobal);
  if (args.sourceMode === "global" && !hasGlobalSource) {
    throw new Error(
      `Story ${args.storyId} has no Traditional/Simplified Chinese text in Global data source (GL table or ba-l10n). Use --source-mode jp instead.`,
    );
  }
  const resolvedSourceMode = args.sourceMode === "jp"
    ? "jp"
    : hasGlobalSource
      ? "global"
      : "jp";
  const subtitlePrefixes = normalizeStorySubtitlePrefixes(content, {
    fields: ["TextJp", "TextCn", "TextTw", "TextEn", "TextTh"],
  });
  if (subtitlePrefixes.changedRows) {
    console.log(`Removed scene headers from display text: ${subtitlePrefixes.changedRows} rows`);
  }
  const characterNameMappings = args.workbenchRawImport || resolvedSourceMode === "jp"
    ? new Map()
    : await loadTraditionalToSimplifiedCharacterNameMap();
  const openCc = args.workbenchRawImport || resolvedSourceMode === "jp"
    ? {
      filled: 0,
      mappedNameOccurrences: 0,
      mappedNames: 0,
      missingTextTwOnDisplayTextRows: content.filter(
        row => row.TextJp && !row.TextCn && !row.TextTw,
      ).length,
    }
    : fillMissingTextCnFromTextTw(content, characterNameMappings);
  const normalizedCharacterNames = args.workbenchRawImport || resolvedSourceMode === "jp"
    ? { changedRows: 0, mappedNameOccurrences: 0, mappedNames: 0 }
    : normalizeExistingTextCnCharacterNames(content, characterNameMappings);

  if (!args.workbenchRawImport) {
    applyStoryTextJpVoiceOverrides(args.storyId, content);
  }
  if (mainEpisode) {
    content = insertMainStoryBattleTransition(content, mainEpisode);
  }
  const rawSourceName = resolvedSourceMode === "global"
    ? "Blue Archive Global"
    : "Blue Archive JP";
  const supplementedFieldCount = baL10n
    ? Object.values(baL10n.stats.filled)
      .reduce((total, count) => total + count, 0)
    : 0;
  const sourceName = supplementedFieldCount > 0 && resolvedSourceMode === "global"
    ? `${rawSourceName} + ba-l10n.cnfast.top`
    : rawSourceName;
  const story = {
    proofreader: "",
    GroupId: Number(args.storyId),
    translator: sourceName,
    sourceMode: resolvedSourceMode,
    content,
  };
  if (!args.workbenchRawImport) {
    markOpenCcTranslationSource(story, openCc);
  }
  let cnProofread;
  let cnProofreadSkipped = "";
  if (args.dryRun) {
    cnProofreadSkipped = "dry run";
  } else if (!args.useCnLlmProofread) {
    cnProofreadSkipped = "disabled by --no-cn-llm-proofread";
  } else {
    cnProofread = await proofreadStoryTextCnWithLlm(story, {
      model: args.cnProofreadModel,
      thinkingLevel: args.cnProofreadThinkingLevel,
      passes: args.cnProofreadPasses,
      project: args.cnProofreadProject,
      location: args.cnProofreadLocation,
      refreshCache: args.refreshCnProofread,
      characterNameMappings,
    });
  }
  const summary = {
    storyId: args.storyId,
    sourceGroupIds,
    mainEpisode,
    scenarioModePath,
    schemaPath,
    rawRows: rawSourceRows.length,
    outputRows: content.length,
    outputPath,
    baL10n,
    openCc,
    normalizedCharacterNames,
    workbenchRawImport: args.workbenchRawImport,
    cnProofread,
    cnProofreadSkipped,
  };
  printSummary(summary);

  if (args.dryRun) {
    console.log("Dry run complete; no file written.");
    return;
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(story, null, 2)}\n`);
  console.log(`Wrote ${content.length} rows.`);
}

try {
  await main();
} catch (error) {
  console.error(error.stack || error.message);
  process.exitCode = 1;
}
