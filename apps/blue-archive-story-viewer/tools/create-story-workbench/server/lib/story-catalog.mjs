import { presidentVoiceReference } from '../../../create-story/president-voice.mjs';
import { normalizeVoiceCatalogSummary, summarizeVoiceCatalog } from "../../../create-story/gamekee-voice-summary.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import xxhash from "xxhashjs";

import {
  aggregateCharacterAndProperNounLexicon,
  getPlayerCharacterId,
  syncPlayerExcelTablesFromUnpacked,
} from "../../../create-story/ba-character-catalog.mjs";
import {
  buildOrLoadGlobalStorySummary,
  inspectGlobalStoryAvailability,
} from "../../../create-story/ba-l10n-translations.mjs";
import {
  fetchCharacterList,
  fetchContentJson,
  readPlayerStudents,
  searchCharacterWithStudentAliases,
} from "../../../create-story/download-ba-character.mjs";
import {
  ensureStoryBaseAssets,
  syncPlayerExcelTablesToR2,
} from "../../../create-story/ensure-story-base-assets.mjs";
import { scenarioSchemaPath } from "../../../create-story/local-paths.mjs";
import { loadMainStoryEpisodes } from "../../../create-story/main-story-modes.mjs";
import {
  inferScenarioRole,
  isUnknownScenarioSpeaker,
  parseScenarioScriptSpeakers,
  shouldReviewAsCollectiveScenarioSpeaker,
} from "../../../create-story/scenario-script-speakers.mjs";
import {
  appRoot,
  createStoryToolsRoot,
  loadEnvFiles,
  localFilesRoot,
  nowIso,
  publicStoryPath,
  readJson,
  writeJsonAtomic,
} from "./utils.mjs";
import { listWorkspaces } from "./workspaces.mjs";
import { discoverCustomStoryCatalog } from "./custom-stories.mjs";

const eventL10nCacheRoot = path.join(localFilesRoot, "ba-l10n", "index", "event");

let cachedCatalog = null;
let cachedAtMs = 0;
const CATALOG_TTL_MS = 60_000;

export function invalidateStoryCatalogCache() {
  cachedCatalog = null;
  cachedAtMs = 0;
}

function cleanText(value) {
  const text = String(value ?? "").trim();
  if (!text || text.toLowerCase() === "null" || text.toLowerCase() === "undefined") {
    return "";
  }
  return /^\[[^\]]+not found\]$/iu.test(text) ? "" : text;
}

function eventNameHash(nameKey) {
  return xxhash.h32(String(nameKey), 0).toNumber();
}

function loadEventLocalizationCache() {
  const files = {
    manifest: path.join(eventL10nCacheRoot, "manifest.json"),
    groupKeys: path.join(eventL10nCacheRoot, "group-keys.json"),
    keyHashes: path.join(eventL10nCacheRoot, "key-hashes.json"),
    strings: path.join(eventL10nCacheRoot, "strings.json"),
  };
  if (!Object.values(files).every(filePath => fs.existsSync(filePath))) return null;
  return Object.fromEntries(
    Object.entries(files).map(([key, filePath]) => [key, readJson(filePath)]),
  );
}

function localizedText(key, cache) {
  if (!key || !cache) return {};
  const hash = cache.keyHashes[key];
  const messages = hash === undefined ? null : cache.strings[String(hash)];
  return {
    TextJp: cleanText(messages?.j_ja || messages?.g_ja),
    TextCn: cleanText(messages?.g_tw_cn || messages?.c_cn),
    TextTw: cleanText(messages?.g_tw),
    TextEn: cleanText(messages?.g_en),
  };
}

