import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { localFilesRoot, nowIso, readJson, safeSegment, writeJsonAtomic } from "./utils.mjs";
import { activateVersion, loadWorkspace } from "./workspaces.mjs";
import { forceStopTask, taskCanStop } from "./task-stop.mjs";

const runnerPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "stage-runner.mjs");
const activeJobs = new Map();

function jobDirectory(workspace, jobId) {
  return path.join(workspace.paths.jobs, jobId);
}

function jobPayloadPath(workspace, jobId) {
  return path.join(jobDirectory(workspace, jobId), "job.json");
}

function readJob(workspace, jobId) {
  let payload;
  try {
    payload = readJson(jobPayloadPath(workspace, jobId));
  } catch (error) {
    if (!error.message.startsWith("Cannot parse JSON ")) throw error;
    // Preserve damaged history on disk while allowing other tasks to proceed.
    const logPath = path.join(jobDirectory(workspace, jobId), "log.txt");
    return {
      schemaVersion: 1,
      id: jobId,
      workspaceId: workspace.id,
      action: jobId.slice(jobId.indexOf("-") + 1),
      status: "interrupted",
      corrupt: true,
      createdAt: fs.statSync(jobPayloadPath(workspace, jobId)).mtime.toISOString(),
      params: {},
      result: null,
      error: error.message,
      log: `${fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : ""}\n任务状态文件损坏，原文件已保留。${error.message}`,
    };
  }
  const child = activeJobs.get(`${workspace.id}/${jobId}`);
  if (payload.status === "running" && !child) {
    let alive = false;
    try { process.kill(payload.pid, 0); alive = true; } catch {}
    if (!alive) {
      const batch = payload.batchId && readJson(path.join(localFilesRoot, "create-story", "_batches",
        safeSegment(payload.batchId, "batch id"), "batch.json"), {});
      const stopped = batch?.status === "stopped" || (batch?.stopRequestedAt && batch.pid === payload.pid);
      payload = { ...payload, status: stopped ? "stopped" : "interrupted", finishedAt: nowIso() };
      writeJsonAtomic(jobPayloadPath(workspace, jobId), payload);
    }
  }
  const logPath = path.join(jobDirectory(workspace, jobId), "log.txt");
  return {
    ...payload,
    canStop: taskCanStop(child),
    stopping: Boolean(child?.stopRequested),
    params: readJson(path.join(jobDirectory(workspace, jobId), "params.json"), {}),
    log: fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "",
    result: readJson(path.join(jobDirectory(workspace, jobId), "stage-result.json"), null),
  };
}

export function listJobs(workspaceId) {
  const workspace = loadWorkspace(workspaceId);
  if (!fs.existsSync(workspace.paths.jobs)) return [];
  return fs.readdirSync(workspace.paths.jobs, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(jobPayloadPath(workspace, entry.name)))
    .map(entry => readJob(workspace, entry.name))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function listRunningJobs(workspaceId) {
  const workspace = loadWorkspace(workspaceId);
  if (!fs.existsSync(workspace.paths.jobs)) return [];
  return fs.readdirSync(workspace.paths.jobs, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(jobPayloadPath(workspace, entry.name)))
    .map(entry => readJob(workspace, entry.name))
    .filter(job => job.status === "running")
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function getJob(workspaceId, jobId) {
  return readJob(loadWorkspace(workspaceId), jobId);
}

export function stopJob(workspaceId, jobId) {
  forceStopTask(activeJobs.get(`${workspaceId}/${jobId}`));
}

export function startJob(workspaceId, action, params = {}) {
  const workspace = loadWorkspace(workspaceId);
  const running = listJobs(workspace.id).find(job => job.status === "running");
  if (running) throw new Error(`Job ${running.id} is already running for this workspace`);
  const jobId = `${Date.now()}-${action}`;
  const directory = jobDirectory(workspace, jobId);
  fs.mkdirSync(directory, { recursive: true });
  const paramsPath = path.join(directory, "params.json");
  writeJsonAtomic(paramsPath, params);
  const payload = {
    schemaVersion: 1,
    id: jobId,
    workspaceId: workspace.id,
    versionId: workspace.activeVersionId,
    action,
    status: "running",
    createdAt: nowIso(),
    startedAt: nowIso(),
    finishedAt: null,
    exitCode: null,
    pid: null,
  };
  writeJsonAtomic(jobPayloadPath(workspace, jobId), payload);
  const logStream = fs.createWriteStream(path.join(directory, "log.txt"), { flags: "a" });
  const child = spawn(process.execPath, [runnerPath, workspace.id, action, paramsPath, directory], {
    cwd: workspace.paths.root,
    env: process.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  payload.pid = child.pid;
  writeJsonAtomic(jobPayloadPath(workspace, jobId), payload);
  child.stdout.pipe(logStream, { end: false });
  child.stderr.pipe(logStream, { end: false });
  child.on("error", error => logStream.write(`${error.message}\n`));
  activeJobs.set(`${workspace.id}/${jobId}`, child);
  child.on("close", exitCode => {
    if (child.stopRequested) {
      logStream.write("\n[工作台] 任务已强制停止。\n");
      // An interrupted reimport may have switched to a partially migrated version.
      try {
        if (action === "production-cn-reimport" && params.sourceVersionId &&
            !fs.existsSync(path.join(directory, "stage-result.json")) &&
            loadWorkspace(workspace.id).activeVersionId === payload.versionId) {
          activateVersion(workspace.id, params.sourceVersionId);
        }
      } catch (error) { logStream.write(`[工作台] 恢复字幕换源前的版本失败：${error.message}\n`); }
    }
    const latest = readJson(jobPayloadPath(workspace, jobId));
    writeJsonAtomic(jobPayloadPath(workspace, jobId), {
      ...latest,
      status: child.stopRequested ? "stopped" : exitCode === 0 ? "completed" : "failed",
      exitCode,
      finishedAt: nowIso(),
    });
    logStream.end();
    activeJobs.delete(`${workspace.id}/${jobId}`);
  });
  return readJob(workspace, jobId);
}
