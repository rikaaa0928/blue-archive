import { spawnSync } from "node:child_process";
import { defaultSpeakerResolution } from "../../create-story/collective-speaker-inference.mjs";
import { mutateBatch } from "./lib/batch-state.mjs";
import { batchChapterIdentity, chapterSourceInfo, describeBatchSource } from "./lib/batch-sources.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { listJobs } from "./lib/jobs.mjs";
import {
  approveCn,
  approveVoiceScript,
  buildProductionStory,
  getProduction,
  configureVoiceOutputs,
  hasProduction,
  updateSpeakerResolution,
} from "./lib/production.mjs";
import { reconcileWorkspace } from "./lib/reconcile.mjs";
import { localFilesRoot, nowIso, readJson, writeJsonAtomic } from "./lib/utils.mjs";
import { ensureWorkspace } from "./lib/workspaces.mjs";

const runnerPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "stage-runner.mjs");
export function nextBatchStep(state, production = null, mode = "review") {
  if (!state.tables.ready) return { gate: "tables", label: "原始表未就绪" };
  if (!production) return { action: "production-prepare" };
  if (!production.cn.ready && production.cn.generationCount === 0) {
    return { action: "production-cn-generate" };
  }
  if (mode === "complete" && !production.cn.ready) {
    return { action: "production-cn-approve" };
  }
  if (production.voice.speakers.scannedAt === null) return { action: "production-speaker-scan" };
  if (mode === "complete" && !production.voice.speakers.ready) {
    return { action: "production-speakers-default-npc" };
  }
  if (!production.voice.script.ready && production.voice.script.generationCount === 0) {
    return { action: "production-voice-script-generate" };
  }
  if (mode === "complete" && !production.voice.script.ready) {
    return { action: "production-voice-script-approve" };
  }
  const pending = [];
  if (!production.cn.ready) pending.push("简中整体审查");
  if (!production.voice.speakers.ready) {
    pending.push(`${production.voice.speakers.unresolvedCount} 个说话人例外`);
  }
  if (!production.voice.script.ready) pending.push("配音稿整体审查");
  if (pending.length) {
    return { gate: "production-human", label: `等待${pending.join("、")}` };
  }
  if (mode !== "complete") {
    return { gate: "production-prerequisites-complete", label: "两条线路前置任务已完成" };
  }
  if (!production.voice.references.ready) return { action: "production-reference-prepare" };
  if (!(production.voice.tts.allReady ?? production.voice.tts.voiceStoryReady)) return { action: "production-tts" };
  if (!(production.assembly.allCurrent ?? production.assembly.current)) return { action: "production-assemble" };
  if (production.assembly.inspection.errors.length) {
    return {
      gate: "production-structure-error",
      label: `结构检查失败：${production.assembly.inspection.errors.join("；")}`,
    };
  }
  const anonymousNpcs = (production.voice.speakers.items ?? []).filter(item =>
    item.resolution?.type === "npc" &&
    String(item.sourceSpeaker ?? "").normalize("NFKC").replace(/\s/gu, "") === "???");
  if (anonymousNpcs.length) {
    return {
      gate: "production-anonymous-npc-recording",
      label: `${anonymousNpcs.length} 处问号 NPC 尚未确认身份；配音已生成上传，跳过自动录制，等待人工处理`,
    };
  }
  if (!(production.recording.allCurrent ?? production.recording.current)) return { action: "production-record" };
  return { gate: "production-recording-complete", label: "录制与完整性验收已完成" };
}

function updateBatch(batchPath, transform) {
  mutateBatch(batchPath, transform);
}

export function claimBatchChapter(batchPath, storyId) {
  return mutateBatch(batchPath, batch => ({ ...batch, items: batch.items.map(item => {
    if (item.storyId !== storyId) return item;
    const description = describeBatchSource(batch, item);
    return { ...item, status: "running", error: null, startedAt: item.startedAt || nowIso(), sourceMode: description.effectiveSourceMode };
  }) }));
}

export function batchActionParams(action, params = {}) {
  return action === "production-prepare" ? { sourceMode: params.sourceMode || "auto" } :
    action === "production-cn-generate" ? params.llm ?? {} :
    action === "production-voice-script-generate" ? params.voiceDraft ?? {} :
    action === "production-reference-prepare" ? { npcAnalysisModel: params.voiceDraft?.model } :
    action === "production-tts" ? params.tts ?? {} :
    action === "production-record" ? { subtitle: "cn", ...(params.recording ?? {}) } : {};
}

function updateItem(batchPath, storyId, patch) {
  updateBatch(batchPath, batch => ({
    ...batch,
    items: batch.items.map(item => item.storyId === storyId ? { ...item, ...patch } : item),
  }));
}

