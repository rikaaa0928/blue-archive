import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildStoryOutline,
  collectCoverRoster,
  generateStoryCover,
  imageDimensions,
  makeImagePrompt,
  parseCoverArguments,
  validateCoverPlan,
} from "./generate-story-cover.mjs";

function fakeJpeg(width = 1600, height = 900) {
  const buffer = Buffer.alloc(14);
  buffer.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x08, 0x08], 0);
  buffer.writeUInt16BE(height, 7);
  buffer.writeUInt16BE(width, 9);
  buffer.set([0x03, 0x01, 0x11], 11);
  return buffer;
}

test("parses bounded cover generation arguments", () => {
  const parsed = parseCoverArguments([
    "story.json", "--resolution", "4k",
    "--character", "鹤城", "--character", "日富美", "--include-lobby",
  ]);
  assert.equal(parsed.storyPath, "story.json");
  assert.equal(parsed.resolution, "4K");
  assert.deepEqual(parsed.characters, ["鹤城", "日富美"]);
  assert.equal(parsed.includeLobby, true);
});

test("extracts the complete multilingual story outline", () => {
  const outline = buildStoryOutline({ content: [{
    GroupId: 10002005, ScriptKr: "3;히후미;00;바다예요!", TextJp: "海ですよ！",
    TextTw: "是大海唷！", TextCn: "是大海！",
  }] });
  assert.deepEqual(outline[0], {
    index: 0, speakerKr: "히후미", scriptKr: "3;히후미;00;바다예요!",
    textJp: "海ですよ！", textTw: "是大海唷！", textCn: "是大海！",
    selectionGroup: 0, bgName: 0,
  });
});

test("uses the selected character version for cover references", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "story-cover-version-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "日富美"), { recursive: true });
  fs.mkdirSync(path.join(root, "日富美(泳装)"), { recursive: true });
  fs.writeFileSync(path.join(root, "日富美", "设定集.png"), "default");
  fs.writeFileSync(path.join(root, "日富美(泳装)", "设定集.png"), "swimsuit");
  const roster = await collectCoverRoster({
    outline: [{ speakerKr: "히후미 수영복ND" }],
    speakerConfig: { items: [{
      sourceSpeaker: "히후미 수영복ND",
      resolution: { type: "character", stableKey: "히후미 수영복ND", characterName: "日富美" },
    }] },
    characters: [],
    characterRoot: root,
    characterVersions: { 日富美: "日富美(泳装)" },
  });
  assert.equal(roster[0].characterName, "日富美");
  assert.equal(roster[0].resourceName, "日富美(泳装)");
  assert.equal(roster[0].settingPath, path.join(root, "日富美(泳装)", "设定集.png"));
});

test("video-only chapters use selected series references without adding unrelated characters to dialogue chapters", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cover-video-roster-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ["爱莉", "和纱", "喜美", "夏"]) {
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(path.join(root, name, "设定集.png"), "fixture");
  }
  const options = {
    outline: buildStoryOutline({ content: [{ ScriptKr: "#video;11005", TextJp: "#video;11005" }] }),
    characters: [], characterRoot: root,
    characterVersions: { 爱莉: "爱莉", 和纱: "和纱", 喜美: "喜美", 夏: "夏" },
  };
  const roster = await collectCoverRoster(options);
  assert.equal(roster.length, 4);
  assert.ok(roster.every(item => item.referenceReady));
  const ordinary = await collectCoverRoster({ ...options,
    outline: [{ speakerKr: "아이리" }],
    speakerConfig: { items: [{ resolution: { type: "character", characterName: "爱莉" } }] },
  });
  assert.deepEqual(ordinary.map(item => item.characterName), ["爱莉"]);
});

test("requires exactly the preselected cover subject", () => {
  const subject = { id: "character-1" };
  const base = { imagePrompt: "A quiet beach", selectedCharacterIds: ["character-1"] };
  assert.equal(validateCoverPlan(base, subject).coverDirection, "single-character");
  assert.throws(() => validateCoverPlan({ ...base, selectedCharacterIds: ["other"] }, subject), /only the referenced subject/u);
  assert.throws(() => validateCoverPlan({ ...base, selectedCharacterIds: [subject.id, subject.id] }, subject), /only the referenced subject/u);
});

