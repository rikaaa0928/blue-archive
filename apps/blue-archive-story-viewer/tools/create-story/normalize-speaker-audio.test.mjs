import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeSpeakerAudio, speakerGainDb } from "./normalize-speaker-audio.mjs";

test("speaker gain targets integrated loudness while preserving peak headroom", () => {
  assert.equal(speakerGainDb(-25, -15), 9);
  assert.equal(speakerGainDb(-25, -4), 2);
  assert.equal(speakerGainDb(-12, -1), -4);
  assert.equal(speakerGainDb(-Infinity, -Infinity), 0);
});

const hasFfmpeg = childProcess.spawnSync("ffmpeg", ["-version"]).status === 0;
test("real audio keeps sentence dynamics, balances speakers, and safely reruns after partial regeneration", {
  skip: !hasFfmpeg,
}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ba-speaker-test-"));
  try {
    const make = (name, speaker, gain) => {
      const audioPath = path.join(root, `${name}.mp3`);
      childProcess.execFileSync("ffmpeg", [
        "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=600:duration=1",
        "-af", `volume=${gain}dB`, "-c:a", "libmp3lame", "-b:a", "192k", audioPath,
      ]);
      return { audioPath, taskId: name, speaker, status: "COMPLETED" };
    };
    const loudness = task => {
      const result = childProcess.spawnSync("ffmpeg", [
        "-hide_banner", "-nostats", "-i", task.audioPath,
        "-af", "loudnorm=print_format=json", "-f", "null", "-",
      ], { encoding: "utf8" });
      return Number(JSON.parse(result.stderr.match(/\{[^{}]*"input_i"[^{}]*\}/s)[0]).input_i);
    };
    const quiet = make("quiet", "A", -15);
    const strong = make("strong", "A", -9);
    const other = make("other", "B", 0);
    const collectiveMember = make("member", "A", -12);
    const collective = { kind: "collective", members: { A: collectiveMember } };
    const tasks = [quiet, strong, other, collective];
    const difference = loudness(strong) - loudness(quiet);
    normalizeSpeakerAudio(tasks);
    assert.equal(quiet.speakerNormalization.gainDb, strong.speakerNormalization.gainDb);
    assert.equal(quiet.speakerNormalization.gainDb, collectiveMember.speakerNormalization.gainDb);
    assert.ok(Math.abs(loudness(strong) - loudness(quiet) - difference) < 0.2);
    assert.ok(Math.abs(loudness(other) + 16) < 0.3);
    assert.ok(Math.abs(quiet.speakerNormalization.integratedLufs + quiet.speakerNormalization.gainDb + 16) < 0.1);
    const bytes = fs.readFileSync(quiet.audioPath);
    quiet.needsPublish = false;
    normalizeSpeakerAudio(tasks);
    assert.deepEqual(fs.readFileSync(quiet.audioPath), bytes);
    assert.equal(quiet.needsPublish, false);
    const source = fs.readFileSync(quiet.speakerNormalization.sourcePath);
    const previousInputs = quiet.speakerNormalization.inputsHash;
    const replacement = make("replacement", "A", -1);
    tasks[1] = replacement;
    normalizeSpeakerAudio(tasks);
    assert.notEqual(quiet.speakerNormalization.inputsHash, previousInputs);
    assert.deepEqual(fs.readFileSync(quiet.speakerNormalization.sourcePath), source);
    assert.equal(quiet.speakerNormalization.gainDb, replacement.speakerNormalization.gainDb);
    assert.equal(quiet.needsPublish, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
