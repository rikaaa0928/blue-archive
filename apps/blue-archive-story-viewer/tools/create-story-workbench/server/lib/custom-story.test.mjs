import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  discoverCustomStoryCatalog,
  extractCustomStoryTitles,
  resolveCustomAssetFileForWorkspace,
  resolveCustomAssetFileGlobal,
  resolveCustomAssetsDirsForWorkspace,
  rewriteCustomAssetUrlsForWorkspace,
} from "./custom-stories.mjs";
import { getProduction, productionInputStory } from "./production.mjs";
import { localFilesRoot, parseWorkspaceId, validateStoryIdentity, workspaceDirectory } from "./utils.mjs";
import { ensureWorkspace } from "./workspaces.mjs";
import { importCustomStoryIntoWorkspace, productionPrepare, productionSpeakerScan } from "../stage-runner.mjs";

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

test("extractCustomStoryTitles derives Chinese and Japanese titles from #title or dialogue", () => {
  const withTitle = extractCustomStoryTitles({
    content: [{ ScriptKr: "#title;终章;虚像与双星的归宿", TextJp: "最終章;虚像と双星の帰着", TextCn: "终章;虚像与双星的归宿" }],
  });
  assert.equal(withTitle.titleCn, "终章 · 虚像与双星的归宿");
  assert.equal(withTitle.titleJp, "最終章 · 虚像と双星の帰着");

  const withoutTitle = extractCustomStoryTitles({
    content: [
      { ScriptKr: "#wait;800", TextJp: "", TextCn: "" },
      { ScriptKr: "1;쿠루미;04;어", TextJp: "……あれ？[ruby=ほんとう]本当[/ruby]？", TextCn: "……欸？真的吗？" },
    ],
  });
  assert.equal(withoutTitle.titleCn, "……欸？真的吗？");
  assert.equal(withoutTitle.titleJp, "……あれ？本当？");
});

test("rewriteCustomAssetUrlsForWorkspace rewrites /custom-assets/ without mutating the source object", () => {
  const original = {
    content: [
      {
        BGName: "/custom-assets/bg/custom_bg_01.png",
        BGUrl: "/custom-assets/cg/ending.png",
        BgmUrl: "/custom-assets/bgm/theme.ogg",
        PopupFileName: "/custom-assets/popup/p1.png",
        Sound: "/custom-assets/sfx/boom.wav",
        VoiceJp: "/custom-assets/tts/part1_v2/0002.mp3",
      },
      { BGName: 1862270885, VoiceJp: "https://r2.example.test/0003.mp3" },
    ],
  };
  const rewritten = rewriteCustomAssetUrlsForWorkspace(original, "other:_:part1_story_v2");
  assert.equal(original.content[0].BGName, "/custom-assets/bg/custom_bg_01.png");
  assert.equal(
    rewritten.content[0].BGName,
    "/api/workspaces/other%3A_%3Apart1_story_v2/custom-assets/bg/custom_bg_01.png",
  );
  assert.equal(
    rewritten.content[0].VoiceJp,
    "/api/workspaces/other%3A_%3Apart1_story_v2/custom-assets/tts/part1_v2/0002.mp3",
  );
  assert.equal(rewritten.content[1].BGName, 1862270885);
  assert.equal(rewritten.content[1].VoiceJp, "https://r2.example.test/0003.mp3");
});

test("custom-assets resolution serves workspace assets safely and blocks path traversal", async t => {
  const identity = { type: "other", storyId: "custom-assets-resolve-999992" };
  const dir = workspaceDirectory(identity);
  fs.rmSync(dir, { recursive: true, force: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const workspace = ensureWorkspace(identity);
  const assetsDir = path.join(workspace.paths.root, "custom-assets");
  fs.mkdirSync(path.join(assetsDir, "cg"), { recursive: true });
  const cgFile = path.join(assetsDir, "cg", "ending.png");
  fs.writeFileSync(cgFile, "png-data");

  const imported = await importCustomStoryIntoWorkspace({
    storyId: identity.storyId,
    customAssetsDir: assetsDir,
    story: {
      GroupId: 999992,
      customAssetsDir: "custom-assets",
      content: [
        { ScriptKr: "#title;测试;自定义导入", TextJp: "テスト", TextCn: "测试;自定义导入", BGName: "/custom-assets/cg/ending.png" },
        { ScriptKr: "1;아루;00;대사", TextJp: "台詞。", TextCn: "台词。", TextJpVoice: "台詞。", VoiceJp: "/custom-assets/tts/0001.mp3" },
      ],
    },
  });

  assert.equal(imported.production.base.source, "custom-story");
  assert.equal(imported.workspace.title, "测试 · 自定义导入");
  assert.ok(resolveCustomAssetsDirsForWorkspace(workspace.id).includes(assetsDir));
  assert.equal(resolveCustomAssetFileForWorkspace(workspace.id, "cg/ending.png"), cgFile);
  assert.equal(resolveCustomAssetFileForWorkspace(workspace.id, "../../workspace.json"), "");
  assert.equal(resolveCustomAssetFileGlobal("cg/ending.png", workspace.id), cgFile);

  // Even though row 1 already has VoiceJp = /custom-assets/tts/0001.mp3,
  // custom story speaker scan must still scan dialogue speakers.
  const scan = await productionSpeakerScan(workspace, {
    scanAvailability: async (_story, opts) => {
      assert.equal(opts.skipVoiced, false);
      return [{ stableKey: "아루", characterName: "阿露", available: true, reason: "local-reference" }];
    },
  });
  assert.equal(scan.total, 1);
});

test("discoverCustomStoryCatalog indexes .local-files/custom-stories projects if present", () => {
  const customRoot = path.join(localFilesRoot, "custom-stories", "part2-fake-president-ending");
  if (!fs.existsSync(customRoot)) return;
  const projects = discoverCustomStoryCatalog();
  const project = projects.find(p => p.projectSlug === "part2-fake-president-ending");
  assert.ok(project);
  const p1 = project.episodes.find(e => e.storyId === "part1_story_v2");
  const p2 = project.episodes.find(e => e.storyId === "part2_story_v2");
  assert.ok(p1);
  assert.ok(p2);
  assert.equal(p1.isPrimary, true);
  assert.equal(p2.isPrimary, true);
  assert.equal(p1.hasCustomAssets, true);
  assert.equal(p1.renderName, "part1_cn_v2.mp4");
  assert.equal(p2.renderName, "part2_cn_v2.mp4");
});
