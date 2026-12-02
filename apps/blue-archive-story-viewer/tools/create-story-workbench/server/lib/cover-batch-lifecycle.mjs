import path from "node:path";
import { readJson, writeJsonAtomic, nowIso } from "./utils.mjs";

// Only the runner writes this file. Chapter progress and parent callbacks can
// therefore never replace lifecycle state with an older batch.json snapshot.
export function writeCoverRunnerState(directory, status, extra = {}) {
  const file = path.join(directory, "runner.json");
  const previous = readJson(file, {});
  writeJsonAtomic(file, {
    ...previous,
    status,
    pid: status === "running" ? process.pid : null,
    startedAt: previous.startedAt || nowIso(),
    finishedAt: status === "running" ? null : nowIso(),
    ...extra,
  });
}

export function coverBatchLifecycle(batch, directory, activePid) {
  if (batch.status === "stopped") return batch;
  const state = readJson(path.join(directory, "runner.json"), null);
  if (state?.status === "running" && batch.status === "interrupted" &&
      batch.startedAt === state.startedAt) return batch;
  if (state) return { ...batch, ...state };
  // Recover legacy batches in this server even if progress rewrote their state.
  return activePid ? { ...batch, status: "running", pid: activePid } : batch;
}