function runAction(workspace, action, params, batchDirectory) {
  const jobId = `${Date.now()}-batch-${action}`;
  const directory = path.join(workspace.paths.jobs, jobId);
  fs.mkdirSync(directory, { recursive: true });
  const actionParams = batchActionParams(action, params);
  const paramsPath = path.join(directory, "params.json");
  writeJsonAtomic(paramsPath, actionParams);
  const jobPath = path.join(directory, "job.json");
  const payload = {
    schemaVersion: 1,
    id: jobId,
    workspaceId: workspace.id,
    versionId: workspace.activeVersionId,
    action,
    source: "series-batch",
    batchId: path.basename(batchDirectory),
    status: "running",
    createdAt: nowIso(),
    startedAt: nowIso(),
    finishedAt: null,
    exitCode: null,
    pid: process.pid,
  };
  writeJsonAtomic(jobPath, payload);
  const logPath = path.join(directory, "log.txt");
  const logFd = fs.openSync(logPath, "a");
  const result = spawnSync(
    process.execPath,
    [runnerPath, workspace.id, action, paramsPath, directory],
    { cwd: batchDirectory, env: process.env, stdio: ["ignore", logFd, logFd] },
  );
  fs.closeSync(logFd);
  const exitCode = result.status ?? 1;
  writeJsonAtomic(jobPath, {
    ...payload,
    status: exitCode === 0 ? "completed" : "failed",
    exitCode,
    finishedAt: nowIso(),
  });
  if (result.error) throw result.error;
  if (exitCode !== 0) throw new Error(`${action} failed; see ${logPath}`);
}

export function runInlineAction(workspace, action) {
  if (action === "production-cn-approve") {
    approveCn(workspace.id, "", "批处理自动采用最新 LLM 结果");
    return true;
  }
  if (action === "production-speakers-default-npc") {
    const production = getProduction(workspace.id, { includeStory: false, includeHistory: false });
    for (const item of production.voice.speakers.items.filter(item => item.requiresHuman && !item.resolution)) {
      const resolution = defaultSpeakerResolution(item);
      if (!resolution) continue;
      updateSpeakerResolution(workspace.id, item.stableKey, resolution, resolution.type === "collective"
        ? "批处理默认选择：采用高置信度团队成员推理" : "批处理按默认 NPC 处理未知身份");
    }
    return true;
  }
  if (action === "production-voice-script-approve") {
    approveVoiceScript(workspace.id, "", "批处理自动采用最新 LLM 结果");
    return true;
  }
  if (action === "production-assemble") {
    buildProductionStory(workspace.id);
    return true;
  }
  return false;
}

async function main() {
  const batchId = process.argv[2];
  const batchDirectory = path.join(localFilesRoot, "create-story", "_batches", batchId);
  const batchPath = path.join(batchDirectory, "batch.json");
  const batch = readJson(batchPath);
  for (const item of batch.items) {
    const workspace = ensureWorkspace({
      type: batch.series.type,
      storyId: item.storyId,
      directoryId: item.directoryId || "",
    });
    try {
      const running = listJobs(workspace.id).find(job => job.status === "running" && job.pid !== process.pid);
      if (running) throw new Error(`已有任务正在运行：${running.action}`);
      const claimed = claimBatchChapter(batchPath, item.storyId);
      const currentItem = claimed.items.find(entry => entry.storyId === item.storyId);
      const params = { ...claimed.params, sourceMode: currentItem.sourceMode };
      console.log(`[${item.order}] ${item.storyId}: source ${currentItem.sourceMode}`);
      for (;;) {
        if (hasProduction(workspace.id) && (params.tts?.ttsProviders || params.tts?.ttsProvider)) {
          configureVoiceOutputs(workspace.id, { providers: params.tts.ttsProviders || [params.tts.ttsProvider] });
        }
        const step = nextBatchStep(
          reconcileWorkspace(workspace.id),
          hasProduction(workspace.id)
            ? getProduction(workspace.id, { includeStory: false, includeHistory: false })
            : null,
          batch.mode ?? "review",
        );
        if (!step.action) {
          updateItem(batchPath, item.storyId, {
            status: step.gate === "production-recording-complete" ? "completed" : "waiting",
            gate: step.gate,
            gateLabel: step.label,
          });
          console.log(`[${item.order}] ${item.storyId}: ${step.label}`);
          break;
        }
        console.log(`[${item.order}] ${item.storyId}: start ${step.action}`);
        updateItem(batchPath, item.storyId, { lastAction: step.action, gate: null });
        if (!runInlineAction(workspace, step.action)) {
          runAction(workspace, step.action, params, batchDirectory);
          if (step.action === "production-prepare") {
            updateItem(batchPath, item.storyId, { sourceMode: chapterSourceInfo(batchChapterIdentity(claimed, item)).sourceMode });
          }
        }
        console.log(`[${item.order}] ${item.storyId}: complete ${step.action}`);
      }
    } catch (error) {
      updateItem(batchPath, item.storyId, {
        status: "failed",
        error: error.message,
      });
      console.error(`[${item.order}] ${item.storyId}: ${error.stack || error.message}`);
    }
  }
  if (readJson(batchPath).items.some(item => item.status === "failed")) {
    process.exitCode = 2;
  }
}

const isDirectRun = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  main().catch(error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}
