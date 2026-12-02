import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { coverBatchLifecycle, writeCoverRunnerState } from "./cover-batch-lifecycle.mjs";
import { readJson, writeJsonAtomic } from "./utils.mjs";
import { localFilesRoot } from "./utils.mjs";
import { getCoverBatch, listRunningCoverBatches } from "./cover-batches.mjs";

test("batch API lists a live runner even when chapter progress says queued", t => {
  const id = `test-cover-lifecycle-${process.pid}-${Date.now()}`;
  const directory = path.join(localFilesRoot, "create-story", "_cover-batches", id);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeJsonAtomic(path.join(directory, "batch.json"), { id, status: "queued", pid: null, items: [] });
  writeCoverRunnerState(directory, "running");
  assert.equal(getCoverBatch(id).status, "running");
  assert.ok(listRunningCoverBatches().some(batch => batch.id === id));
  writeCoverRunnerState(directory, "completed", { exitCode: 0 });
  assert.equal(getCoverBatch(id).status, "completed");
  assert.ok(!listRunningCoverBatches().some(batch => batch.id === id));
});

test("a stopped runner becomes interrupted with a stable finish time", t => {
  const id = `test-cover-dead-${process.pid}-${Date.now()}`;
  const directory = path.join(localFilesRoot, "create-story", "_cover-batches", id);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeJsonAtomic(path.join(directory, "batch.json"), { id, status: "queued", pid: null, items: [] });
  writeJsonAtomic(path.join(directory, "runner.json"), { status: "running", pid: 2147483647, startedAt: "2026-10-28T00:00:00Z", finishedAt: null });
  const first = getCoverBatch(id);
  assert.equal(first.status, "interrupted");
  assert.equal(getCoverBatch(id).finishedAt, first.finishedAt);
  assert.ok(!listRunningCoverBatches().some(batch => batch.id === id));
});

test("a stale queued progress snapshot cannot hide a running child or its final result", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-cover-lifecycle-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "batch.json");
  const queued = { id: "test", status: "queued", pid: null, items: [{ storyId: "1", status: "queued" }] };
  writeJsonAtomic(file, queued);
  const module = new URL("./cover-batch-lifecycle.mjs", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { writeCoverRunnerState } from ${JSON.stringify(module)};
    writeCoverRunnerState(process.argv[1], 'running');
  `, directory], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  writeJsonAtomic(file, { ...queued, items: [{ storyId: "1", status: "running" }] });
  const running = coverBatchLifecycle(readJson(file), directory);
  assert.equal(running.status, "running");
  assert.ok(running.pid > 0);
  assert.equal(running.items[0].status, "running");
  const stopped = { ...running, status: "stopped", pid: null };
  assert.deepEqual(coverBatchLifecycle(stopped, directory), stopped);
  writeCoverRunnerState(directory, "failed", { exitCode: 2 });
  writeJsonAtomic(file, queued);
  const finished = coverBatchLifecycle(readJson(file), directory);
  assert.equal(finished.status, "failed");
  assert.equal(finished.exitCode, 2);
  assert.equal(finished.pid, null);
  assert.ok(finished.finishedAt);
  assert.equal(finished.startedAt, running.startedAt);
});

test("legacy batches remain visible while their tracked child is active", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-cover-legacy-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const queued = { status: "queued", pid: null };
  assert.deepEqual(coverBatchLifecycle(queued, directory, process.pid), { status: "running", pid: process.pid });
  assert.deepEqual(coverBatchLifecycle(queued, directory), queued);
});
