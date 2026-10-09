import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { parseLocalJson, serializeLocalJson, storyAppRoot, scenarioSchemaPath } from "./local-paths.mjs";

test("moved project reads the same audio, manual choices and publication identity", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-portable-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const movedApp = path.join(fs.realpathSync(directory), "apps/blue-archive-story-viewer");
  const modulePath = path.join(movedApp, "tools/create-story/local-paths.mjs");
  fs.mkdirSync(path.dirname(modulePath), { recursive: true });
  fs.copyFileSync(new URL("./local-paths.mjs", import.meta.url), modulePath);
  const relativeAudio = ".local-files/tts/main/31170/lines/0001.mp3";
  fs.mkdirSync(path.dirname(path.join(movedApp, relativeAudio)), { recursive: true });
  fs.writeFileSync(path.join(movedApp, relativeAudio), "already paid audio");
  const manifest = {
    tasks: { 1: { audioPath: path.join(storyAppRoot, relativeAudio), taskId: "keep-id", downloadedTaskId: "keep-id", status: "COMPLETED" } },
    references: { speaker: { clips: [{ audioPath: path.join(storyAppRoot, ".local-files/ba-characters/未花/语音/test.mp3") }], referenceId: "keep-voice" } },
    source: { storyPath: "main/31170.json" },
    branchDecisions: { 12: 3 },
    image: "//cdn.example/image.png",
    resultUrl: "/api/tts/tasks/keep-id/download",
  };
  const encoded = serializeLocalJson(manifest);
  assert.ok(!encoded.includes(storyAppRoot));
  assert.equal(JSON.parse(encoded).tasks[1].audioPath, relativeAudio);
  const moved = await import(pathToFileURL(modulePath).href);
  const loaded = moved.parseLocalJson(encoded);
  assert.equal(fs.readFileSync(loaded.tasks[1].audioPath, "utf8"), "already paid audio");
  assert.equal(path.relative(path.join(movedApp, ".local-files"), loaded.tasks[1].audioPath), "tts/main/31170/lines/0001.mp3");
  assert.equal(loaded.tasks[1].taskId, "keep-id");
  assert.equal(loaded.references.speaker.referenceId, "keep-voice");
  assert.equal(loaded.source.storyPath, "main/31170.json");
  assert.deepEqual(loaded.branchDecisions, { 12: 3 });
  assert.equal(loaded.image, manifest.image);
  assert.equal(loaded.resultUrl, manifest.resultUrl);
  assert.equal(moved.serializeLocalJson(loaded), encoded);
});

test("legacy absolute paths rebase without changing story identifiers or HTTP paths", () => {
  const old = "/old-machine/blue-archive/apps/blue-archive-story-viewer";
  const loaded = parseLocalJson(JSON.stringify({ audioPath: `${old}/.local-files/tts/reference.mp3`, storyPath: "main/31170.json", url: "/api/tts/voices" }));
  assert.equal(loaded.audioPath, path.join(storyAppRoot, ".local-files/tts/reference.mp3"));
  assert.equal(loaded.storyPath, "main/31170.json");
  assert.equal(loaded.url, "/api/tts/voices");
});

test("external directories use configuration and relative env paths use the app root", t => {
  const original = { roots: process.env.BA_PATH_ROOTS, schema: process.env.BA_SCENARIO_SCHEMA_PATH };
  t.after(() => {
    for (const [key, value] of [["BA_PATH_ROOTS", original.roots], ["BA_SCENARIO_SCHEMA_PATH", original.schema]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  process.env.BA_PATH_ROOTS = JSON.stringify({ customAudio: "/external/audio" });
  const encoded = serializeLocalJson({ audioPath: "/external/audio/manual.mp3" });
  assert.ok(!encoded.includes("/external/audio"));
  process.env.BA_PATH_ROOTS = JSON.stringify({ customAudio: "/new-machine/audio" });
  assert.equal(parseLocalJson(encoded).audioPath, "/new-machine/audio/manual.mp3");
  delete process.env.BA_PATH_ROOTS;
  assert.throws(() => parseLocalJson(encoded), /configure BA_PATH_ROOTS/);
  assert.throws(() => serializeLocalJson({ audioPath: "/unconfigured/manual.mp3" }), /BA_PATH_ROOTS/);
  process.env.BA_SCENARIO_SCHEMA_PATH = ".local-files/data/ScenarioScriptDBSchema.json";
  assert.equal(scenarioSchemaPath(), path.join(storyAppRoot, process.env.BA_SCENARIO_SCHEMA_PATH));
});

test("rejects relative paths that escape their configured root", () => {
  assert.throws(() => parseLocalJson(JSON.stringify({ audioPath: "../../secret", __localPaths: { version: 1, fields: [{ keys: ["audioPath"], root: "app" }] } })), /Invalid relative/);
});

test("historical external reference directories can move through a configured alias", t => {
  const oldAliases = process.env.BA_PATH_ALIASES;
  t.after(() => { if (oldAliases === undefined) delete process.env.BA_PATH_ALIASES; else process.env.BA_PATH_ALIASES = oldAliases; });
  process.env.BA_PATH_ALIASES = JSON.stringify({ "/old/downloader/output": ".local-files/ba-characters" });
  const loaded = parseLocalJson(JSON.stringify({ audioPath: "/old/downloader/output/淳子/语音/manual.ogg" }));
  assert.equal(loaded.audioPath, path.join(storyAppRoot, ".local-files/ba-characters/淳子/语音/manual.ogg"));
  const encoded = serializeLocalJson(loaded);
  delete process.env.BA_PATH_ALIASES;
  assert.equal(parseLocalJson(encoded).audioPath, loaded.audioPath);
});
