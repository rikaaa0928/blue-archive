import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const version = "speaker-playback-gain-v2";
const hashFile = file => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// One fixed gain for the whole speaker, capped by the loudest true peak.
export function speakerGainDb(integrated, peak) {
  if (!Number.isFinite(integrated) || !Number.isFinite(peak)) return 0;
  return Math.min(-16 - integrated, -2 - peak);
}

export function normalizeSpeakerAudio(tasks, { save = () => {} } = {}) {
  const groups = new Map();
  for (const task of tasks.flatMap(task => task.kind === "collective"
    ? Object.values(task.members || {}) : [task])) {
    if (task.status !== "COMPLETED" || !task.audioPath || !fs.existsSync(task.audioPath)) continue;
    const sourceId = `${task.downloadedTaskId || task.taskId}:${task.audioEffectVersion || ""}:${task.audioSourceRevision || ""}`;
    let state = task.speakerNormalization;
    if (state?.sourceId !== sourceId || !fs.existsSync(state.sourcePath)) {
      const sourcePath = `${task.audioPath}.${crypto.createHash("sha256").update(sourceId).digest("hex").slice(0, 16)}.source.mp3`;
      // The source survives interrupted runs and is never overwritten by a gain pass.
      if (!fs.existsSync(sourcePath)) fs.copyFileSync(task.audioPath, sourcePath);
      state = task.speakerNormalization = { sourceId, sourcePath, sourceHash: hashFile(sourcePath) };
      save();
    }
    // Migrate legacy baked gain once, preserving the exact source bytes.
    if (hashFile(task.audioPath) !== state.sourceHash) {
      const temporary = `${task.audioPath}.source.part.mp3`;
      try {
        fs.copyFileSync(state.sourcePath, temporary);
        fs.renameSync(temporary, task.audioPath);
      } finally { fs.rmSync(temporary, { force: true }); }
      task.needsPublish = true;
      save();
    }
    const group = groups.get(task.speaker) || [];
    group.push(task);
    groups.set(task.speaker, group);
  }
  for (const [speaker, group] of groups) {
    const inputsHash = crypto.createHash("sha256").update(JSON.stringify({
      version, sources: group.map(task => task.speakerNormalization.sourceHash),
    })).digest("hex");
    if (group.every(task => task.speakerNormalization.inputsHash === inputsHash &&
      task.playbackGainDb === task.speakerNormalization.gainDb &&
      task.speakerNormalization.outputHash === hashFile(task.audioPath))) continue;
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-speaker-volume-"));
    try {
      const list = path.join(directory, "inputs.txt");
      fs.writeFileSync(list, group.map(task =>
        `file '${path.resolve(task.speakerNormalization.sourcePath).replaceAll("'", "'\\''")}'`,
      ).join("\n"));
      // loudnorm is used only to measure the concatenated character corpus.
      const result = childProcess.spawnSync("ffmpeg", [
        "-hide_banner", "-nostats", "-f", "concat", "-safe", "0", "-i", list,
        "-af", "loudnorm=I=-16:TP=-2:LRA=11:print_format=json", "-f", "null", "-",
      ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(`Speaker loudness measurement failed: ${result.stderr}`);
      const measurement = JSON.parse(result.stderr.match(/\{[^{}]*"input_i"[^{}]*\}/s)?.[0] || "null");
      if (!measurement) throw new Error(`Missing loudness measurement for ${speaker}`);
      const gainDb = speakerGainDb(Number(measurement.input_i), Number(measurement.input_tp));
      for (const task of group) {
        Object.assign(task.speakerNormalization, {
          version, inputsHash, gainDb, integratedLufs: Number(measurement.input_i),
          truePeakDb: Number(measurement.input_tp), outputHash: hashFile(task.audioPath),
        });
        task.playbackGainDb = gainDb;
        save();
      }
      console.log(`Speaker volume ${speaker}: ${measurement.input_i} LUFS, gain ${gainDb.toFixed(2)} dB (${group.length} clips)`);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
}