test("adds immutable image safety requirements to the Gemini art brief", () => {
  const prompt = makeImagePrompt({
    imagePrompt: "Cinematic beach scene.", negativePrompt: "no bad anatomy",
    titleSafeArea: "open sky on the right",
  }, [{ id: "character-1", characterName: "日富美", kind: "setting-sheet" }]);
  assert.match(prompt, /no text/u);
  assert.match(prompt, /no black rectangle/u);
  assert.match(prompt, /appears exactly once/u);
  assert.match(prompt, /expressive gaze/u);
});

test("reads JPEG dimensions without an image-processing dependency", () => {
  assert.deepEqual(imageDimensions(fakeJpeg(), "image/jpeg"), { width: 1600, height: 900 });
});

test("generates exactly one final-size image for the busiest referenced character", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "story-cover-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldRoots = process.env.BA_PATH_ROOTS;
  process.env.BA_PATH_ROOTS = JSON.stringify({ ...JSON.parse(oldRoots || "{}"), testInputs: root });
  t.after(() => { if (oldRoots === undefined) delete process.env.BA_PATH_ROOTS; else process.env.BA_PATH_ROOTS = oldRoots; });
  const storyPath = path.join(root, "10002005.json");
  fs.writeFileSync(storyPath, JSON.stringify({ GroupId: 10002005, content: [{
    GroupId: 10002005, ScriptKr: "3;히후미;00;바다예요!", TextJp: "海ですよ！",
    TextTw: "是大海唷！", TextCn: "是大海！",
  }, ...Array.from({length: 2}, () => ({ ScriptKr: "3;하스미;00;海", TextJp: "海です。" }))] }));
  const characterRoot = path.join(root, "characters");
  fs.mkdirSync(path.join(characterRoot, "日富美"), { recursive: true });
  fs.writeFileSync(path.join(characterRoot, "日富美", "设定集.png"), Buffer.from("reference"));
  const speakerConfig = path.join(root, "speakers.json");
  fs.writeFileSync(speakerConfig, JSON.stringify({ items: [{
    stableKey: "히후미", sourceSpeaker: "히후미",
    resolution: { type: "character", stableKey: "히후미", characterName: "日富美" },
  }, { stableKey: "하스미", sourceSpeaker: "하스미",
    resolution: { type: "character", stableKey: "하스미", characterName: "莲见" },
  }] }));
  const plan = {
    title: "海边初体验", synopsis: "日富美带朋友看海", relationshipChange: "距离拉近",
    emotionalAftertaste: "明亮温柔", coverDirection: "lyrical", chapterHook: "第一次看海",
    selectedCharacterIds: ["character-1"], characterRoles: ["日富美是视觉中心"],
    sceneConcept: "海风中的期待", focalPoint: "日富美", camera: "medium wide",
    foreground: "shells", middleground: "日富美", background: "sea and sky",
    titleSafeArea: "open sky on the right", moodLightingPalette: "summer cyan and warm white",
    identityConstraints: ["preserve halo"], imagePrompt: "Cinematic anime beach key visual",
    negativePrompt: "no text, no duplicate person",
  };
  let call = 0;
  const ai = { models: { async generateContent(request) {
    call += 1;
    if (call === 1) return { text: JSON.stringify(plan) };
    if (call === 2) {
      assert.equal(request.config.imageConfig.imageSize, "4K");
      assert.equal(request.contents[0].parts.length, 2);
      return { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/jpeg", data: fakeJpeg().toString("base64") } }] } }] };
    }
    return { text: JSON.stringify({
      passed: true, score: 90, thumbnailReadable: true, identityPreserved: true,
      characterCountCorrect: true, anatomyAcceptable: true, safeCropAndTitleSpace: true,
      unwantedTextAbsent: true, chapterConceptReadable: true, strengths: ["clear focal point"],
      issues: [], summary: "Ready for human review.",
    }) };
  } } };
  ai.responses = { create: async request => { const r = await ai.models.generateContent(request); return { ...r, output_text: r.text }; } };
  const output = path.join(root, "cover.jpg");
  const result = await generateStoryCover({
    storyPath, speakerConfig, characterRoot, characters: [], output,
    runRoot: path.join(root, "runs"), analysisModel: "analysis-test", imageModel: "image-test",
    qaModel: "qa-test", resolution: "4K", minQaScore: 82, includeLobby: false, guidance: "", force: false,
  }, { ai, imageAi: ai, now: () => new Date("2026-08-26T01:02:03Z") });
  assert.equal(call, 3);
  assert.equal(result.qaPassed, true);
  assert.equal(result.qaScore, 90);
  assert.equal(fs.existsSync(output), true);
  assert.equal(JSON.parse(fs.readFileSync(result.manifestPath, "utf8")).status, "completed");
});
