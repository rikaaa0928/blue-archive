import assert from "node:assert/strict";
import test from "node:test";
import { containerExtractionError } from "./ensure-story-base-assets.mjs";

test("container failure includes missing resources even when stderr only contains download logs", () => {
  const stdout = '__STORY_ASSETS_JSON__:{"missing":["Audio/Sound/SE_Reload_06.wav"]}\n';
  const error = containerExtractionError(2, stdout, "INFO All files have been downloaded.");
  assert.match(error.message, /未能提取 1 项资源/);
  assert.match(error.message, /Audio\/Sound\/SE_Reload_06.wav/);
  assert.match(error.message, /INFO All files/);
  assert.match(containerExtractionError(1, "partial output", "Traceback").message, /Traceback\npartial output/);
});
