import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";

import { getJob, listJobs, listRunningJobs, startJob, stopJob } from "./jobs.mjs";
import { ensureWorkspace } from "./workspaces.mjs";
import { workspaceDirectory, writeJsonAtomic } from "./utils.mjs";

test("damaged historical jobs remain visible without blocking healthy jobs", t => {
  const identity = { type: "other", storyId: `99999998${process.pid}` };
  const root = workspaceDirectory(identity);
  assert.equal(fs.existsSync(root), false);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = ensureWorkspace(identity);

  for (const [id, content] of [["1-production-record", ""], ["2-production-tts", '{"status":']]) {
    const directory = path.join(workspace.paths.jobs, id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "job.json"), content);
    fs.writeFileSync(path.join(directory, "params.json"), "");
    fs.writeFileSync(path.join(directory, "log.txt"), "original log");
    const job = getJob(workspace.id, id);
    assert.equal(job.status, "interrupted");
    assert.equal(job.corrupt, true);
    assert.match(job.log, /original log/);
    assert.match(job.error, /Cannot parse JSON/);
    assert.equal(fs.readFileSync(path.join(directory, "job.json"), "utf8"), content);
  }

  const id = "3-production-record";
  writeJsonAtomic(path.join(workspace.paths.jobs, id, "job.json"), {
    id, workspaceId: workspace.id, action: "production-record",
    status: "running", pid: process.pid, createdAt: new Date().toISOString(),
  });
  assert.equal(listJobs(workspace.id).length, 3);
  assert.deepEqual(listRunningJobs(workspace.id).map(job => job.id), [id]);
});

test("stopping an owned job persists its terminal state and releases its workspace", async t => {
  const identity = { type: "other", storyId: `99999997${process.pid}` };
  const root = workspaceDirectory(identity);
  assert.equal(fs.existsSync(root), false);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = ensureWorkspace(identity);
  const job = startJob(workspace.id, "test-stop");
  assert.equal(job.canStop, true);
  assert.throws(() => stopJob(workspace.id, "unknown-job"), /不由当前工作台管理/u);
  stopJob(workspace.id, job.id);
  assert.equal(getJob(workspace.id, job.id).stopping, true);
  for (let i = 0; i < 100 && listRunningJobs(workspace.id).length; i++) await setTimeout(25);
  const stopped = getJob(workspace.id, job.id);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.canStop, false);
  assert.ok(stopped.finishedAt);
  assert.deepEqual(listRunningJobs(workspace.id), []);
});
