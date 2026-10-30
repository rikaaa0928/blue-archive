import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readVoiceVolumes, saveVoiceVolume } from "./voice-volume.mjs";

test("per-video speaker and line adjustments add to automatic gain, survive regeneration, and stay isolated", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ba-volume-controls-"));
  try {
    const paths = { root: path.join(root, "video-a-gufo") };
    const task = { index: 5, speaker: "A", characterName: "角色A", playbackGainDb: -3 };
    const manifest = { tasks: { 5: task, 6: { ...task, index: 6 } } };
    const before = structuredClone(manifest);
    assert.equal(readVoiceVolumes(paths, manifest).digest, null);
    saveVoiceVolume(paths, manifest, { scope: "speaker", speakerKey: "A", gainDb: 2 });
    saveVoiceVolume(paths, manifest, { scope: "line", index: 5, gainDb: 1.5 });
    let state = readVoiceVolumes(paths, manifest);
    assert.equal(state.gain(task).gainDb, 0.5);
    assert.equal(state.gain(manifest.tasks[6]).gainDb, -1);
    assert.deepEqual(manifest, before); // No synthesis, publication flags or bytes touched.
    assert.equal(state.gain({ ...task, taskId: "regenerated", playbackGainDb: -1 }).gainDb, 2.5);
    assert.equal(readVoiceVolumes({ root: path.join(root, "video-a-zerotts") }, manifest).gain(task).gainDb, -3);
    assert.equal(readVoiceVolumes({ root: path.join(root, "video-b-gufo") }, manifest).gain(task).gainDb, -3);
    saveVoiceVolume(paths, manifest, { scope: "speaker", speakerKey: "A", gainDb: 0 });
    saveVoiceVolume(paths, manifest, { scope: "line", index: 5, gainDb: 0 });
    assert.equal(readVoiceVolumes(paths, manifest).digest, null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("legacy baked audio does not receive the automatic gain twice; invalid updates do not overwrite settings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ba-volume-legacy-"));
  try {
    const paths = { root };
    const task = { index: 0, speaker: "A", speakerNormalization: { gainDb: -5 } };
    const manifest = { tasks: { 0: task } };
    saveVoiceVolume(paths, manifest, { scope: "speaker", speakerKey: "A", gainDb: 2 });
    const gain = readVoiceVolumes(paths, manifest).gain(task);
    assert.equal(gain.gainDb, 2);
    assert.equal(gain.bakedGainDb, -5);
    for (const patch of [
      { scope: "line", index: 999, gainDb: 1 },
      { scope: "speaker", speakerKey: "missing", gainDb: 1 },
      ...[NaN, Infinity, "2", 25, -25].map(gainDb => ({ scope: "speaker", speakerKey: "A", gainDb })),
    ]) assert.throws(() => saveVoiceVolume(paths, manifest, patch));
    assert.equal(readVoiceVolumes(paths, manifest).gain(task).gainDb, 2);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("collective casts have their own overall control without altering member mixing gains", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ba-volume-collective-"));
  try {
    const task = { index: 0, kind: "collective", memberOrder: ["B", "A"], members: { A: { characterName: "甲", playbackGainDb: 3 }, B: { characterName: "乙", playbackGainDb: -2 } }, playbackGainDb: 0 };
    const manifest = { tasks: { 0: task } };
    const speaker = readVoiceVolumes({ root }, manifest).speakers[0];
    assert.equal(speaker.name, "合声：甲、乙");
    saveVoiceVolume({ root }, manifest, { scope: "speaker", speakerKey: speaker.key, gainDb: -1 });
    assert.equal(readVoiceVolumes({ root }, manifest).gain(task).gainDb, -1);
    assert.equal(task.members.A.playbackGainDb, 3);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test("speaker summary uses an available measured line and distinguishes pending from a measured zero", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ba-volume-pending-"));
  try {
    const manifest = {tasks: {
      0: {index: 0, speaker: "A", status: "PENDING"},
      1: {index: 1, speaker: "A", playbackGainDb: -3},
      2: {index: 2, speaker: "B", status: "FAILED"},
      3: {index: 3, speaker: "C", playbackGainDb: 0},
    }};
    const speakers = readVoiceVolumes({root}, manifest).speakers;
    assert.equal(speakers.find(x => x.key === "A").automaticGainDb, -3);
    assert.equal(speakers.find(x => x.key === "B").calculated, false);
    assert.equal(speakers.find(x => x.key === "C").calculated, true);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