function buildFirstTitleByGroupId(schemaPath) {
  const firstTitleByGroup = new Map();
  if (!fs.existsSync(schemaPath)) return firstTitleByGroup;
  const rows = readJson(schemaPath, []);
  for (const rawRow of rows) {
    const row = rawRow?.Bytes ?? rawRow;
    const gid = Number(row?.GroupId);
    if (!gid || firstTitleByGroup.has(gid)) continue;
    const textJp = String(row?.TextJp ?? "").trim();
    if (!textJp) continue;
    const scriptKr = String(row?.ScriptKr ?? "");
    if (scriptKr.startsWith("#title;") || scriptKr.includes(";title;") || textJp.includes("\n")) {
      firstTitleByGroup.set(gid, textJp.replace(/#n/gu, " ").replace(/\s+/gu, " ").trim());
    }
  }
  return firstTitleByGroup;
}

export function getStoryCatalog({ refresh = false } = {}) {
  if (!refresh && cachedCatalog && Date.now() - cachedAtMs < CATALOG_TTL_MS) {
    return cachedCatalog;
  }
  loadEnvFiles();
  const schemaPath = scenarioSchemaPath();
  const tableDir = path.dirname(schemaPath);
  const firstTitleByGroup = buildFirstTitleByGroupId(schemaPath);
  const eventCache = loadEventLocalizationCache();
  const glSummary = buildOrLoadGlobalStorySummary();
  const glEventIds = new Set(glSummary?.eventIds ?? []);
  const glOriginalEventIds = new Set(glSummary?.originalEventIds ?? []);
  const workspaces = listWorkspaces().filter(w => !w.corrupt);
  const workspaceByTypeAndId = new Map(
    workspaces.map(w => [`${w.identity?.type}:${w.identity?.storyId}`, w]),
  );

  // 1. Build Event Stories Catalog
  const seasonPath = path.join(tableDir, "EventContentSeasonDBSchema.json");
  const scenarioPath = path.join(tableDir, "EventContentScenarioDBSchema.json");
  const localizePath = path.join(tableDir, "LocalizeDBSchema.json");
  const localizeEtcPath = path.join(tableDir, "LocalizeEtcDBSchema.json");

  const seasonRows = fs.existsSync(seasonPath) ? readJson(seasonPath, []) : [];
  const scenarioRows = fs.existsSync(scenarioPath) ? readJson(scenarioPath, []) : [];
  const localizeRows = fs.existsSync(localizePath) ? readJson(localizePath, []) : [];
  const localizeEtcRows = fs.existsSync(localizeEtcPath) ? readJson(localizeEtcPath, []) : [];

  const localizeByKey = new Map(
    localizeRows.map(row => {
      const b = row.Bytes ?? row;
      return [Number(row.Key ?? b.Key), b];
    }),
  );
  const localizeEtcByKey = new Map(
    localizeEtcRows.map(row => {
      const b = row.Bytes ?? row;
      return [Number(row.Key ?? b.Key), b];
    }),
  );

  const scenarioByEventId = new Map();
  for (const rawRow of scenarioRows) {
    const b = rawRow.Bytes ?? rawRow;
    const eventId = Number(rawRow.EventContentId ?? b.EventContentId);
    const list = scenarioByEventId.get(eventId) ?? [];
    list.push(b);
    scenarioByEventId.set(eventId, list);
  }
  for (const [eventId, list] of scenarioByEventId) {
    const groupIds = [
      ...new Set(
        list
          .sort((a, b) => Number(a.Order) - Number(b.Order))
          .flatMap(r => r.ScenarioGroupId ?? [])
          .map(Number)
          .filter(gid => gid > 0),
      ),
    ];
    scenarioByEventId.set(eventId, groupIds);
  }

  const preferredSeasonByEventId = new Map();
  for (const rawRow of seasonRows) {
    const b = rawRow.Bytes ?? rawRow;
    const eventId = Number(b.EventContentId);
    if (!Number.isFinite(eventId)) continue;
    const score = (b.EventContentType === "Stage" ? 2 : 0) + (b.EventDisplay ? 1 : 0);
    const current = preferredSeasonByEventId.get(eventId);
    if (!current || score > current.score) {
      preferredSeasonByEventId.set(eventId, { event: b, score });
    }
  }

  const events = [];
  for (const { event } of preferredSeasonByEventId.values()) {
    const eventId = Number(event.EventContentId);
    const originalEventId = Number(event.OriginalEventContentId || eventId);
    const groupIds =
      scenarioByEventId.get(eventId) ?? scenarioByEventId.get(originalEventId) ?? [];
    if (!groupIds.length) continue;

    // Exclude side/minigame sub-table entries without a real event story prefix
    const mainStoryGroupIds = groupIds.filter(gid => String(gid).length === 8 && String(gid).startsWith("100"));
    const displayGroupIds = mainStoryGroupIds.length > 0 ? mainStoryGroupIds : groupIds;
    const directoryId = String(displayGroupIds[0]).slice(0, 5);

    const loc = localizeByKey.get(eventNameHash(event.Name)) ?? {};
    const manifestEntry = eventCache?.manifest?.find(item => Number(item.id) === originalEventId);
    const l10nTitle = localizedText(manifestEntry?.name, eventCache);
    const glEventName =
      glSummary?.eventNames?.[eventId] ??
      glSummary?.eventNames?.[originalEventId] ??
      {};
    const inGlobalEventTable =
      glEventIds.has(eventId) ||
      glOriginalEventIds.has(originalEventId) ||
      Boolean(glSummary?.eventScenarioGroups?.[eventId]?.length) ||
      Boolean(glSummary?.eventScenarioGroups?.[originalEventId]?.length);

    const episodes = displayGroupIds.map((gid, idx) => {
      const [titleKey] = eventCache?.groupKeys?.[String(gid)] ?? [];
      const epL10n = localizedText(titleKey, eventCache);
      const glGroup = glSummary?.groups?.[gid] ?? null;
      const rawTitleJp =
        epL10n.TextJp ||
        glGroup?.titleJp ||
        firstTitleByGroup.get(gid) ||
        `第 ${idx + 1} 话`;
      const pubPath = publicStoryPath({
        type: "event",
        directoryId: String(gid).slice(0, 5),
        storyId: String(gid),
      });
      const published = fs.existsSync(pubPath);
      const titleTw = epL10n.TextTw || glGroup?.titleTw || "";
      let pubTitleCn = epL10n.TextCn || titleTw || "";
      if (!pubTitleCn && published) {
        try {
          const pubJson = readJson(pubPath);
          const firstCn = pubJson.content?.find(u => String(u.TextCn || "").trim())?.TextCn || "";
          if (firstCn) pubTitleCn = String(firstCn).replace(/\s+/gu, " ").trim().slice(0, 40);
        } catch {}
      }
      const globalAvailable = Boolean(
        (glGroup && (glGroup.twRows > 0 || glGroup.nonDialogue)) ||
          epL10n.TextTw ||
          epL10n.TextCn,
      );
      const ws = workspaceByTypeAndId.get(`event:${gid}`);
      return {
        order: idx + 1,
        groupId: String(gid),
        directoryId: String(gid).slice(0, 5),
        titleJp: rawTitleJp,
        titleCn: pubTitleCn,
        titleTw,
        globalAvailable,
        globalTwRows: glGroup?.twRows || 0,
        published,
        workspaceId: ws?.id || null,
      };
    });

    const globalAvailableCount = episodes.filter(e => e.globalAvailable).length;
    const globalStatus =
      globalAvailableCount === episodes.length && episodes.length > 0
        ? "full"
        : globalAvailableCount > 0 || inGlobalEventTable
          ? "partial"
          : "jp-only";
    const openTime = String(event.EventContentOpenTime || "").trim();
    const closeTime = String(event.EventContentCloseTime || "").trim();
    const globalOpenTime =
      glSummary?.eventOpenTimes?.[eventId] ||
      glSummary?.eventOpenTimes?.[originalEventId] ||
      "";
    const resolvedNameTw = l10nTitle.TextTw || glEventName.Tw || "";
    events.push({
      kind: "event",
      eventId,
      originalEventId,
      isReturn: Boolean(event.IsReturn) || eventId !== originalEventId || eventId >= 10000,
      directoryId,
      nameKey: event.Name || "",
      nameJp: loc.Jp || l10nTitle.TextJp || glEventName.Jp || `Event ${eventId}`,
      nameCn: l10nTitle.TextCn || resolvedNameTw || "",
      nameTw: resolvedNameTw,
      nameEn: l10nTitle.TextEn || glEventName.En || "",
      nameKr: loc.Kr || glEventName.Kr || "",
      openTime,
      closeTime,
      globalOpenTime,
      inGlobalEventTable,
      globalAvailableCount,
      globalStatus,
      episodeCount: episodes.length,
      publishedCount: episodes.filter(e => e.published).length,
      episodes,
    });
  }

  events.sort((a, b) => {
    const timeCmp = String(b.openTime).localeCompare(String(a.openTime));
    if (timeCmp !== 0) return timeCmp;
    return b.eventId - a.eventId;
  });

  // 2. Build Main Story Chapters & Episodes Catalog
  const mainCatalog = loadMainStoryEpisodes(schemaPath);
  const chapterGroups = new Map();
  for (const ep of mainCatalog.episodes) {
    const subType = ep.subType || "Series1";
    const dispVol =
      ep.modeType === "SpecialOperation"
        ? "Ex"
        : ep.displayVolumeId || String(ep.volumeId);
    const chapterKey = `${subType}:${ep.modeType}:V${dispVol}:C${ep.chapterId}`;
    if (!chapterGroups.has(chapterKey)) {
      chapterGroups.set(chapterKey, {
        kind: "main",
        chapterKey,
        subType,
        volumeId: ep.volumeId,
        displayVolumeId: dispVol,
        chapterId: ep.chapterId,
        label:
          ep.modeType === "SpecialOperation"
            ? `Vol.Ex (デカグラマトン) Ch.${ep.chapterId}`
            : subType === "Series2"
              ? `[Series2] Vol.${dispVol} (raw Vol.${ep.volumeId}) Ch.${ep.chapterId}`
              : `Vol.${dispVol} Ch.${ep.chapterId}`,
        episodes: [],
      });
    }
    const primaryGroupId = Number(ep.groupIds[0]);
    const pubPath = publicStoryPath({
      type: "main",
      storyId: String(primaryGroupId),
    });
    const published = fs.existsSync(pubPath);
    const glPrimary = glSummary?.groups?.[primaryGroupId] ?? null;
    const rawTitleJp =
      firstTitleByGroup.get(primaryGroupId) ||
      glPrimary?.titleJp ||
      `第 ${ep.episodeId} 话`;
    let titleCn = glPrimary?.titleTw || "";
    if (published) {
      try {
        const pubJson = readJson(pubPath);
        const firstCn = pubJson.content?.find(u => String(u.TextCn || "").trim())?.TextCn || "";
        if (firstCn) titleCn = String(firstCn).replace(/\s+/gu, " ").trim().slice(0, 40);
      } catch {}
    }
    const globalAvailable = ep.groupIds.every(gid => {
      const g = glSummary?.groups?.[Number(gid)];
      return Boolean(g && (g.twRows > 0 || g.nonDialogue));
    });
    const ws = workspaceByTypeAndId.get(`main:${primaryGroupId}`);
    chapterGroups.get(chapterKey).episodes.push({
      episodeId: ep.episodeId,
      modeType: ep.modeType,
      groupId: String(primaryGroupId),
      groupIds: ep.groupIds.map(String),
      titleJp: rawTitleJp,
      titleCn,
      globalAvailable,
      published,
      workspaceId: ws?.id || null,
    });
  }

  const mainChapters = [...chapterGroups.values()].map(ch => {
    const globalAvailableCount = ch.episodes.filter(e => e.globalAvailable).length;
    return {
      ...ch,
      episodeCount: ch.episodes.length,
      publishedCount: ch.episodes.filter(e => e.published).length,
      globalAvailableCount,
      globalStatus:
        globalAvailableCount === ch.episodes.length && ch.episodes.length > 0
          ? "full"
          : globalAvailableCount > 0
            ? "partial"
            : "jp-only",
    };
  });

  const customProjects = discoverCustomStoryCatalog();

  cachedCatalog = {
    generatedAt: new Date().toISOString(),
    summary: {
      totalEvents: events.length,
      originalEvents: events.filter(e => !e.isReturn).length,
      rerunEvents: events.filter(e => e.isReturn).length,
      globalTableReady: Boolean(glSummary),
      globalEvents: events.filter(e => e.globalStatus !== "jp-only").length,
      jpOnlyEvents: events.filter(e => e.globalStatus === "jp-only").length,
      totalMainChapters: mainChapters.length,
      totalMainEpisodes: mainChapters.reduce((sum, ch) => sum + ch.episodeCount, 0),
      totalCustomProjects: customProjects.length,
      totalCustomEpisodes: customProjects.reduce((sum, p) => sum + p.episodeCount, 0),
    },
    events,
    mainChapters,
    customProjects,
  };
  cachedAtMs = Date.now();
  return cachedCatalog;
}

const maintenanceTasks = {
  syncGameData: {
    status: "idle",
    startedAt: null,
    finishedAt: null,
    log: "",
    summary: null,
    error: null,
  },
  aggregateLexicon: {
    status: "idle",
    startedAt: null,
    finishedAt: null,
    log: "",
    summary: null,
    error: null,
  },
  seriesInspections: {},
};

export function getCatalogMaintenanceState() {
  return maintenanceTasks;
}

export function startSyncGameDataTask({ skipDownload = false } = {}) {
  if (maintenanceTasks.syncGameData.status === "running") {
    throw new Error("拉取游戏资源任务正在运行中，请稍候");
  }
  loadEnvFiles();
  const task = maintenanceTasks.syncGameData;
  task.status = "running";
  task.startedAt = nowIso();
  task.finishedAt = null;
  task.log = "";
  task.summary = null;
  task.error = null;

  const scriptPath = path.join(createStoryToolsRoot, "sync-ba-story-data.mjs");
  const args = [scriptPath];
  if (skipDownload) args.push("--skip-download");

  const child = spawn(process.execPath, args, {
    cwd: appRoot,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const appendLog = chunk => {
    task.log = (task.log + chunk.toString("utf8")).slice(-40_000);
  };
  child.stdout.on("data", appendLog);
  child.stderr.on("data", appendLog);

  child.on("close", code => {
    task.finishedAt = nowIso();
    if (code === 0) {
      try {
        const refreshed = getStoryCatalog({ refresh: true });
        task.status = "completed";
        task.summary = {
          completedAt: task.finishedAt,
          catalogSummary: refreshed.summary,
        };
      } catch (err) {
        task.status = "failed";
        task.error = err.message;
      }
    } else {
      task.status = "failed";
      task.error = `sync-ba-story-data.mjs exited with code ${code}`;
    }
  });

  return task;
}

export function startAggregateLexiconTask() {
  if (maintenanceTasks.aggregateLexicon.status === "running") {
    throw new Error("词条聚合任务正在运行中，请稍候");
  }
  loadEnvFiles();
  const task = maintenanceTasks.aggregateLexicon;
  task.status = "running";
  task.startedAt = nowIso();
  task.finishedAt = null;
  task.log = "";
  task.summary = null;
  task.error = null;

  const logger = {
    log(...msgs) {
      const line = msgs.join(" ");
      console.log(line);
      task.log = `${task.log}${line}\n`.slice(-40_000);
    },
    warn(...msgs) {
      const line = `[WARN] ${msgs.join(" ")}`;
      console.warn(line);
      task.log = `${task.log}${line}\n`.slice(-40_000);
    },
  };

  (async () => {
    try {
      logger.log("开始拉取 GameKee 角色库、translator-cheatsheet 字典与远端角色表...");
      const lexReport = await aggregateCharacterAndProperNounLexicon({ logger });
      logger.log("正在将聚合后的 6 张播放器 Excel 表同步上传至 Cloudflare R2...");
      const r2Report = await syncPlayerExcelTablesToR2({ logger });
      getStoryCatalog({ refresh: true });
      task.finishedAt = nowIso();
      task.status = "completed";
      task.summary = {
        ...lexReport,
        r2UploadedTables: r2Report.uploaded.length,
        r2SyncedTables: r2Report.synced.length,
      };
      logger.log(
        `聚合完成！共 ${lexReport.totalCharacterRows} 条角色记录，具名角色简中覆盖 ${lexReport.resolvedCnVisualRows}/${lexReport.visualCharacterRows}，繁简词条 ${lexReport.twToCnMapSize}，日简词条 ${lexReport.jpToCnMapSize}。`,
      );
    } catch (err) {
      task.finishedAt = nowIso();
      task.status = "failed";
      task.error = err.message || String(err);
      logger.warn(`词条聚合失败: ${task.error}`);
    }
  })();

  return task;
}

async function inspectSeriesSpeakers(allRows, logger = console) {
  syncPlayerExcelTablesFromUnpacked();
  const tablePath = path.join(localFilesRoot, "player-data", "ScenarioCharacterNameExcelTable.json");
  const playerRows = readJson(tablePath, { DataList: [] }).DataList ?? [];
  const charById = new Map(playerRows.map(r => [Number(r.CharacterName), r]));

  const lineCountBySpeaker = new Map();
  for (const row of allRows) {
    if (!new Set(["dialogue", "narration"]).has(inferScenarioRole(row))) continue;
    const speaker = parseScenarioScriptSpeakers(row).dialogueSpeaker;
    if (!speaker) continue;
    lineCountBySpeaker.set(speaker, (lineCountBySpeaker.get(speaker) || 0) + 1);
  }

  logger.log(`[speakers] 共识别出 ${lineCountBySpeaker.size} 名去重说话人，开始核对角色译名与参考语音...`);

  if (lineCountBySpeaker.size === 0) {
    return {
      totalSpeakers: 0,
      readySpeakers: [],
      humanReviewSpeakers: [],
      missingVoiceSpeakers: [],
      unresolvedSpeakers: [],
    };
  }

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
  const students = readPlayerStudents();
  const remoteCharacters =
    cacheAge < 24 * 60 * 60 * 1000 && Array.isArray(cache.characters?.items)
      ? cache.characters.items
      : await fetchCharacterList();
  if (remoteCharacters !== cache.characters?.items) {
    cache.characters = { checkedAt: nowIso(), items: remoteCharacters };
  }

  const readySpeakers = [];
  const humanReviewSpeakers = [];
  const missingVoiceSpeakers = [];
  const unresolvedSpeakers = [];

  const entries = [...lineCountBySpeaker.entries()];
  for (let i = 0; i < entries.length; i++) {
    const [speakerKr, lineCount] = entries[i];
    const custom = presidentVoiceReference(speakerKr, path.join(localFilesRoot, "ba-characters"));
    if (custom) {
      readySpeakers.push({ speakerKr, lineCount, nameCn: custom.characterName, voiceCount: 1, localReady: true, source: "local-cache" });
      logger.log(`[speakers] (${i + 1}/${entries.length}) ${speakerKr} -> ✅ 用户提供的会长参考音 (8.42s)`);
      continue;
    }
    if (isUnknownScenarioSpeaker(speakerKr)) {
      humanReviewSpeakers.push({
        speakerKr,
        lineCount,
        reason: "unknown-speaker",
        label: "未知说话人（???）· 工作台可映射角色或使用 NPC 音色",
      });
      logger.log(`[speakers] (${i + 1}/${entries.length}) ${speakerKr} (${lineCount}行) -> ⚠️ 未知说话人`);
      continue;
    }

    const characterId = getPlayerCharacterId(speakerKr);
    const charRow = charById.get(characterId);
    const nameCn = String(charRow?.NameCN || "").trim();
    const nameJp = String(charRow?.NameJP || "").trim();

    if (
      nameJp === "？？？" ||
      nameCn === "？？？" ||
      shouldReviewAsCollectiveScenarioSpeaker(speakerKr, nameCn || nameJp)
    ) {
      humanReviewSpeakers.push({
        speakerKr,
        nameCn,
        nameJp,
        lineCount,
        reason: nameJp === "？？？" ? "unknown-speaker-alias" : "collective-speaker",
        label: "未知身份别名或团体说话人 · 工作台可映射角色或使用 NPC 音色",
      });
      logger.log(
        `[speakers] (${i + 1}/${entries.length}) ${speakerKr} (${nameCn || nameJp || "???"}, ${lineCount}行) -> ⚠️ 未知/团体说话人`,
      );
      continue;
    }

    if (!charRow) {
      unresolvedSpeakers.push({
        speakerKr,
        characterId,
        nameJp: "",
        lineCount,
        reason: "missing-from-character-table",
      });
      logger.warn(`[speakers] (${i + 1}/${entries.length}) ${speakerKr} (hash=${characterId}) -> ❌ 角色表未找到`);
      continue;
    }

    if (!nameCn && !nameJp) {
      unresolvedSpeakers.push({
        speakerKr,
        characterId,
        nameJp: "",
        lineCount,
        reason: "empty-character-name",
      });
      logger.warn(`[speakers] (${i + 1}/${entries.length}) ${speakerKr} -> ❌ 缺少角色名称`);
      continue;
    }

    const lookupName = nameCn || nameJp;
    const localVoiceDir = path.join(localFilesRoot, "ba-characters", lookupName, "语音");
    const localVoiceCount = fs.existsSync(localVoiceDir)
      ? fs.readdirSync(localVoiceDir).filter(f => /\.(ogg|mp3|wav)$/iu.test(f)).length
      : 0;
    if (localVoiceCount > 0) {
      readySpeakers.push({
        speakerKr,
        characterId,
        nameCn: nameCn || nameJp,
        nameJp,
        lineCount,
        localReady: true,
        voiceCount: localVoiceCount,
        source: "local-cache",
      });
      logger.log(
        `[speakers] (${i + 1}/${entries.length}) ${speakerKr} -> ${nameCn || nameJp} -> ✅ 本地参考音已就绪 (${localVoiceCount}条)`,
      );
      continue;
    }

    const remoteChar =
      searchCharacterWithStudentAliases(remoteCharacters, lookupName, students) ||
      (nameJp ? searchCharacterWithStudentAliases(remoteCharacters, nameJp, students) : null);
    if (!remoteChar) {
      missingVoiceSpeakers.push({
        speakerKr,
        characterId,
        nameCn: nameCn || nameJp,
        nameJp,
        lineCount,
        reason: "gamekee-character-missing",
        label: "GameKee 暂无词条（未实装角色/路人，需在工作台使用预制 NPC 音色）",
      });
      logger.log(
        `[speakers] (${i + 1}/${entries.length}) ${speakerKr} -> ${nameCn || nameJp} -> ❌ GameKee 无词条（路人/NPC）`,
      );
      continue;
    }

    const contentId = String(remoteChar.content_id);
    let contentSummary = normalizeVoiceCatalogSummary(cache.content?.[contentId]);
    if (
      contentSummary?.checkedAt &&
      Date.now() - Date.parse(contentSummary.checkedAt) >= 7 * 24 * 60 * 60 * 1000
    ) {
      contentSummary = null;
    }
    if (!contentSummary) {
      logger.log(
        `[speakers] (${i + 1}/${entries.length}) 正在从 GameKee 查询 ${remoteChar.name} (content_id=${contentId}) 的日配台词...`,
      );
      try {
        const content = await fetchContentJson(contentId);
        contentSummary = summarizeVoiceCatalog(content, {
          checkedAt: nowIso(),
          matchedCharacterName: remoteChar.name,
        });
        cache.content = { ...(cache.content ?? {}), [contentId]: contentSummary };
      } catch {
        contentSummary = {
          checkedAt: nowIso(),
          matchedCharacterName: remoteChar.name,
          voiceLinesCount: 0,
        };
      }
    }

    if ((contentSummary.voiceLinesCount || 0) > 0) {
      readySpeakers.push({
        speakerKr,
        characterId,
        nameCn: nameCn || remoteChar.name,
        nameJp,
        lineCount,
        localReady: false,
        voiceCount: contentSummary.voiceLinesCount,
        source: "gamekee-remote",
      });
      logger.log(
        `[speakers] (${i + 1}/${entries.length}) ${speakerKr} -> ${nameCn || remoteChar.name} -> ✅ GameKee 日配可拉取 (${contentSummary.voiceLinesCount}条)`,
      );
    } else {
      missingVoiceSpeakers.push({
        speakerKr,
        characterId,
        nameCn: nameCn || remoteChar.name,
        nameJp,
        lineCount,
        reason: "gamekee-voice-empty",
        label: "GameKee 词条无日配语音（未实装卫星/NPC，需使用预制 NPC 音色）",
      });
      logger.log(
        `[speakers] (${i + 1}/${entries.length}) ${speakerKr} -> ${nameCn || remoteChar.name} -> ❌ GameKee 无日配语音`,
      );
    }
  }

  writeJsonAtomic(cachePath, cache);
  logger.log(
    `[speakers] 说话人核对完成：日配就绪 ${readySpeakers.length} 人，待人工确认 ${humanReviewSpeakers.length} 人，无日配 NPC ${missingVoiceSpeakers.length} 人，未解析 ${unresolvedSpeakers.length} 人。`,
  );

  return {
    totalSpeakers: lineCountBySpeaker.size,
    readySpeakers,
    humanReviewSpeakers,
    missingVoiceSpeakers,
    unresolvedSpeakers,
  };
}

export async function inspectSeriesResources({
  kind,
  id,
  syncMissingBaseAssets = false,
  logger = console,
  onStep = () => {},
} = {}) {
  loadEnvFiles();
  const catalog = getStoryCatalog();
  let targetSeries = null;
  if (kind === "event") {
    targetSeries = catalog.events.find(ev => String(ev.eventId) === String(id));
  } else if (kind === "main") {
    targetSeries = catalog.mainChapters.find(ch => String(ch.chapterKey) === String(id));
  }
  if (!targetSeries) {
    throw new Error(`未找到目标系列: ${kind}:${id}`);
  }

  const seriesTitle =
    kind === "event"
      ? `${targetSeries.nameJp}${targetSeries.nameCn ? " · " + targetSeries.nameCn : ""}`
      : targetSeries.label;

  onStep(`[1/3] 正在检查剧本与多语言文本源（共 ${targetSeries.episodes.length} 话）...`);
  logger.log(`=== 开始全流程资源检查：${seriesTitle} (${kind}:${id}) ===`);
  logger.log(`[1/3] 正在读取原始剧本表并检查 ${targetSeries.episodes.length} 话的国际服官方表 (GL ExcelDB) 与 ba-l10n 文本可用性...`);

  const glSummary = buildOrLoadGlobalStorySummary();
  const inGlobalEventTable =
    kind === "event"
      ? Boolean(targetSeries.inGlobalEventTable)
      : targetSeries.episodes.every(ep => ep.globalAvailable);
  if (kind === "event") {
    logger.log(
      `[1/3] 国际服活动表 (EventContentSeason/Scenario)：${
        inGlobalEventTable
          ? `✅ 已实装 (Event ${targetSeries.eventId}${targetSeries.globalOpenTime ? " · " + targetSeries.globalOpenTime.slice(0, 10) : ""})`
          : "⚠️ 国际服官方活动表暂未实装（仅日服）"
      }`,
    );
  }

  const schemaPath = scenarioSchemaPath();
  const allSchemaRows = readJson(schemaPath, []);
  const rowsByGroupId = new Map();
  for (const rawRow of allSchemaRows) {
    const row = rawRow?.Bytes ?? rawRow;
    const gid = Number(row?.GroupId);
    if (!gid) continue;
    const list = rowsByGroupId.get(gid) ?? [];
    list.push(row);
    rowsByGroupId.set(gid, list);
  }

  const episodeChecks = [];
  const allSeriesRows = [];
  for (let i = 0; i < targetSeries.episodes.length; i++) {
    const ep = targetSeries.episodes[i];
    const gids = (ep.groupIds && ep.groupIds.length ? ep.groupIds : [ep.groupId]).map(Number);
    const epRows = gids.flatMap(gid => rowsByGroupId.get(gid) ?? []);
    allSeriesRows.push(...epRows);
    const l10n = await inspectGlobalStoryAvailability({
      storyId: ep.groupId,
      sourceGroupIds: gids,
    });
    episodeChecks.push({
      groupId: ep.groupId,
      groupIds: gids.map(String),
      titleJp: ep.titleJp,
      titleCn: ep.titleCn,
      rawRowCount: epRows.length,
      globalAvailable: l10n.globalAvailable,
      globalTableAvailable: Boolean(l10n.globalTableAvailable),
      twRows: l10n.stats.twRows,
      published: ep.published,
    });
  }

  const globalAvailableEpisodes = episodeChecks.filter(e => e.globalAvailable).length;
  const globalTableAvailableEpisodes = episodeChecks.filter(e => e.globalTableAvailable).length;
  const recommendedSourceMode =
    globalAvailableEpisodes === episodeChecks.length
      ? "global"
      : globalAvailableEpisodes === 0
        ? "jp"
        : "mixed";
  logger.log(
    `[1/3] 剧本源检查完成：共 ${episodeChecks.length} 话 / ${allSeriesRows.length} 行，国际服可用 ${globalAvailableEpisodes}/${episodeChecks.length} 话（其中 GL 解包表 ${globalTableAvailableEpisodes}/${episodeChecks.length} 话，推荐管线：${recommendedSourceMode === "jp" ? "日服 LLM日译简" : "国际服 繁转简"}）。`,
  );

  onStep(`[2/3] 正在检查出场说话人与 GameKee 参考语音...`);
  logger.log(`[2/3] 开始检查出场说话人与 GameKee 参考语音...`);
  const speakersAndVoices = await inspectSeriesSpeakers(allSeriesRows, logger);

  onStep(
    syncMissingBaseAssets
      ? `[3/3] 正在探测底库资源并启动容器解包上传缺失资源到 R2...`
      : `[3/3] 正在探测底库视觉与音频资源（主站 CDN & R2 兜底池）...`,
  );
  logger.log(
    `[3/3] 开始检查播放器配置表与录制底库资源（mode=${syncMissingBaseAssets ? "解包并上传R2" : "仅检查"}）...`,
  );
  const baseAssets = await ensureStoryBaseAssets(
    {
      GroupId: Number(targetSeries.episodes[0]?.groupId || 0),
      content: allSeriesRows,
    },
    { checkOnly: !syncMissingBaseAssets, logger },
  );

  let overallStatus = "ready";
  if (
    baseAssets.missingTableEntries.length > 0 ||
    speakersAndVoices.unresolvedSpeakers.length > 0
  ) {
    overallStatus = "missing-table-or-speaker";
  } else if (baseAssets.unresolvedCount > 0) {
    overallStatus = "needs-r2-sync";
  } else if (speakersAndVoices.missingVoiceSpeakers.length > 0) {
    overallStatus = "needs-npc-voice-fallback";
  } else if (speakersAndVoices.humanReviewSpeakers.length > 0) {
    overallStatus = "ready-with-speaker-review";
  }

  onStep("检查完成");
  logger.log(`=== 全流程资源检查完成：状态=${overallStatus} ===`);

  return {
    checkedAt: nowIso(),
    kind,
    id: String(id),
    title: seriesTitle,
    overallStatus,
    scriptAndSource: {
      totalEpisodes: episodeChecks.length,
      publishedEpisodes: episodeChecks.filter(e => e.published).length,
      totalRows: allSeriesRows.length,
      inGlobalEventTable,
      globalAvailableEpisodes,
      globalTableAvailableEpisodes,
      recommendedSourceMode,
      episodes: episodeChecks,
    },
    speakersAndVoices,
    baseAssets,
  };
}

export function startInspectSeriesTask({
  kind,
  id,
  syncMissingBaseAssets = false,
} = {}) {
  const key = `${kind}:${id}`;
  const existing = maintenanceTasks.seriesInspections[key];
  if (existing?.status === "running") {
    return existing;
  }
  const task = {
    key,
    kind,
    id: String(id),
    mode: syncMissingBaseAssets ? "sync-r2" : "check",
    status: "running",
    stepText: "准备开始检查...",
    startedAt: nowIso(),
    finishedAt: null,
    log: "",
    report: existing?.report || null,
    error: null,
  };
  maintenanceTasks.seriesInspections[key] = task;

  const logger = {
    log(...msgs) {
      const line = msgs.join(" ");
      console.log(line);
      task.log = `${task.log}${line}\n`.slice(-50_000);
    },
    warn(...msgs) {
      const line = `[WARN] ${msgs.join(" ")}`;
      console.warn(line);
      task.log = `${task.log}${line}\n`.slice(-50_000);
    },
  };

  (async () => {
    try {
      const report = await inspectSeriesResources({
        kind,
        id,
        syncMissingBaseAssets,
        logger,
        onStep(stepText) {
          task.stepText = stepText;
        },
      });
      task.report = report;
      task.status = "completed";
      task.finishedAt = nowIso();
    } catch (err) {
      task.status = "failed";
      task.error = err.message || String(err);
      task.finishedAt = nowIso();
      logger.warn(`检查失败: ${task.error}`);
    }
  })();

  return task;
}
