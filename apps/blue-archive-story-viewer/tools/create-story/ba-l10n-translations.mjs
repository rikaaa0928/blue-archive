import fs from "fs";
import os from "os";
import path from "path";
import xxhash from "xxhashjs";
import { globalScenarioSchemaPath, globalTableDirectory } from "./local-paths.mjs";

const defaultSourceKind = "normal";
const defaultBaseUrl = "https://ba-l10n.cnfast.top";
const missingTranslationPattern = /^\[[a-z0-9_ -]+not found\]$/iu;
const selectionLinePattern = /^\s*(\[(?:n?s\d{0,2})\])\s*(.*)$/iu;
// Keeping this as one expression makes the supported ba-l10n ruby shape clear.
const htmlRubyPattern =
  // eslint-disable-next-line max-len
  /<ruby\b[^>]*>([\s\S]*?)<rp\b[^>]*>[\s\S]*?<\/rp>\s*<rt\b[^>]*>([\s\S]*?)<\/rt>\s*<rp\b[^>]*>[\s\S]*?<\/rp>\s*<\/ruby>/giu;

const targetMessageFields = {
  TextJp: ["g_ja", "j_ja"],
  TextCn: ["g_tw_cn", "c_cn"],
  TextTw: ["g_tw", "c_cn_tw"],
  TextEn: ["g_en"],
  TextTh: ["g_th"],
};

function decodeHtmlEntities(value) {
  return String(value ?? "")
    .replace(/&nbsp;/giu, " ")
    .replace(/&amp;/giu, "&")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&quot;/giu, "\"")
    .replace(/&#(?:39|x27);|&apos;/giu, "'");
}

function stripTags(value) {
  return value
    .replace(/<rt\b[^>]*>[\s\S]*?<\/rt>/giu, "")
    .replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/giu, "")
    .replace(/<[^>]+>/gu, "");
}

function convertRubyTags(value) {
  return value.replace(
    htmlRubyPattern,
    (_match, base, reading) =>
      `[ruby=${stripTags(reading).trim()}]${stripTags(base)}[/ruby]`,
  );
}

