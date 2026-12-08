import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { getProduction, productionInputStory } from "./production.mjs";
import { parseWorkspaceId, validateStoryIdentity, workspaceDirectory } from "./utils.mjs";
import { ensureWorkspace } from "./workspaces.mjs";
import { productionPrepare } from "../stage-runner.mjs";

test("validateStoryIdentity allows safe custom slugs for other stories while keeping digit rules for official stories", () => {
  assert.deepEqual(
    validateStoryIdentity({ type: "other", storyId: "part2-fake-president-ending" }),
    { type: "other", storyId: "part2-fake-president-ending", directoryId: "" },
  );
  assert.deepEqual(
    parseWorkspaceId("other:_:part2-fake-president-ending"),
    { type: "other", storyId: "part2-fake-president-ending", directoryId: "" },
  );
  assert.throws(() => validateStoryIdentity({ type: "other", storyId: "../escape" }), /safe filename/);
  assert.throws(() => validateStoryIdentity({ type: "main", storyId: "part2-ending" }), /digits only/);
});

test("productionPrepare admits a custom story JSON directly and preserves custom fields", async t => {
  const identity = { type: "other", storyId: "custom-smoke-test-999991" };
  const dir = workspaceDirectory(identity);
  fs.rmSync(dir, { recursive: true, force: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const workspace = ensureWorkspace(identity);
  const customStory = {
    GroupId: 999991,
    content: [
      {
        GroupId: 999991,
        SelectionGroup: 0,
        BGMId: 352,
        Sound: "SE_FootStep_02",
        Transition: 0,
        BGName: 1862270885,
        BGEffect: 0,
        PopupFileName: "popup362",
        ScriptKr: "3;가짜 총학생회장;01;テスト",
        TextJp: "テストです。",
        TextCn: "这是一段测试。",
        TextJpVoice: "[calm]テストです。",
        FakePresidentInterference: false,
      },
    ],
  };

  const result = await productionPrepare(workspace, { story: customStory }, path.join(dir, "job"));
  assert.equal(result.customStory, true);
  assert.equal(result.rows, 1);

  const production = getProduction(workspace.id);
  const loadedStory = productionInputStory(workspace.id);
  assert.equal(production.base.source, "custom-story");
  assert.equal(production.cn.ready, true);
  assert.equal(production.voice.script.ready, true);
  assert.equal(loadedStory.content[0].BGName, 1862270885);
  assert.equal(loadedStory.content[0].PopupFileName, "popup362");
  assert.equal(loadedStory.content[0].Sound, "SE_FootStep_02");
  assert.equal(loadedStory.content[0].FakePresidentInterference, false);
});
