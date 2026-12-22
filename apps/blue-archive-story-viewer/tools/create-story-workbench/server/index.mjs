import { readSourceDefaults, saveSourceDefaults } from './lib/source-defaults.mjs';
import { listNpcVoices, npcVoiceOptions, updateNpcVoice } from './lib/npc-voices.mjs';
import { getNpcVoice } from '../../create-story/npc-voice-design.mjs';
import {
  defaultReferenceGap, getAudioDuration, maxReferenceDuration, previewReferenceAudio,
} from '../../create-story/reference-audio.mjs';
import { readVoiceVolumes, saveVoiceVolume } from "./lib/voice-volume.mjs";
import { withVoiceOutput } from "./lib/voice-outputs.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { buildFrontend } from "./lib/build-frontend.mjs";
import { ensureLocalSpineResources } from "../../ensure-local-spine-resources.mjs";

import { getJob, listJobs, listRunningJobs, startJob, stopJob } from "./lib/jobs.mjs";
import { startStoryReimport } from "./lib/story-reimport.mjs";
import { prerequisiteStageForJob } from "./lib/job-policy.mjs";
import { createBatch, getBatch, listBatches, listRunningBatches, resumeBatch, stopBatch, updateBatchSources } from "./lib/batches.mjs";
import {
  createCoverBatch,
  getCoverBatch,
  listCoverBatches,
  listRunningCoverBatches,
  resolveCoverSeries,
  selectCoverCandidate,
  stopCoverBatch,
} from "./lib/cover-batches.mjs";
import { reconcileWorkspace } from "./lib/reconcile.mjs";
import {
  addCustomCharacterReference,
  searchCharacterReferences,
  approveCn,
  approveVoiceScript,
  buildProductionStory,
  completeProductionPreview,
  editCn,
  editVoiceScript,
  getCnRun,
  getVoiceScriptRun,
  getProduction,
  configureVoiceOutputs,
  hasProduction,
  productionInputStory,
  productionPaths,
  revokeCnApproval,
  revokeVoiceScriptApproval,
  materializeProductionStory,
  setVoiceScriptSkip,
  updateProductionBranches,
  updateSpeakerResolution,
  updateSpeakerResolutions,
  writeReferenceArtifact,
  referenceVariantsForSpeaker,
  shareReferenceSelections,
} from "./lib/production.mjs";
import { approveReview, openReview, reviewSummary, updateReview } from "./lib/reviews.mjs";
import { resolveEventSeries, resolveMainSeries } from "./lib/series.mjs";
import {
  getCatalogMaintenanceState,
  getStoryCatalog,
  inspectSeriesResources,
  invalidateStoryCatalogCache,
  startAggregateLexiconTask,
  startInspectSeriesTask,
  startSyncGameDataTask,
} from "./lib/story-catalog.mjs";
import {
  customAssetContentType,
  findImportedRenderVideo,
  resolveCustomAssetFileForWorkspace,
  resolveCustomAssetFileGlobal,
  rewriteCustomAssetUrlsForWorkspace,
} from "./lib/custom-stories.mjs";
import { importCustomStoryIntoWorkspace } from "./stage-runner.mjs";
import {
  inspectGlobalStoryAvailability,
} from "../../create-story/ba-l10n-translations.mjs";
import { parseScenarioScriptSpeakers } from "../../create-story/scenario-script-speakers.mjs";
import {
  appRoot, assertInsideDirectory, effectiveTtsText,
  loadEnvFiles, localFilesRoot, readJson, resolveTtsSkippedIndices, workbenchRoot,
  writeJsonAtomic,
} from "./lib/utils.mjs";
import {
  createRevision,
  createProductionVersion,
  activateVersion,
  ensureWorkspace,
  getLatestRevisionForStage,
  getRevision,
  listRevisions,
  loadDraft,
  listWorkspaces,
  loadWorkspace,
  versionResourcePath,
  versionTtsManifestPath,
  workflowStageIds,
} from "./lib/workspaces.mjs";

loadEnvFiles();
await ensureLocalSpineResources();

console.log("Building Story Player before starting Workbench...");
const playerBuild = spawnSync("pnpm", ["build"], {
  cwd: path.resolve(appRoot, "../../lib/ba-story-player"),
  stdio: "inherit",
});
if (playerBuild.error) throw playerBuild.error;
if (playerBuild.status !== 0) {
  throw new Error(`Story Player build failed (${playerBuild.signal || playerBuild.status})`);
}

const host = process.env.STORY_WORKBENCH_HOST || "127.0.0.1";
const port = Number(process.env.STORY_WORKBENCH_PORT || 4178);
const resourceAudioExtensions = new Set([".flac", ".m4a", ".mp3", ".ogg", ".opus", ".wav"]);

function characterReferenceDirectory(production, speaker) {
  const resolved = production.voice.speakers.items
    .map(item => item.resolution)
    .find(resolution => resolution?.type === "character" && resolution.stableKey === speaker);
  if (!resolved) throw new Error(`No character resolution exists for ${speaker}`);
  const directory = path.join(localFilesRoot, "ba-characters", resolved.characterName, "语音");
  if (!fs.existsSync(directory)) throw new Error(`Character resources are missing for ${resolved.characterName}`);
  return { directory, characterName: resolved.characterName };
}

function referenceClipFiles(directory) {
  return new Map(fs.readdirSync(directory)
    .filter(name => resourceAudioExtensions.has(path.extname(name).toLowerCase()))
    .map(name => [path.basename(name, path.extname(name)), name]));
}

function selectedReferenceClips(directory, names) {
  if (!Array.isArray(names) || !names.length || names.some(name => typeof name !== "string")) {
    throw new Error("请至少选择一段参考音");
  }
  const available = referenceClipFiles(directory);
  return [...new Set(names)].sort().map(name => {
    const file = available.get(name);
    if (!file) throw new Error(`Unknown reference clip: ${name}`);
    const textPath = path.join(directory, `${name}.txt`);
    if (!fs.existsSync(textPath) || !fs.readFileSync(textPath, "utf8").trim()) {
      throw new Error(`参考音「${name}」缺少转写文本`);
    }
    return { audioPath: assertInsideDirectory(directory, path.join(directory, file), "reference clip") };
  });
}
const automaticActions = new Set([
  "production-prepare", "production-cn-generate", "production-speaker-scan",
  "production-voice-script-generate", "production-reference-prepare", "production-tts",
  "production-record", "production-base-assets",
  "production-cover-generate",
  "production-event-index",
  "raw-import", "cn-normalize", "cn-llm-1", "cn-llm-2", "voice-catalog", "voice-draft",
  "tts", "tts-line-revise", "tts-line-skip", "r2", "release-validate", "publish",
  "download-character",
  "download-missing-characters",
  "voice-regenerate",
  "sync", "event-index", "record",
]);
const confirmationActions = new Set([
  "production-cn-generate", "production-voice-script-generate",
  "production-reference-prepare", "production-tts",
  "production-cover-generate",
  "raw-import", "cn-llm-1", "cn-llm-2", "voice-catalog", "voice-draft", "r2", "publish",
  "download-character",
  "download-missing-characters",
  "voice-regenerate",
  "tts-line-revise",
  "sync", "event-index",
]);

function sendJson(response, status, value) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(`${JSON.stringify(value)}\n`);
}

function withLogTail(item, limit = 12000) {
  const log = String(item.log ?? "");
  return { ...item, log: log.length > limit ? `…日志前部已省略…\n${log.slice(-limit)}` : log };
}