export function convertBaL10nText(value) {
  const decoded = decodeHtmlEntities(value).trim();
  if (!decoded || missingTranslationPattern.test(decoded)) {
    return "";
  }

  return convertRubyTags(decoded)
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<\/?span\b[^>]*>/giu, "")
    .replace(/<\/?p\b[^>]*>/giu, "\n")
    .replace(/<[^>]+>/gu, "")
    .replace(/#n/gu, "\n")
    .replace(/\r\n?/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function normalizeAlignmentText(value) {
  return stripTags(
    decodeHtmlEntities(value)
      .replace(
        /\[ruby=[^\n]*?\]([\s\S]*?)\[\/ruby\]/giu,
        "$1",
      )
      .replace(/<br\s*\/?>/giu, "\n")
      .replace(/#n/gu, "\n"),
  )
    .replace(selectionLinePattern, "$2")
    .replace(/\s+/gu, "")
    .trim();
}

function getMessageText(message, fieldNames) {
  for (const fieldName of fieldNames) {
    const value = convertBaL10nText(message?.[fieldName]);
    if (value) {
      return value;
    }
  }
  return "";
}

function buildSourceIndex(sourceRows) {
  if (!Array.isArray(sourceRows)) {
    throw new Error("ba-l10n story JSON must be an array");
  }

  const index = new Map();
  sourceRows.forEach((row, sourceIndex) => {
    if (!row || typeof row !== "object" || !row.Message) {
      return;
    }
    const keys = new Set(
      targetMessageFields.TextJp
        .map(field => normalizeAlignmentText(row.Message[field]))
        .filter(Boolean),
    );
    for (const key of keys) {
      const candidates = index.get(key) ?? [];
      candidates.push({
        row,
        sourceIndex,
        actualPos: Number(row.ActualPos ?? sourceIndex),
      });
      index.set(key, candidates);
    }
  });
  return index;
}

function createSourceMatcher(sourceRows) {
  const sourceIndex = buildSourceIndex(sourceRows);
  const usedSourceIndexes = new Set();
  let lastActualPos = -1;

  const match = text => {
    const key = normalizeAlignmentText(text);
    if (!key) {
      return undefined;
    }
    const candidates = sourceIndex.get(key) ?? [];
    const unused = candidates.filter(
      candidate => !usedSourceIndexes.has(candidate.sourceIndex),
    );
    const candidate =
      unused.find(item => item.actualPos >= lastActualPos) ??
      unused[0];
    if (!candidate) {
      return undefined;
    }
    usedSourceIndexes.add(candidate.sourceIndex);
    lastActualPos = Math.max(lastActualPos, candidate.actualPos);
    return candidate.row;
  };
  match.checkpoint = () => ({
    usedSourceIndexes: new Set(usedSourceIndexes),
    lastActualPos,
  });
  match.restore = checkpoint => {
    usedSourceIndexes.clear();
    for (const sourceIndex of checkpoint.usedSourceIndexes) {
      usedSourceIndexes.add(sourceIndex);
    }
    lastActualPos = checkpoint.lastActualPos;
  };
  return match;
}

function parseSelectionLines(text) {
  const lines = String(text ?? "").split("\n");
  if (lines.length === 0) {
    return [];
  }
  const parsed = lines.map(line => selectionLinePattern.exec(line));
  if (parsed.some(match => !match)) {
    return [];
  }
  return parsed.map(match => ({
    marker: match[1],
    text: match[2],
  }));
}

function buildTranslation(row, targetField) {
  return getMessageText(row?.Message, targetMessageFields[targetField]);
}

function fillNormalRow(viewerRow, sourceRow, stats) {
  for (const targetField of Object.keys(targetMessageFields)) {
    if (viewerRow[targetField]) {
      continue;
    }
    const translation = buildTranslation(sourceRow, targetField);
    if (!translation) {
      continue;
    }
    viewerRow[targetField] = translation;
    stats.filled[targetField]++;
  }
}

function fillSelectionRow(viewerRow, selections, matchedRows, stats) {
  for (const targetField of Object.keys(targetMessageFields)) {
    if (viewerRow[targetField]) {
      continue;
    }
    const translations = matchedRows.map((sourceRow, index) => {
      const translation = buildTranslation(sourceRow, targetField);
      return translation
        ? `${selections[index].marker}${translation}`
        : "";
    });
    if (translations.some(value => !value)) {
      continue;
    }
    viewerRow[targetField] = translations.join("\n");
    stats.filled[targetField]++;
  }
}

export function supplementMissingTranslations(content, sourceRows) {
  const matchSourceRow = createSourceMatcher(sourceRows);
  const stats = {
    sourceRows: sourceRows.length,
    viewerRows: content.length,
    textRows: 0,
    matchedRows: 0,
    unmatchedRows: [],
    filled: Object.fromEntries(
      Object.keys(targetMessageFields).map(field => [field, 0]),
    ),
  };

  content.forEach((viewerRow, viewerIndex) => {
    if (!viewerRow?.TextJp) {
      return;
    }
    stats.textRows++;

    const selections = parseSelectionLines(viewerRow.TextJp);
    if (selections.length > 0) {
      const checkpoint = matchSourceRow.checkpoint();
      const matchedRows = selections.map(selection =>
        matchSourceRow(selection.text),
      );
      if (matchedRows.every(Boolean)) {
        stats.matchedRows++;
        fillSelectionRow(viewerRow, selections, matchedRows, stats);
        return;
      }
      matchSourceRow.restore(checkpoint);
    }

    const sourceRow = matchSourceRow(viewerRow.TextJp);
    if (sourceRow) {
      stats.matchedRows++;
      fillNormalRow(viewerRow, sourceRow, stats);
      return;
    }

    stats.unmatchedRows.push({
      viewerIndex,
      TextJp: viewerRow.TextJp,
    });
  });

  return stats;
}

export async function loadBaL10nStory({
  storyId,
  sourceKind,
  baseUrl,
  cachePath,
  inputPath,
  refresh,
}) {
  if (inputPath) {
    return {
      rows: JSON.parse(fs.readFileSync(inputPath, "utf8")),
      source: inputPath,
      fromCache: false,
    };
  }

  if (!refresh && fs.existsSync(cachePath)) {
    return {
      rows: JSON.parse(fs.readFileSync(cachePath, "utf8")),
      source: cachePath,
      fromCache: true,
    };
  }

  const sourceUrl =
    `${baseUrl.replace(/\/+$/u, "")}/data/story/` +
    `${encodeURIComponent(sourceKind)}/${encodeURIComponent(storyId)}.json`;
  const response = await fetch(sourceUrl, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(
      `GET ${sourceUrl} failed: ${response.status} ${response.statusText}`,
    );
  }
  const text = await response.text();
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) {
    throw new Error(`ba-l10n response from ${sourceUrl} is not an array`);
  }

  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  const temporaryPath = `${cachePath}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(rows, null, 2)}\n`);
    fs.renameSync(temporaryPath, cachePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
  return {
    rows,
    source: sourceUrl,
    fromCache: false,
  };
}

export function isGlobalNonDialogueStory(rows) {
  // A global video marker proves presence even when there are no translated lines.
  const messages = rows.filter(row => row?.Message);
  return messages.length > 0 && messages.every(row =>
    row.DataType === "video" && /^#video;/u.test(convertBaL10nText(row.Message.g_ja)),
  );
}

const GLOBAL_SUMMARY_SCHEMA_VERSION = 1;
let cachedGlobalSummary = null;
let cachedGlobalSummaryKey = "";
let cachedGlobalRowsByGroup = null;
let cachedGlobalRowsKey = "";

function cleanGlobalTableText(value) {
  const text = String(value ?? "").replace(/#n/gu, "\n").replace(/\r\n?/gu, "\n").trim();
  if (!text || text.toLowerCase() === "null" || text.toLowerCase() === "undefined") {
    return "";
  }
  return missingTranslationPattern.test(text) ? "" : text;
}

function fileMtimeMs(filePath) {
  try {
    return fs.existsSync(filePath) ? Math.floor(fs.statSync(filePath).mtimeMs) : 0;
  } catch {
    return 0;
  }
}

export function buildOrLoadGlobalStorySummary(glTableDir = globalTableDirectory()) {
  const resolvedDir = path.resolve(glTableDir);
  const scriptPath = path.join(resolvedDir, "ScenarioScriptDBSchema.json");
  if (!fs.existsSync(scriptPath)) {
    return null;
  }
  const seasonPath = path.join(resolvedDir, "EventContentSeasonDBSchema.json");
  const eventScenarioPath = path.join(resolvedDir, "EventContentScenarioDBSchema.json");
  const localizePath = path.join(resolvedDir, "LocalizeDBSchema.json");
  const summaryPath = path.join(resolvedDir, "gl-story-summary.json");

  const sourceFingerprint = [
    scriptPath,
    fileMtimeMs(scriptPath),
    fileMtimeMs(seasonPath),
    fileMtimeMs(eventScenarioPath),
    fileMtimeMs(localizePath),
  ].join(":");

  if (cachedGlobalSummary && cachedGlobalSummaryKey === sourceFingerprint) {
    return cachedGlobalSummary;
  }

  if (fs.existsSync(summaryPath)) {
    try {
      const diskSummary = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
      if (
        diskSummary?.schemaVersion === GLOBAL_SUMMARY_SCHEMA_VERSION &&
        diskSummary?.sourceFingerprint === sourceFingerprint &&
        diskSummary?.groups
      ) {
        cachedGlobalSummary = diskSummary;
        cachedGlobalSummaryKey = sourceFingerprint;
        return diskSummary;
      }
    } catch {
      // Rebuild summary if corrupt or outdated.
    }
  }

  const localizeByKey = new Map();
  if (fs.existsSync(localizePath)) {
    try {
      const locRows = JSON.parse(fs.readFileSync(localizePath, "utf8"));
      for (const rawRow of locRows) {
        const b = rawRow?.Bytes ?? rawRow;
        const key = Number(rawRow?.Key ?? b?.Key);
        if (Number.isFinite(key)) localizeByKey.set(key, b);
      }
    } catch {}
  }

  const eventIdsSet = new Set();
  const originalEventIdsSet = new Set();
  const eventOpenTimes = {};
  const eventNames = {};
  if (fs.existsSync(seasonPath)) {
    try {
      const seasonRows = JSON.parse(fs.readFileSync(seasonPath, "utf8"));
      for (const rawRow of seasonRows) {
        const b = rawRow?.Bytes ?? rawRow;
        const evId = Number(b?.EventContentId);
        if (!Number.isFinite(evId) || evId <= 0) continue;
        const origId = Number(b?.OriginalEventContentId || evId);
        eventIdsSet.add(evId);
        if (Number.isFinite(origId) && origId > 0) originalEventIdsSet.add(origId);
        const openTime = String(b?.EventContentOpenTime ?? "").trim();
        if (openTime && (!eventOpenTimes[evId] || b?.EventContentType === "Stage")) {
          eventOpenTimes[evId] = openTime;
        }
        if (b?.Name) {
          const hash = xxhash.h32(String(b.Name), 0).toNumber();
          const loc = localizeByKey.get(hash);
          if (loc) {
            const nameEntry = {
              Jp: cleanGlobalTableText(loc.Jp),
              Tw: cleanGlobalTableText(loc.Tw),
              En: cleanGlobalTableText(loc.En),
              Th: cleanGlobalTableText(loc.Th),
              Kr: cleanGlobalTableText(loc.Kr),
            };
            eventNames[evId] = nameEntry;
            if (origId && !eventNames[origId]) eventNames[origId] = nameEntry;
          }
        }
      }
    } catch {}
  }

  const eventScenarioGroups = {};
  if (fs.existsSync(eventScenarioPath)) {
    try {
      const scenarioRows = JSON.parse(fs.readFileSync(eventScenarioPath, "utf8"));
      const rawByEvent = new Map();
      for (const rawRow of scenarioRows) {
        const b = rawRow?.Bytes ?? rawRow;
        const evId = Number(rawRow?.EventContentId ?? b?.EventContentId);
        if (!Number.isFinite(evId) || evId <= 0) continue;
        const list = rawByEvent.get(evId) ?? [];
        list.push(b);
        rawByEvent.set(evId, list);
      }
      for (const [evId, list] of rawByEvent) {
        eventScenarioGroups[evId] = [
          ...new Set(
            list
              .sort((a, b) => Number(a?.Order ?? 0) - Number(b?.Order ?? 0))
              .flatMap(r => r?.ScenarioGroupId ?? [])
              .map(Number)
              .filter(gid => gid > 0),
          ),
        ];
      }
    } catch {}
  }

  const scriptRows = JSON.parse(fs.readFileSync(scriptPath, "utf8"));
  const groups = {};
  const dialogueByGroup = new Set();
  for (const rawRow of scriptRows) {
    const row = rawRow?.Bytes ?? rawRow;
    const gid = Number(row?.GroupId);
    if (!Number.isFinite(gid) || gid <= 0) continue;
    let entry = groups[gid];
    if (!entry) {
      entry = {
        rows: 0,
        twRows: 0,
        enRows: 0,
        thRows: 0,
        jpRows: 0,
        nonDialogue: false,
        titleJp: "",
        titleTw: "",
        titleEn: "",
      };
      groups[gid] = entry;
    }
    entry.rows += 1;
    const textJp = cleanGlobalTableText(row?.TextJp);
    const textTw = cleanGlobalTableText(row?.TextTw);
    const textEn = cleanGlobalTableText(row?.TextEn);
    const textTh = cleanGlobalTableText(row?.TextTh);
    if (textJp) {
      entry.jpRows += 1;
      if (!/^#video/iu.test(textJp)) dialogueByGroup.add(gid);
    }
    if (textTw) entry.twRows += 1;
    if (textEn) entry.enRows += 1;
    if (textTh) entry.thRows += 1;

    const scriptKr = String(row?.ScriptKr ?? "");
    const isTitleRow =
      scriptKr.startsWith("#title;") ||
      scriptKr.includes(";title;") ||
      textJp.includes("\n");
    if (isTitleRow) {
      if (!entry.titleJp && textJp) entry.titleJp = textJp.replace(/\s+/gu, " ").trim();
      if (!entry.titleTw && textTw) entry.titleTw = textTw.replace(/\s+/gu, " ").trim();
      if (!entry.titleEn && textEn) entry.titleEn = textEn.replace(/\s+/gu, " ").trim();
    }
  }

  for (const [gidStr, entry] of Object.entries(groups)) {
    const gid = Number(gidStr);
    entry.nonDialogue = entry.rows > 0 && entry.twRows === 0 && !dialogueByGroup.has(gid);
  }

  const summary = {
    schemaVersion: GLOBAL_SUMMARY_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    sourceFingerprint,
    eventIds: [...eventIdsSet].sort((a, b) => a - b),
    originalEventIds: [...originalEventIdsSet].sort((a, b) => a - b),
    eventOpenTimes,
    eventNames,
    eventScenarioGroups,
    groups,
  };

  try {
    const tempPath = `${summaryPath}.tmp-${process.pid}`;
    fs.writeFileSync(tempPath, `${JSON.stringify(summary, null, 2)}\n`);
    fs.renameSync(tempPath, summaryPath);
  } catch {}

  cachedGlobalSummary = summary;
  cachedGlobalSummaryKey = sourceFingerprint;
  return summary;
}

function loadGlobalScenarioRowsByGroup(glSchemaPath = globalScenarioSchemaPath()) {
  const resolvedPath = path.resolve(glSchemaPath);
  if (!fs.existsSync(resolvedPath)) return null;
  const key = `${resolvedPath}:${fileMtimeMs(resolvedPath)}`;
  if (cachedGlobalRowsByGroup && cachedGlobalRowsKey === key) {
    return cachedGlobalRowsByGroup;
  }
  const rawRows = JSON.parse(fs.readFileSync(resolvedPath, "utf8"));
  const byGroup = new Map();
  for (const rawRow of rawRows) {
    const row = rawRow?.Bytes ?? rawRow;
    const gid = Number(row?.GroupId);
    if (!Number.isFinite(gid) || gid <= 0) continue;
    const list = byGroup.get(gid) ?? [];
    list.push(row);
    byGroup.set(gid, list);
  }
  cachedGlobalRowsByGroup = byGroup;
  cachedGlobalRowsKey = key;
  return byGroup;
}

export function supplementFromGlobalScenarioRows(content, glRows) {
  const sourceRows = (glRows ?? []).map((row, index) => {
    const b = row?.Bytes ?? row;
    const textJp = String(b?.TextJp ?? "");
    return {
      ActualPos: index,
      DataType: /^#video/iu.test(textJp.trim()) ? "video" : "text",
      Message: {
        g_ja: textJp,
        g_tw: String(b?.TextTw ?? ""),
        g_en: String(b?.TextEn ?? ""),
        g_th: String(b?.TextTh ?? ""),
      },
    };
  });
  return {
    nonDialogueGlobal:
      sourceRows.length > 0 &&
      !sourceRows.some(r => {
        const t = cleanGlobalTableText(r.Message.g_ja);
        return t && !/^#video/iu.test(t);
      }),
    stats: supplementMissingTranslations(content, sourceRows),
  };
}

export function supplementFromGlobalScenarioTable(
  content,
  sourceGroupIds,
  { glSchemaPath = globalScenarioSchemaPath() } = {},
) {
  const resolvedPath = path.resolve(glSchemaPath);
  if (!fs.existsSync(resolvedPath)) return undefined;
  const groupIds = [...new Set((sourceGroupIds ?? []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
  if (!groupIds.length) return undefined;

  const summary = buildOrLoadGlobalStorySummary(path.dirname(resolvedPath));
  if (summary && !groupIds.some(gid => summary.groups?.[gid])) {
    return undefined;
  }

  const byGroup = loadGlobalScenarioRowsByGroup(resolvedPath);
  if (!byGroup) return undefined;

  const sources = [];
  for (const groupId of groupIds) {
    const glRows = byGroup.get(groupId) ?? [];
    if (!glRows.length) continue;
    const groupViewerRows = content.filter(row => Number(row.GroupId) === groupId);
    const supplemented = supplementFromGlobalScenarioRows(groupViewerRows, glRows);
    sources.push({
      source: resolvedPath,
      groupId,
      fromCache: true,
      nonDialogueGlobal: supplemented.nonDialogueGlobal,
      stats: supplemented.stats,
    });
  }
  if (!sources.length) return undefined;

  const filledFields = Object.keys(targetMessageFields);
  return {
    source: resolvedPath,
    sources,
    nonDialogueGlobal: sources.every(s => s.nonDialogueGlobal),
    fromCache: true,
    stats: {
      sourceRows: sources.reduce((sum, item) => sum + item.stats.sourceRows, 0),
      viewerRows: content.length,
      textRows: sources.reduce((sum, item) => sum + item.stats.textRows, 0),
      matchedRows: sources.reduce((sum, item) => sum + item.stats.matchedRows, 0),
      unmatchedRows: sources.flatMap(item => item.stats.unmatchedRows),
      filled: Object.fromEntries(
        filledFields.map(field => [
          field,
          sources.reduce((sum, item) => sum + (item.stats.filled[field] || 0), 0),
        ]),
      ),
    },
  };
}

export async function inspectGlobalStoryAvailability({
  storyId,
  sourceGroupIds,
  sourceKind = defaultSourceKind,
  baseUrl = defaultBaseUrl,
  cacheRoot,
  globalSchemaPath,
  refresh = false,
} = {}) {
  const groupIds = (
    Array.isArray(sourceGroupIds) && sourceGroupIds.length > 0
      ? sourceGroupIds
      : [storyId]
  )
    .map(id => Number(id))
    .filter(id => Number.isFinite(id) && id > 0);

  let glSummary = null;
  if (globalSchemaPath) {
    glSummary = buildOrLoadGlobalStorySummary(path.dirname(path.resolve(globalSchemaPath)));
  } else if (!cacheRoot) {
    glSummary = buildOrLoadGlobalStorySummary();
  }

  let glTotalRows = 0;
  let glTwRows = 0;
  let glEnRows = 0;
  let glJpRows = 0;
  let glMatchedGroups = 0;
  let glAllNonDialogue = groupIds.length > 0;

  if (glSummary?.groups) {
    for (const gid of groupIds) {
      const g = glSummary.groups[gid];
      if (!g) {
        glAllNonDialogue = false;
        continue;
      }
      glMatchedGroups += 1;
      glTotalRows += g.rows || 0;
      glTwRows += g.twRows || 0;
      glEnRows += g.enRows || 0;
      glJpRows += g.jpRows || 0;
      if (!g.nonDialogue) glAllNonDialogue = false;
    }
  } else {
    glAllNonDialogue = false;
  }

  const globalTableAvailable =
    groupIds.length > 0 &&
    glMatchedGroups === groupIds.length &&
    (glTwRows > 0 || glAllNonDialogue);

  if (globalTableAvailable && !refresh) {
    return {
      storyId: String(storyId ?? groupIds[0] ?? ""),
      sourceGroupIds: groupIds,
      globalAvailable: true,
      globalTableAvailable: true,
      jpAvailable: true,
      recommendedSourceMode: "global",
      allowedSourceModes: ["global", "jp"],
      stats: {
        totalRows: glTotalRows,
        nonDialogueGlobal: glAllNonDialogue,
        twRows: glTwRows,
        cnRows: 0,
        enRows: glEnRows,
        jpRows: glJpRows,
        globalTableAvailable: true,
      },
    };
  }

  let totalRows = 0;
  let twRows = 0;
  let cnRows = 0;
  let enRows = 0;
  let jpRows = 0;
  const allRows = [];

  for (const groupId of groupIds) {
    let rows = [];
    try {
      const cachePath = cacheRoot
        ? path.join(cacheRoot, sourceKind, `${groupId}.json`)
        : path.join(os.tmpdir(), "ba-l10n-cache", sourceKind, `${groupId}.json`);
      const loaded = await loadBaL10nStory({
        storyId: groupId,
        sourceKind,
        baseUrl,
        cachePath,
        refresh,
      });
      rows = Array.isArray(loaded?.rows) ? loaded.rows : [];
    } catch {
      rows = [];
    }
    allRows.push(...rows);
    for (const row of rows) {
      totalRows += 1;
      const textTw = buildTranslation(row, "TextTw");
      const textCn = buildTranslation(row, "TextCn");
      const textEn = buildTranslation(row, "TextEn");
      const textJp = getMessageText(row?.Message, targetMessageFields.TextJp);
      if (textTw) twRows += 1;
      if (textCn) cnRows += 1;
      if (textEn) enRows += 1;
      if (textJp) jpRows += 1;
    }
  }

  const nonDialogueGlobal = glAllNonDialogue || isGlobalNonDialogueStory(allRows);
  const mergedTwRows = Math.max(glTwRows, twRows);
  const mergedEnRows = Math.max(glEnRows, enRows);
  const mergedJpRows = Math.max(glJpRows, jpRows);
  const mergedTotalRows = Math.max(glTotalRows, totalRows);
  const globalAvailable = globalTableAvailable || mergedTwRows > 0 || cnRows > 0 || nonDialogueGlobal;
  return {
    storyId: String(storyId ?? groupIds[0] ?? ""),
    sourceGroupIds: groupIds,
    globalAvailable,
    globalTableAvailable,
    jpAvailable: true,
    recommendedSourceMode: globalAvailable ? "global" : "jp",
    allowedSourceModes: globalAvailable ? ["global", "jp"] : ["jp"],
    stats: {
      totalRows: mergedTotalRows,
      nonDialogueGlobal,
      twRows: mergedTwRows,
      cnRows,
      enRows: mergedEnRows,
      jpRows: mergedJpRows,
      globalTableAvailable,
    },
  };
}
