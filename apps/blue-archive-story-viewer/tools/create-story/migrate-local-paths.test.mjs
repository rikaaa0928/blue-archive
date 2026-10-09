import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { planLocalPathMigration } from "./migrate-local-paths.mjs";
import { parseLocalJson, storyAppRoot } from "./local-paths.mjs";

test("migration preflight preserves synthesis and manual decisions and is idempotent", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-path-migration-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "tts/manifest.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const original = JSON.stringify({
    tasks: { 1: { audioPath: "/old/apps/blue-archive-story-viewer/.local-files/tts/main/1/lines/0001.mp3", taskId: "paid-id", downloadedTaskId: "paid-id", generatedText: "keep text", audioFingerprint: "keep-hash" } },
    referenceSelections: { speaker: ["manually selected clip"] },
    branchDecisions: { 12: 3 },
  });
  fs.writeFileSync(file, original);
  const changes = planLocalPathMigration(directory);
  assert.equal(changes.length, 1);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  const loaded = parseLocalJson(changes[0].encoded);
  assert.equal(loaded.tasks[1].audioPath, path.join(storyAppRoot, ".local-files/tts/main/1/lines/0001.mp3"));
  const expected = JSON.parse(original);
  expected.tasks[1].audioPath = loaded.tasks[1].audioPath;
  assert.deepEqual(loaded, expected);
  fs.writeFileSync(file, changes[0].encoded);
  assert.deepEqual(planLocalPathMigration(directory), []);
});