function runningTaskSnapshot() {
  const jobs = [];
  for (const workspace of listWorkspaces().filter(item => !item.corrupt)) {
    try {
      for (const job of listRunningJobs(workspace.id)) {
        jobs.push(withLogTail({
          ...job,
          workspaceIdentity: workspace.identity,
        }));
      }
    } catch {}
  }
  const batches = [...listRunningBatches(), ...listRunningCoverBatches()]
    .map(batch => withLogTail(batch));
  return { jobs, batches };
}

async function readBody(request, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`Request body exceeds ${Math.round(maxBytes / 1024 / 1024)} MiB`);
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function readBuffer(request, limit = 25 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error(`Request body exceeds ${Math.round(limit / 1024 / 1024)} MiB`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function routeMatch(pathname, expression) {
  const match = expression.exec(pathname);
  return match
    ? match.slice(1).map(value => value === undefined ? undefined : decodeURIComponent(value))
    : null;
}

function serveMedia(request, response, mediaPath, contentType) {
  const stat = fs.statSync(mediaPath);
  const range = /^bytes=(\d*)-(\d*)$/u.exec(String(request.headers.range ?? ""));
  response.setHeader("Accept-Ranges", "bytes");
  response.setHeader("Content-Type", contentType);
  response.setHeader("Cache-Control", "private, no-store");
  if (!range) {
    response.statusCode = 200;
    response.setHeader("Content-Length", stat.size);
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    fs.createReadStream(mediaPath).pipe(response);
    return;
  }
  const suffixLength = !range[1] && range[2] ? Number(range[2]) : null;
  const start = suffixLength === null
    ? Number(range[1])
    : Math.max(0, stat.size - suffixLength);
  const end = suffixLength === null && range[2]
    ? Math.min(Number(range[2]), stat.size - 1)
    : stat.size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= stat.size) {
    response.statusCode = 416;
    response.setHeader("Content-Range", `bytes */${stat.size}`);
    response.end();
    return;
  }
  response.statusCode = 206;
  response.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
  response.setHeader("Content-Length", end - start + 1);
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  fs.createReadStream(mediaPath, { start, end }).pipe(response);
}

function serveAudio(request, response, audioPath) {
  serveMedia(request, response, audioPath, "audio/mpeg");
}

async function handleApi(request, response, parsedUrl) {
  const { pathname } = parsedUrl;
  if (request.method === "GET" && pathname === "/api/story-catalog") {
    const refresh = parsedUrl.searchParams.get("refresh") === "1";
    sendJson(response, 200, {
      catalog: getStoryCatalog({ refresh }),
      maintenance: getCatalogMaintenanceState(),
    });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/story-catalog/tasks") {
    sendJson(response, 200, { maintenance: getCatalogMaintenanceState() });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/story-catalog/sync-game-data") {
    const body = await readBody(request);
    const task = startSyncGameDataTask({ skipDownload: Boolean(body.skipDownload) });
    sendJson(response, 202, { task, maintenance: getCatalogMaintenanceState() });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/story-catalog/aggregate-lexicon") {
    const task = startAggregateLexiconTask();
    sendJson(response, 202, { task, maintenance: getCatalogMaintenanceState() });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/story-catalog/inspect-series") {
    const body = await readBody(request);
    const kind = String(body.kind || "");
    const id = String(body.id || "");
    if (!["event", "main"].includes(kind) || !id) {
      throw new Error("kind (event|main) and id are required");
    }
    if (body.async) {
      const task = startInspectSeriesTask({
        kind,
        id,
        syncMissingBaseAssets: Boolean(body.syncMissingBaseAssets),
      });
      sendJson(response, 202, { task, maintenance: getCatalogMaintenanceState() });
      return true;
    }
    const report = await inspectSeriesResources({
      kind,
      id,
      syncMissingBaseAssets: Boolean(body.syncMissingBaseAssets),
    });
    sendJson(response, 200, { report });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/story-source-check") {
    const storyId = parsedUrl.searchParams.get("storyId");
    if (!storyId) throw new Error("storyId is required");
    const availability = await inspectGlobalStoryAvailability({ storyId });
    sendJson(response, 200, { availability });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/series/event") {
    const query = parsedUrl.searchParams.get("query");
    if (!query) throw new Error("An event id, GroupId, or event name is required");
    sendJson(response, 200, { series: resolveEventSeries(query) });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/series/main") {
    const query = parsedUrl.searchParams.get("query") || "all";
    sendJson(response, 200, { series: resolveMainSeries(query) });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/series/versions") {
    const body = await readBody(request);
    if (body.confirmed !== true) {
      sendJson(response, 409, {
        error: "confirmation-required",
        message: "批量新增版本会把所选章节切换到全新的生产版本，请先确认。",
      });
      return true;
    }
    const seriesType = String(body.seriesType || "");
    if (!new Set(["main", "event"]).has(seriesType)) throw new Error("批量新增版本仅支持主线或活动系列");
    const series = seriesType === "main"
      ? resolveMainSeries(body.query || "all")
      : resolveEventSeries(body.query);
    const chapterById = new Map(series.chapters.map(chapter => [chapter.storyId, chapter]));
    const requestedIds = [...new Set((body.storyIds ?? []).map(value => String(value)))];
    if (!requestedIds.length || requestedIds.some(storyId => !chapterById.has(storyId))) {
      throw new Error("只能给当前系列范围内的章节批量新增版本");
    }
    const workspaceIdFor = chapter => `${seriesType}:${chapter.directoryId || "_"}:${chapter.storyId}`;
    const requestedWorkspaceIds = new Set(requestedIds.map(storyId => workspaceIdFor(chapterById.get(storyId))));
    const runningWorkspaceIds = new Set(runningTaskSnapshot().jobs.map(job =>
      `${job.workspaceIdentity.type}:${job.workspaceIdentity.directoryId || "_"}:${job.workspaceIdentity.storyId}`));
    for (const batch of listRunningBatches()) {
      if (batch.series?.type !== seriesType) continue;
      for (const item of batch.items ?? []) {
        runningWorkspaceIds.add(`${seriesType}:${item.directoryId || "_"}:${item.storyId}`);
      }
    }
    const blocked = [...requestedWorkspaceIds].filter(id => runningWorkspaceIds.has(id));
    if (blocked.length) throw new Error(`以下章节仍有任务或批次正在运行：${blocked.join("、")}`);
    const created = requestedIds.map(storyId => {
      const chapter = chapterById.get(storyId);
      const identity = { type: seriesType, storyId, directoryId: chapter.directoryId || "" };
      const workspace = chapter.workspaceExists ? loadWorkspace(identity) : ensureWorkspace(identity);
      if (!chapter.workspaceExists) {
        return { storyId, workspaceId: workspace.id, version: workspace.versions[0], initialized: true };
      }
      const result = createProductionVersion(workspace.id, {});
      return { storyId, workspaceId: workspace.id, version: result.version, initialized: false };
    });
    const updatedSeries = seriesType === "main"
      ? resolveMainSeries(body.query || "all")
      : resolveEventSeries(body.query);
    sendJson(response, 201, { created, series: updatedSeries });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/cover-series/event") {
    const query = parsedUrl.searchParams.get("query");
    if (!query) throw new Error("An event id, GroupId, or event name is required");
    sendJson(response, 200, { series: resolveCoverSeries(query) });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/cover-series/main") {
    const query = parsedUrl.searchParams.get("query") || "all";
    sendJson(response, 200, { series: resolveCoverSeries(query, "main") });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/cover-batches") {
    sendJson(response, 200, { batches: listCoverBatches().map(batch => withLogTail(batch)) });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/cover-batches") {
    const body = await readBody(request);
    if (body.confirmed !== true) {
      sendJson(response, 409, {
        error: "confirmation-required",
        message: "系列封面会连续调用 Gemini 分析、图片生成和视觉复检，请先确认章节与费用范围。",
      });
      return true;
    }
    sendJson(response, 202, { batch: createCoverBatch(body) });
    return true;
  }
  let coverBatchMatch = routeMatch(pathname, /^\/api\/cover-batches\/([^/]+)$/u);
  if (request.method === "GET" && coverBatchMatch) {
    sendJson(response, 200, { batch: withLogTail(getCoverBatch(coverBatchMatch[0])) });
    return true;
  }
  coverBatchMatch = routeMatch(pathname, /^\/api\/cover-batches\/([^/]+)\/stop$/u);
  if (request.method === "POST" && coverBatchMatch) {
    stopCoverBatch(coverBatchMatch[0]);
    sendJson(response, 202, {});
    return true;
  }
  if (request.method === "POST" && pathname === "/api/covers/reveal") {
    const body = await readBody(request);
    const name = path.basename(String(body.name ?? ""));
    if (!/^\d+.*\.(?:jpe?g|png|webp)$/iu.test(name)) throw new Error("Invalid cover candidate name");
    const coverRoot = path.join(localFilesRoot, "covers");
    const coverPath = assertInsideDirectory(coverRoot, path.join(coverRoot, name), "cover candidate");
    if (!fs.existsSync(coverPath) || !fs.statSync(coverPath).isFile()) throw new Error("Cover candidate does not exist");
    if (process.platform !== "darwin") throw new Error("Reveal in Finder is only available on macOS");
    const revealed = spawnSync("open", ["-R", coverPath], { stdio: "ignore" });
    if (revealed.error) throw revealed.error;
    if (revealed.status !== 0) throw new Error(`Finder failed with exit code ${revealed.status}`);
    sendJson(response, 200, { path: coverPath, directory: coverRoot });
    return true;
  }
  let coverMediaMatch = routeMatch(pathname, /^\/api\/covers\/(\d+)\/([^/]+)$/u);
  if (request.method === "GET" && coverMediaMatch) {
    const [storyId, rawName] = coverMediaMatch;
    const name = path.basename(rawName);
    if (!name.startsWith(storyId) || !/\.(?:jpe?g|png|webp)$/iu.test(name)) {
      throw new Error("Cover does not belong to this story");
    }
    const coverPath = path.join(localFilesRoot, "covers", name);
    if (!fs.existsSync(coverPath)) throw new Error("Cover does not exist");
    const contentType = name.endsWith(".png") ? "image/png" : name.endsWith(".webp") ? "image/webp" : "image/jpeg";
    serveMedia(request, response, coverPath, contentType);
    return true;
  }
  let coverSelectionMatch = routeMatch(pathname, /^\/api\/covers\/(\d+)\/select$/u);
  if (request.method === "POST" && coverSelectionMatch) {
    const body = await readBody(request);
    sendJson(response, 200, selectCoverCandidate(coverSelectionMatch[0], body.name));
    return true;
  }
  if (pathname === "/api/settings/source-defaults") {
    if (request.method === "GET") {
      sendJson(response, 200, { settings: readSourceDefaults() });
      return true;
    }
    if (request.method === "PATCH") {
      sendJson(response, 200, { settings: saveSourceDefaults(await readBody(request)) });
      return true;
    }
  }
  if (request.method === "GET" && pathname === "/api/batches") {
    sendJson(response, 200, { batches: listBatches() });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/batches") {
    const body = await readBody(request);
    if (body.confirmed !== true) {
      sendJson(response, 409, {
        error: "confirmation-required",
        message: body.mode === "complete"
          ? "一键完成会调用远端 LLM、TTS 与 R2，并自动录制，请先确认所选章节与执行范围。"
          : "批处理会串行调用远端 LLM，请先确认所选章节与执行范围。",
      });
      return true;
    }
    sendJson(response, 202, { batch: createBatch(body) });
    return true;
  }
  let batchMatch = routeMatch(pathname, /^\/api\/batches\/([^/]+)$/u);
  if (request.method === "GET" && batchMatch) {
    sendJson(response, 200, { batch: getBatch(batchMatch[0]) });
    return true;
  }
  if (request.method === "PATCH" && batchMatch) {
    sendJson(response, 200, { batch: updateBatchSources(batchMatch[0], await readBody(request)) });
    return true;
  }
  batchMatch = routeMatch(pathname, /^\/api\/batches\/([^/]+)\/stop$/u);
  if (request.method === "POST" && batchMatch) {
    stopBatch(batchMatch[0]);
    sendJson(response, 202, {});
    return true;
  }
  batchMatch = routeMatch(pathname, /^\/api\/batches\/([^/]+)\/resume$/u);
  if (request.method === "POST" && batchMatch) {
    const body = await readBody(request);
    if (body.confirmed !== true) {
      sendJson(response, 409, {
        error: "confirmation-required",
        message: "继续推进可能调用远端 LLM 或日语配音稿生成，请先确认。",
      });
      return true;
    }
    sendJson(response, 202, { batch: resumeBatch(batchMatch[0], body) });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/workspaces") {
    sendJson(response, 200, { workspaces: listWorkspaces() });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/jobs/running") {
    sendJson(response, 200, runningTaskSnapshot());
    return true;
  }
  if (request.method === "POST" && pathname === "/api/workspaces/custom/import") {
    const body = await readBody(request, 10 * 1024 * 1024);
    const imported = await importCustomStoryIntoWorkspace(body);
    sendJson(response, 201, imported);
    return true;
  }
  if (request.method === "POST" && pathname === "/api/workspaces") {
    const body = await readBody(request, 10 * 1024 * 1024);
    if (body.type === "other" && body.autoPrepare && (body.story || body.customStoryPath)) {
      const imported = await importCustomStoryIntoWorkspace({
        storyId: body.storyId,
        directoryId: body.directoryId || "",
        customStoryPath: body.customStoryPath || "",
        story: body.story || null,
        customAssetsDir: body.customAssetsDir || "",
        title: body.title || "",
      });
      sendJson(response, 201, imported);
      return true;
    }
    const workspace = ensureWorkspace(body, {
      ...(body.title ? { title: body.title } : {}),
      ...(body.customStoryPath ? { customStoryPath: body.customStoryPath } : {}),
      ...(body.customAssetsDir ? { customAssetsDir: body.customAssetsDir } : {}),
    });
    if (body.story && typeof body.story === "object") {
      writeJsonAtomic(path.join(workspace.paths.root, "custom-base-story.json"), body.story);
    }
    if (workspace.identity?.type === "other") invalidateStoryCatalogCache();
    sendJson(response, 201, { workspace, status: reconcileWorkspace(workspace.id) });
    return true;
  }
  let match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/custom-assets\/(.+)$/u);
  if ((request.method === "GET" || request.method === "HEAD") && match) {
    const filePath = resolveCustomAssetFileForWorkspace(match[0], match[1]);
    if (!filePath) {
      response.statusCode = 404;
      response.end();
      return true;
    }
    serveMedia(request, response, filePath, customAssetContentType(filePath));
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/status$/u);
  if (request.method === "GET" && match) {
    sendJson(response, 200, reconcileWorkspace(match[0]));
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/tts\/lines$/u);
  if (request.method === "GET" && match) {
    const production = getProduction(match[0], { includeStory: false, includeHistory: false });
    const paths = productionPaths(match[0]);
    const manifest = readJson(paths.ttsManifest, { tasks: {} });
    const story = productionInputStory(match[0], { includeCn: true, includeScript: true });
    const tasks = manifest.tasks ?? {};
    const volumes = readVoiceVolumes(paths, manifest);
    const audioIndex = parsedUrl.searchParams.get("audio");
    if (audioIndex !== null) {
      if (!/^\d+$/u.test(audioIndex) || !production.voice.tts.exists) {
        throw new Error("No generated audio is available");
      }
      const task = tasks[audioIndex];
      const audioPath = task?.audioPath
        ? assertInsideDirectory(localFilesRoot, task.audioPath, "TTS audio path")
        : "";
      if (!audioPath || !fs.existsSync(audioPath) || String(task.status).toUpperCase() !== "COMPLETED") {
        throw new Error(`No completed audio for line ${audioIndex}`);
      }
      serveAudio(request, response, audioPath);
      return true;
    }
    const skipped = new Set(production.voice.script.effectiveSkippedIndices);
    const indices = [...new Set([
      ...Object.keys(tasks).map(Number).filter(Number.isSafeInteger),
      ...skipped,
    ])].sort((left, right) => left - right);
    sendJson(response, 200, {
      current: production.voice.tts.current,
      volumeSpeakers: volumes.speakers,
      lines: indices.map(index => {
        const task = tasks[String(index)] ?? null;
        const skippedLine = skipped.has(index);
        const audioReady = Boolean(!skippedLine &&
          String(task?.status).toUpperCase() === "COMPLETED" && task?.audioPath &&
          fs.existsSync(task.audioPath));
        return {
          index,
          speaker: String(task?.speaker ?? parseScenarioScriptSpeakers(story.content[index]).dialogueSpeaker ?? ""),
          textCn: String(story.content[index]?.TextCn ?? ""),
          ttsText: effectiveTtsText(story.content[index]),
          skipped: skippedLine,
          status: skippedLine ? "SKIPPED" : String(task?.status ?? "NOT_CREATED"),
          audioReady,
          ...volumes.gain(task),
          audioUrl: audioReady ? `${pathname}?voiceOutput=${paths.voiceProvider}&audio=${index}&token=${encodeURIComponent(String(task.downloadedTaskId || task.taskId || "audio"))}` : null,
          error: String(task?.errorMessage ?? ""),
        };
      }),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/tts\/volume$/u);
  if (request.method === "PATCH" && match) {
    const body = await readBody(request);
    if (listJobs(match[0]).some(job => job.status === "running")) throw new Error("请等待当前任务结束后再调整音量");
    const production = getProduction(match[0], { includeStory: false, includeHistory: false });
    const paths = productionPaths(match[0]);
    saveVoiceVolume(paths, readJson(paths.ttsManifest, { tasks: {} }), body);
    if (production.cn.ready && production.voice.script.ready && production.voice.tts.voiceStoryReady) {
      buildProductionStory(match[0]);
    }
    sendJson(response, 200, { saved: true });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/voice-outputs$/u);
  if (request.method === "PATCH" && match) {
    if (listJobs(match[0]).some(job => job.status === "running")) throw new Error("请等待当前任务结束后再切换配音产物");
    sendJson(response, 200, { production: configureVoiceOutputs(match[0], await readBody(request)) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production$/u);
  if (request.method === "GET" && match) {
    sendJson(response, 200, hasProduction(match[0])
      ? { exists: true, production: getProduction(match[0]) }
      : { exists: false, production: null });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/context-story$/u);
  if (request.method === "GET" && match) {
    if (!hasProduction(match[0])) throw new Error("Prepare the independent-track production first");
    sendJson(response, 200, {
      story: rewriteCustomAssetUrlsForWorkspace(productionInputStory(match[0]), match[0]),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/cn\/approve$/u);
  if (request.method === "POST" && match) {
    const body = await readBody(request);
    sendJson(response, 200, { production: approveCn(match[0], body.runId, body.note) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/cn\/runs\/([^/]+)$/u);
  if (request.method === "GET" && match) {
    sendJson(response, 200, { run: getCnRun(match[0], match[1]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/cn\/revoke-approval$/u);
  if (request.method === "POST" && match) {
    sendJson(response, 200, { production: revokeCnApproval(match[0]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/cn$/u);
  if (request.method === "PATCH" && match) {
    const body = await readBody(request);
    sendJson(response, 200, {
      production: editCn(match[0], body.changes, body.note),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/voice-script\/approve$/u);
  if (request.method === "POST" && match) {
    const body = await readBody(request);
    sendJson(response, 200, { production: approveVoiceScript(match[0], body.runId, body.note) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/voice-script\/runs\/([^/]+)$/u);
  if (request.method === "GET" && match) {
    sendJson(response, 200, { run: getVoiceScriptRun(match[0], match[1]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/voice-script\/revoke-approval$/u);
  if (request.method === "POST" && match) {
    sendJson(response, 200, { production: revokeVoiceScriptApproval(match[0]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/voice-script$/u);
  if (request.method === "PATCH" && match) {
    const body = await readBody(request);
    sendJson(response, 200, {
      production: editVoiceScript(match[0], body.changes, body.note),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/voice-script\/skip$/u);
  if (request.method === "POST" && match) {
    const body = await readBody(request);
    sendJson(response, 200, {
      production: setVoiceScriptSkip(match[0], body.index, body.skipped, body.note),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/character-references$/u);
  if (request.method === "GET" && match) {
    sendJson(response, 200, { items: searchCharacterReferences(parsedUrl.searchParams.get("query")) });
    return true;
  }
  if (request.method === "POST" && match) {
    sendJson(response, 200, { production: addCustomCharacterReference(match[0], await readBody(request)) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/speakers\/([^/]+)$/u);
  if (request.method === "PATCH" && match) {
    const body = await readBody(request);
    sendJson(response, 200, {
      production: updateSpeakerResolution(match[0], match[1], body.resolution, body.note),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/speakers$/u);
  if (request.method === "PATCH" && match) {
    const body = await readBody(request);
    sendJson(response, 200, {
      production: updateSpeakerResolutions(match[0], body.stableKeys, body.resolution, body.note),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/npc-voices(?:\/([^/]+))?$/u);
  if (match && request.method === 'GET') {
    if (match[1] && parsedUrl.searchParams.has('audio')) {
      const { options } = npcVoiceOptions(match[0], match[1]);
      const profile = getNpcVoice(options);
      if (!profile.audioReady) throw new Error('NPC 参考音尚未生成');
      serveMedia(request, response, profile.audioPath, 'audio/wav');
    } else sendJson(response, 200, { voices: listNpcVoices(match[0]) });
    return true;
  }
  if (match?.[1] && request.method === 'POST') {
    const body = await readBody(request);
    sendJson(response, 200, { voice: await updateNpcVoice(match[0], match[1], body.action, body) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/references$/u);
  if (request.method === "PUT" && match) {
    const body = await readBody(request);
    const production = getProduction(match[0], { includeStory: false, includeHistory: false });
    const changed = {};
    for (const [speaker, names] of Object.entries(body.selections ?? {})) {
      if (Array.isArray(names) && !names.length) continue;
      const before = production.voice.references.selections[speaker] ?? [];
      if (Array.isArray(names) && JSON.stringify([...new Set(names)].sort()) === JSON.stringify(before)) continue;
      const { directory } = characterReferenceDirectory(production, speaker);
      previewReferenceAudio(selectedReferenceClips(directory, names));
      changed[speaker] = names;
    }
    shareReferenceSelections(match[0], changed);
    sendJson(response, 200, {
      production: writeReferenceArtifact(match[0], body.selections, {
        note: body.note,
        source: "human-fine-tune",
      }),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/references\/([^/]+)$/u);
  if (request.method === "GET" && match) {
    const production = getProduction(match[0], { includeStory: false, includeHistory: false });
    const speaker = match[1];
    const { directory: voiceDirectory, characterName } = characterReferenceDirectory(production, speaker);
    const audioName = parsedUrl.searchParams.get("audio");
    if (audioName) {
      const candidate = assertInsideDirectory(voiceDirectory, path.join(voiceDirectory, audioName), "reference clip");
      if (!fs.existsSync(candidate) || !resourceAudioExtensions.has(path.extname(candidate).toLowerCase())) {
        throw new Error("Reference clip does not exist");
      }
      response.statusCode = 200;
      response.setHeader("Content-Type", "audio/mpeg");
      fs.createReadStream(candidate).pipe(response);
      return true;
    }
    const selected = production.voice.references.selections[speaker] ?? [];
    const combined = parsedUrl.searchParams.get("combined");
    if (combined !== null) {
      const audio = previewReferenceAudio(selectedReferenceClips(voiceDirectory, JSON.parse(combined)));
      response.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": audio.length, "Cache-Control": "no-store" });
      response.end(audio);
      return true;
    }
    const clips = [...referenceClipFiles(voiceDirectory)]
      .sort(([left], [right]) => left.localeCompare(right, "zh-CN"))
      .map(([baseName, name]) => {
        const textPath = path.join(voiceDirectory, `${baseName}.txt`);
        let duration = 0;
        try { duration = getAudioDuration(path.join(voiceDirectory, name)); } catch {}
        return {
          name: baseName,
          duration,
          text: fs.existsSync(textPath) ? fs.readFileSync(textPath, "utf8").trim() : "",
          selected: selected.includes(baseName),
          audioUrl: `${pathname}?audio=${encodeURIComponent(name)}`,
        };
      });
    const variants = referenceVariantsForSpeaker(production.voice.speakers.items, speaker);
    sendJson(response, 200, { speaker, characterName, selected, variants, clips, gapSeconds: defaultReferenceGap, maxDuration: maxReferenceDuration });
    return true;
  }
  if (request.method === "PUT" && match) {
    const body = await readBody(request);
    const production = getProduction(match[0], { includeStory: false, includeHistory: false });
    const { directory } = characterReferenceDirectory(production, match[1]);
    previewReferenceAudio(selectedReferenceClips(directory, body.selected));
    const selected = [...new Set(body.selected)];
    const variants = body.syncVariants === true
      ? referenceVariantsForSpeaker(production.voice.speakers.items, match[1])
      : [];
    const selections = { ...production.voice.references.selections };
    const shared = Object.fromEntries([match[1], ...variants].map(speaker => [speaker, [...selected]]));
    Object.assign(selections, shared);
    shareReferenceSelections(match[0], shared);
    sendJson(response, 200, {
      production: writeReferenceArtifact(match[0], selections, {
        note: variants.length
          ? `将 ${match[1]} 的参考音同步到 ${variants.join("、")}`
          : body.note || `人工微调 ${match[1]} 的参考音`,
        source: "human-fine-tune",
      }),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/assemble$/u);
  if (request.method === "POST" && match) {
    sendJson(response, 200, { production: buildProductionStory(match[0]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/assembly\/story$/u);
  if (request.method === "GET" && match) {
    const production = getProduction(match[0], { includeStory: false, includeHistory: false });
    if (!production.assembly.current) throw new Error("No current assembly story is available");
    sendJson(response, 200, {
      story: rewriteCustomAssetUrlsForWorkspace(readJson(productionPaths(match[0]).assemblyStory), match[0]),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/imported-video$/u);
  if ((request.method === "GET" || request.method === "HEAD") && match) {
    const imported = findImportedRenderVideo(match[0]);
    if (!imported || !fs.existsSync(imported.path)) {
      throw new Error("No imported preview video is available");
    }
    serveMedia(request, response, imported.path, "video/mp4");
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/recording\/video$/u);
  if ((request.method === "GET" || request.method === "HEAD") && match) {
    const production = getProduction(match[0], { includeStory: false, includeHistory: false });
    if (!production.recording.current || !production.recording.output) {
      throw new Error("No current preview video is available");
    }
    serveMedia(request, response, production.recording.output, "video/mp4");
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/recording\/reveal$/u);
  if (request.method === "POST" && match) {
    const production = getProduction(match[0], { includeStory: false, includeHistory: false });
    if (!production.recording.current || !production.recording.output) {
      throw new Error("No current preview video is available");
    }
    const output = assertInsideDirectory(localFilesRoot, production.recording.output, "recording output");
    if (!fs.existsSync(output)) throw new Error("Preview video does not exist");
    if (process.platform !== "darwin") throw new Error("Reveal in Finder is only available on macOS");
    const revealed = spawnSync("open", ["-R", output], { stdio: "ignore" });
    if (revealed.error) throw revealed.error;
    if (revealed.status !== 0) throw new Error(`Finder failed with exit code ${revealed.status}`);
    sendJson(response, 200, { output, directory: path.dirname(output) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/branches$/u);
  if (request.method === "PATCH" && match) {
    sendJson(response, 200, {
      production: updateProductionBranches(match[0], await readBody(request)),
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/preview\/complete$/u);
  if (request.method === "POST" && match) {
    sendJson(response, 200, { production: completeProductionPreview(match[0]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/formal-story$/u);
  if (request.method === "POST" && match) {
    const body = await readBody(request);
    if (body.confirmed !== true) {
      sendJson(response, 409, { error: "confirmation-required", message: "生成正式剧情文件会写入 public/story，请先确认。" });
      return true;
    }
    sendJson(response, 200, { production: materializeProductionStory(match[0]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/production\/cn\/reimport$/u);
  if (request.method === "POST" && match) {
    const body = await readBody(request);
    if (body.confirmed !== true) {
      sendJson(response, 409, { error: "confirmation-required", message: "字幕换源会新建版本并迁移匹配的配音，请先确认。" });
      return true;
    }
    if (!reconcileWorkspace(match[0]).tables.ready) throw new Error("请先准备剧情原始表");
    sendJson(response, 202, startStoryReimport(match[0], { sourceMode: body.sourceMode, preserveVoice: true }));
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/reimport$/u);
  if (request.method === "POST" && match) {
    const body = await readBody(request);
    if (body.confirmed !== true) {
      sendJson(response, 409, { error: "confirmation-required", message: "重新导入会清空当前制作状态并建立干净版本，请先确认。" });
      return true;
    }
    if (!["jp", "global"].includes(body.sourceMode)) throw new Error("必须选择日服或国际服数据源");
    if (!reconcileWorkspace(match[0]).tables.ready) throw new Error("请先准备剧情原始表");
    sendJson(response, 202, startStoryReimport(match[0], body));
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/versions\/rework$/u);
  if (request.method === "POST" && match) {
    const body = await readBody(request);
    if (body.confirmed !== true) {
      sendJson(response, 409, {
        error: "confirmation-required",
        message: "这会创建一个干净的大版本并从自动准备重新开始，请先确认。",
      });
      return true;
    }
    const running = listJobs(match[0]).find(job => job.status === "running");
    if (running) throw new Error(`Job ${running.id} is running; wait before creating a rework version`);
    const result = createProductionVersion(match[0], body);
    sendJson(response, 201, {
      version: result.version,
      status: reconcileWorkspace(match[0]),
      stages: workflowStageIds,
    });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/versions\/([^/]+)\/activate$/u);
  if (request.method === "POST" && match) {
    const running = listJobs(match[0]).find(job => job.status === "running");
    if (running) throw new Error(`Job ${running.id} is running; wait before switching versions`);
    activateVersion(match[0], match[1]);
    sendJson(response, 200, { status: reconcileWorkspace(match[0]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/story$/u);
  if (request.method === "GET" && match) {
    const revision = getRevision(match[0], parsedUrl.searchParams.get("revision"));
    sendJson(response, 200, revision ? {
      revision: revision.name,
      stage: revision.stage,
      story: revision.story,
      result: revision.result,
    } : { revision: null, story: null });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/tts\/lines$/u);
  if (request.method === "GET" && match) {
    const workspace = loadWorkspace(match[0]);
    const current = getRevision(workspace.id);
    const manifestPath = versionTtsManifestPath(workspace.id);
    const manifest = readJson(manifestPath, { tasks: {} });
    const tasks = manifest.tasks ?? {};
    const review2 = getLatestRevisionForStage(workspace.id, "review-2");
    const review2Result = review2 ? readJson(review2.resultPath, {}) : {};
    const skippedIndices = new Set(resolveTtsSkippedIndices(current.story, review2Result));
    const requestedIndex = parsedUrl.searchParams.get("audio");
    if (requestedIndex !== null) {
      if (!/^\d+$/u.test(requestedIndex)) throw new Error("Invalid TTS line index");
      const task = tasks[requestedIndex];
      const unit = current?.story?.content?.[Number(requestedIndex)];
      const generated = String(task?.generatedText ?? task?.downloadedText ?? task?.text ?? "").trim();
      if (skippedIndices.has(Number(requestedIndex)) || !task?.audioPath ||
        String(task.status).toUpperCase() !== "COMPLETED" ||
        !unit || generated !== effectiveTtsText(unit)) {
        throw new Error(`No current generated audio for line ${requestedIndex}`);
      }
      const audioPath = assertInsideDirectory(localFilesRoot, task.audioPath, "TTS audio path");
      if (!fs.existsSync(audioPath) || !fs.statSync(audioPath).isFile()) {
        throw new Error(`Generated audio is missing for line ${requestedIndex}`);
      }
      serveAudio(request, response, audioPath);
      return true;
    }
    const planByIndex = new Map((review2Result.ttsPlan ?? []).map(item => [Number(item.index), item]));
    const lineIndices = [...new Set([...planByIndex.keys(), ...skippedIndices])]
      .sort((left, right) => left - right);
    const lines = lineIndices.map(index => {
      const item = planByIndex.get(index) ?? {};
      const unit = current.story.content[index];
      const task = tasks[String(index)] ?? null;
      const expectedText = String(item.expected?.ttsText ?? effectiveTtsText(unit)).trim();
      const skipped = skippedIndices.has(index);
      const generated = String(task?.generatedText ?? task?.downloadedText ?? task?.text ?? "").trim();
      const currentTask = Boolean(!skipped && task && generated === expectedText);
      const audioReady = Boolean(currentTask && String(task.status).toUpperCase() === "COMPLETED" &&
        task.audioPath && fs.existsSync(task.audioPath));
      return {
        index,
        speaker: String(task?.speaker ?? parseScenarioScriptSpeakers(unit).dialogueSpeaker ?? ""),
        textCn: String(unit.TextCn ?? ""),
        ttsText: expectedText,
        skipped,
        status: skipped ? "SKIPPED" : currentTask
          ? String(task.status ?? (audioReady ? "COMPLETED" : "UNKNOWN"))
          : "NOT_CREATED",
        audioReady,
        audioUrl: audioReady
          ? `${pathname}?audio=${index}&token=${encodeURIComponent(String(task.downloadedTaskId || task.taskId || "audio"))}`
          : null,
        error: currentTask ? String(task.errorMessage ?? "") : "",
      };
    });
    sendJson(response, 200, { lines });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/final-playback$/u);
  if (match && request.method === "POST") {
    const workspace = loadWorkspace(match[0]);
    const state = reconcileWorkspace(workspace.id);
    if (!state.publicArtifact.exists || !state.publicArtifact.matchesCurrent) {
      throw new Error("The published story must match the current revision before final playback can pass");
    }
    writeJsonAtomic(path.join(
      workspace.paths.root,
      `final-playback-${workspace.activeVersionId}.json`,
    ), {
      completedAt: new Date().toISOString(),
      storyDigest: state.publicArtifact.digest,
      player: "ba-story-player",
      versionId: workspace.activeVersionId,
    });
    sendJson(response, 200, { complete: true });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/covers$/u);
  if (match && request.method === "GET") {
    const workspace = loadWorkspace(match[0]);
    const coverRoot = path.join(appRoot, ".local-files", "covers");
    const runRoot = path.join(coverRoot, ".runs", workspace.identity.storyId);
    const versionedSelectionPath = path.join(
      workspace.paths.resources, `cover-selection-${workspace.activeVersionId}.json`,
    );
    const legacySelectionPath = path.join(workspace.paths.resources, "cover-selection.json");
    const globalSelectionPath = path.join(coverRoot, ".selections", `${workspace.identity.storyId}.json`);
    const selectionPath = [versionedSelectionPath, legacySelectionPath, globalSelectionPath]
      .find(candidate => fs.existsSync(candidate)) ?? versionedSelectionPath;
    const selection = readJson(selectionPath, null);
    const files = fs.existsSync(coverRoot) ? fs.readdirSync(coverRoot)
      .filter(name => name.startsWith(workspace.identity.storyId) && /\.(?:jpe?g|png|webp)$/iu.test(name))
      .map(name => ({
        name,
        selected: selection?.name === name,
        url: `${pathname}/${encodeURIComponent(name)}`,
        size: fs.statSync(path.join(coverRoot, name)).size,
      })) : [];
    const latestRun = fs.existsSync(runRoot) ? fs.readdirSync(runRoot)
      .map(name => path.join(runRoot, name, "manifest.json"))
      .filter(filePath => fs.existsSync(filePath))
      .sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs)
      .map(filePath => readJson(filePath, null))
      .find(Boolean) ?? null : null;
    sendJson(response, 200, { files, selection, latestRun });
    return true;
  }
  if (match && request.method === "POST") {
    const workspace = loadWorkspace(match[0]);
    const originalName = decodeURIComponent(String(request.headers["x-file-name"] ?? "cover.jpg"));
    const extension = path.extname(originalName).toLowerCase();
    if (!new Set([".jpg", ".jpeg", ".png", ".webp"]).has(extension)) {
      throw new Error("Cover must be jpg, jpeg, png, or webp");
    }
    const coverRoot = path.join(appRoot, ".local-files", "covers");
    fs.mkdirSync(coverRoot, { recursive: true });
    const base = path.basename(originalName, extension).replace(/[^A-Za-z0-9._-]+/gu, "-").slice(0, 60) || "cover";
    const name = `${workspace.identity.storyId}-${base}${extension}`;
    const destination = path.join(coverRoot, name);
    const temporary = `${destination}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, await readBuffer(request));
    fs.renameSync(temporary, destination);
    sendJson(response, 201, { name, url: `${pathname}/${encodeURIComponent(name)}` });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/covers\/select$/u);
  if (match && request.method === "POST") {
    const workspace = loadWorkspace(match[0]);
    const body = await readBody(request);
    sendJson(response, 200, selectCoverCandidate(workspace.identity.storyId, body.name));
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/covers\/([^/]+)$/u);
  if (match && request.method === "GET") {
    const workspace = loadWorkspace(match[0]);
    const name = path.basename(match[1]);
    if (!name.startsWith(workspace.identity.storyId)) {
      throw new Error("Cover does not belong to this story");
    }
    const coverPath = path.join(appRoot, ".local-files", "covers", name);
    if (!fs.existsSync(coverPath)) throw new Error("Cover does not exist");
    response.statusCode = 200;
    const contentType = name.endsWith(".png") ? "image/png" :
      name.endsWith(".webp") ? "image/webp" : "image/jpeg";
    response.setHeader("Content-Type", contentType);
    fs.createReadStream(coverPath).pipe(response);
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/revisions$/u);
  if (request.method === "GET" && match) {
    sendJson(response, 200, { revisions: listRevisions(match[0]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/adopt-public$/u);
  if (request.method === "POST" && match) {
    const workspace = loadWorkspace(match[0]);
    const status = reconcileWorkspace(workspace.id);
    if (!status.publicArtifact.exists || status.publicArtifact.corrupt) {
      throw new Error("No valid public story is available to register");
    }
    const story = readJson(status.publicArtifact.path);
    const revision = createRevision(workspace.id, {
      stage: "adopted-existing",
      story,
      result: {
        sourcePath: status.publicArtifact.path,
        warning: "Registered for review only; it does not prove any pipeline stage completed.",
      },
    });
    sendJson(response, 201, { revision: revision.name });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/reviews\/(tool[12])$/u);
  if (match && request.method === "GET") {
    const stageId = match[1] === "tool1" ? "review-1" : "review-2";
    const stage = reconcileWorkspace(match[0]).stages.find(candidate => candidate.id === stageId);
    if (!new Set(["ready", "in-progress", "completed"]).has(stage?.status)) {
      throw new Error(`${stageId} is ${stage?.status || "unavailable"}; finish its prerequisites first`);
    }
    const readOnly = stage.status === "completed";
    let draft = readOnly ? loadDraft(match[0], match[1]) : openReview(match[0], match[1]);
    if (!draft) throw new Error(`No saved ${match[1]} review draft exists`);
    if (readOnly && match[1] === "tool2") {
      draft = structuredClone(draft);
      draft.ttsSkippedIndices = resolveTtsSkippedIndices(
        draft.story,
        draft,
        draft.issues.filter(issue => issue.kind === "voice-script").map(issue => issue.index),
      );
    }
    sendJson(response, 200, { draft, summary: reviewSummary(draft), readOnly });
    return true;
  }
  if (match && request.method === "PATCH") {
    const stageId = match[1] === "tool1" ? "review-1" : "review-2";
    const stage = reconcileWorkspace(match[0]).stages.find(candidate => candidate.id === stageId);
    if (!new Set(["ready", "in-progress"]).has(stage?.status)) {
      sendJson(response, 409, {
        error: "review-read-only",
        message: `${stageId} is read-only or unavailable`,
      });
      return true;
    }
    const draft = updateReview(match[0], match[1], await readBody(request));
    sendJson(response, 200, { draft, summary: reviewSummary(draft) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/reviews\/(tool[12])\/approve$/u);
  if (match && request.method === "POST") {
    const stageId = match[1] === "tool1" ? "review-1" : "review-2";
    const stage = reconcileWorkspace(match[0]).stages.find(candidate => candidate.id === stageId);
    if (!new Set(["ready", "in-progress"]).has(stage?.status)) {
      sendJson(response, 409, {
        error: "review-read-only",
        message: `${stageId} is read-only or unavailable`,
      });
      return true;
    }
    const revision = approveReview(match[0], match[1]);
    sendJson(response, 201, { revision: revision.name, result: revision.result });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/jobs$/u);
  if (match && request.method === "GET") {
    const workspace = loadWorkspace(match[0]);
    sendJson(response, 200, { jobs: listJobs(match[0]).filter(job =>
      job.versionId === workspace.activeVersionId ||
      (!job.versionId && workspace.activeVersionId === "v001")).map(job => withLogTail(job)) });
    return true;
  }
  if (match && request.method === "POST") {
    const body = await readBody(request, 10 * 1024 * 1024);
    const action = String(body.action ?? "");
    if (!automaticActions.has(action)) throw new Error(`Unsupported action: ${action}`);
    const needsConfirmation = confirmationActions.has(action) ||
      (action === "tts" && new Set(["upload", "tasks", "poll", "all"])
        .has(String(body.params?.ttsStage ?? "prepare")));
    if (needsConfirmation && body.confirmed !== true) {
      sendJson(response, 409, {
        error: "confirmation-required",
        message: "该步骤会访问远端、产生费用或写入正式目录，请先确认执行计划。",
      });
      return true;
    }
    if (action.startsWith("production-")) {
      if (action === "production-prepare") {
        const status = reconcileWorkspace(match[0]);
        const ws = loadWorkspace(match[0]);
        const isCustomPrepare = Boolean(
          body.params?.story ||
          body.params?.customStoryPath ||
          ws.customStoryPath ||
          fs.existsSync(path.join(ws.paths.root, "custom-base-story.json"))
        );
        if (!status.tables.ready && !isCustomPrepare) {
          throw new Error("Story source tables are not ready; run environment setup first");
        }
        if (hasProduction(match[0])) {
          throw new Error("This production version is already prepared; create a new version to restart");
        }
      } else if (!hasProduction(match[0])) {
        throw new Error("Prepare the independent-track production first");
      }
    } else if (!new Set(["download-character", "sync"]).has(action)) {
      const prerequisiteStage = prerequisiteStageForJob(action, body.params ?? {});
      const stage = reconcileWorkspace(match[0]).stages.find(candidate => candidate.id === prerequisiteStage);
      const runnableStatuses = new Set(["tts-line-revise", "tts-line-skip"]).has(action)
        ? new Set(["ready", "completed"])
        : prerequisiteStage === "resources"
        ? new Set(["ready", "in-progress", "completed"])
        : new Set(["ready", "in-progress"]);
      if (!stage || !runnableStatuses.has(stage.status)) {
        throw new Error(
          `Stage ${prerequisiteStage} is ${stage?.status || "unavailable"}; finish its prerequisites first`,
        );
      }
    }
    const job = startJob(match[0], action, body.params ?? {});
    sendJson(response, 202, { job });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/resources\/([^/]+)$/u);
  if (match && request.method === "GET") {
    const workspace = loadWorkspace(match[0]);
    const state = reconcileWorkspace(workspace.id).resources;
    const item = state.items.find(candidate => candidate.speakerKr === match[1]);
    if (!item?.resourceReady) throw new Error(`Character resources are not ready for ${match[1]}`);
    const voiceDirectory = path.join(item.resourceDirectory, "语音");
    const selectionsPath = versionResourcePath(
      workspace.id, "reference-selections.json", { legacyFallback: true },
    );
    const selections = readJson(selectionsPath, {});
    const manualSelected = Array.isArray(selections[match[1]]) ? selections[match[1]] : [];
    const prepared = item.referenceManifest ? readJson(item.referenceManifest, null) : null;
    const automaticSelected = Array.isArray(prepared?.clips)
      ? prepared.clips.map(clip => String(clip.name))
      : [];
    const selected = manualSelected.length > 0 ? manualSelected : automaticSelected;
    const clips = fs.readdirSync(voiceDirectory)
      .filter(name => resourceAudioExtensions.has(path.extname(name).toLowerCase()))
      .sort((a, b) => a.localeCompare(b, "zh-CN"))
      .map(name => {
        const baseName = path.basename(name, path.extname(name));
        const textPath = path.join(voiceDirectory, `${baseName}.txt`);
        return {
          name: baseName,
          text: fs.existsSync(textPath) ? fs.readFileSync(textPath, "utf8").trim() : "",
          selected: selected.includes(baseName),
          audioUrl: `${pathname}?audio=${encodeURIComponent(name)}`,
        };
      });
    const audioName = parsedUrl.searchParams.get("audio");
    if (audioName) {
      const audioPath = assertInsideDirectory(voiceDirectory, path.join(voiceDirectory, audioName), "audio path");
      const extension = path.extname(audioName).toLowerCase();
      if (!resourceAudioExtensions.has(extension) || !fs.existsSync(audioPath)) {
        throw new Error("Audio clip does not exist");
      }
      response.statusCode = 200;
      response.setHeader("Content-Type", {
        ".flac": "audio/flac",
        ".m4a": "audio/mp4",
        ".mp3": "audio/mpeg",
        ".ogg": "audio/ogg",
        ".opus": "audio/ogg",
        ".wav": "audio/wav",
      }[extension] || "application/octet-stream");
      fs.createReadStream(audioPath).pipe(response);
      return true;
    }
    sendJson(response, 200, {
      item,
      clips,
      selected,
      selectionSource: manualSelected.length > 0 ? "manual" : "automatic",
    });
    return true;
  }
  if (match && request.method === "POST") {
    const workspace = loadWorkspace(match[0]);
    const body = await readBody(request);
    const selected = [...new Set((body.selected ?? []).map(value => String(value).trim()).filter(Boolean))];
    const state = reconcileWorkspace(workspace.id).resources;
    const item = state.items.find(candidate => candidate.speakerKr === match[1]);
    if (!item?.resourceReady) throw new Error(`Character resources are not ready for ${match[1]}`);
    const available = new Set(fs.readdirSync(path.join(item.resourceDirectory, "语音"))
      .filter(name => resourceAudioExtensions.has(path.extname(name).toLowerCase()))
      .map(name => path.basename(name, path.extname(name))));
    const invalid = selected.filter(name => !available.has(name));
    if (invalid.length) throw new Error(`Unknown clips: ${invalid.join(", ")}`);
    const selectionsPath = versionResourcePath(workspace.id, "reference-selections.json");
    const existingPath = versionResourcePath(
      workspace.id, "reference-selections.json", { legacyFallback: true },
    );
    writeJsonAtomic(selectionsPath, { ...readJson(existingPath, {}), [match[1]]: selected });
    sendJson(response, 200, { speakerKr: match[1], selected });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/jobs\/([^/]+)$/u);
  if (match && request.method === "GET") {
    sendJson(response, 200, { job: getJob(match[0], match[1]) });
    return true;
  }
  match = routeMatch(pathname, /^\/api\/workspaces\/([^/]+)\/jobs\/([^/]+)\/stop$/u);
  if (match && request.method === "POST") {
    stopJob(match[0], match[1]);
    sendJson(response, 202, {});
    return true;
  }
  return false;
}

const frontendDist = path.join(appRoot, ".local-files", "tmp", "create-story-workbench-ui");
const viewerResourceRoot = path.join(appRoot, "public", "resources");
await buildFrontend({
  root: workbenchRoot,
  configFile: path.join(workbenchRoot, "vite.config.mjs"),
  build: { outDir: frontendDist, emptyOutDir: true },
});

function serveFrontend(request, response, parsedUrl) {
  const requested = parsedUrl.pathname === "/" ? "index.html" : parsedUrl.pathname.slice(1);
  let filePath = assertInsideDirectory(frontendDist, path.join(frontendDist, requested), "frontend path");
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    filePath = path.join(frontendDist, "index.html");
  }
  const extension = path.extname(filePath);
  const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff2": "font/woff2",
  };
  response.statusCode = 200;
  response.setHeader("Content-Type", contentTypes[extension] || "application/octet-stream");
  fs.createReadStream(filePath).pipe(response);
}

function serveViewerResource(request, response, parsedUrl) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.statusCode = 405;
    response.end();
    return;
  }

  const relativePath = decodeURIComponent(parsedUrl.pathname.slice("/resources/".length));
  const filePath = assertInsideDirectory(
    viewerResourceRoot,
    path.join(viewerResourceRoot, relativePath),
    "viewer resource path",
  );
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    response.statusCode = 404;
    response.end();
    return;
  }

  const contentTypes = {
    ".atlas": "text/plain; charset=utf-8",
    ".png": "image/png",
    ".skel": "application/octet-stream",
  };
  response.statusCode = 200;
  response.setHeader("Content-Type", contentTypes[path.extname(filePath)] || "application/octet-stream");
  response.setHeader("Content-Length", fs.statSync(filePath).size);
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  fs.createReadStream(filePath).pipe(response);
}

function serveCustomAsset(request, response, parsedUrl) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.statusCode = 405;
    response.end();
    return;
  }
  const relPath = decodeURIComponent(parsedUrl.pathname.slice("/custom-assets/".length));
  const preferredWorkspaceId = String(parsedUrl.searchParams.get("workspaceId") || "").trim();
  const filePath = resolveCustomAssetFileGlobal(relPath, preferredWorkspaceId);
  if (!filePath) {
    response.statusCode = 404;
    response.end();
    return;
  }
  serveMedia(request, response, filePath, customAssetContentType(filePath));
}

const server = http.createServer(async (request, response) => {
  try {
    const parsedUrl = new URL(request.url, `http://${host}:${port}`);
    if (parsedUrl.pathname.startsWith("/api/")) {
      const handled = await withVoiceOutput(parsedUrl.searchParams.get("voiceOutput"), () => handleApi(request, response, parsedUrl));
      if (!handled) sendJson(response, 404, { error: "not-found" });
      return;
    }
    if (parsedUrl.pathname.startsWith("/custom-assets/")) {
      serveCustomAsset(request, response, parsedUrl);
      return;
    }
    if (parsedUrl.pathname.startsWith("/resources/")) {
      serveViewerResource(request, response, parsedUrl);
      return;
    }
    serveFrontend(request, response, parsedUrl);
  } catch (error) {
    console.error(error.stack || error.message);
    sendJson(response, 400, { error: "request-failed", message: error.message });
  }
});

server.listen(port, host, () => {
  console.log(`Story Production Workbench: http://${host}:${port}`);
  console.log(`Listening on ${host}:${port}`);
});
