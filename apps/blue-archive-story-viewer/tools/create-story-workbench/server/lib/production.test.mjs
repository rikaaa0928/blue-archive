import { runInlineAction } from "../batch-runner.mjs";
import { saveVoiceVolume } from "./voice-volume.mjs";
import { listNpcVoices, npcVoiceOptions } from "./npc-voices.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { parseCollectiveMemberKeys } from "../../lib/collective-members.mjs";
import { getPlayerCharacterId } from "../../../create-story/ba-character-catalog.mjs";
import {
  approveCn,
  buildProductionStory,
  productionInputStory,
  silentSpeakerIndices,
  approveVoiceScript,
  buildStoryCharacterNameReferences,
  completeProductionPreview,
  editCn,
  editVoiceScript,
  getCnRun,
  getVoiceScriptRun,
  getProduction,
  initializeProduction,
  inspectAssembly,
  resolveRecordingBranches,
  validateProductionPreviewBranches,
  materializeProductionStory,
  recordCnGeneration,
  recordSpeakerScan,
  recordVoiceScriptGeneration,
  referenceVariantsForSpeaker,
  shareReferenceSelections,
  revokeCnApproval,
  revokeVoiceScriptApproval,
  setVoiceScriptSkip,
  updateSpeakerResolution,
  updateSpeakerResolutions,
  writeReferenceArtifact,
} from "./production.mjs";
import { jsonDigest, storyDigest, workspaceDirectory } from "./utils.mjs";
import { ensureWorkspace } from "./workspaces.mjs";
import { productionTtsIndices, prepareProductionVoiceInput, productionReferencePrepare, productionSpeakerScan, productionTts, scenarioVoiceAliases } from "../stage-runner.mjs";

const identity = { type: "other", storyId: "999999999902" };
const candidateIdentity = { type: "other", storyId: "999999999903" };
const voiceCandidateIdentity = { type: "other", storyId: "999999999904" };
const videoPreviewIdentity = { type: "other", storyId: "999999999905" };
const baselineIdentity = { type: "other", storyId: "999999999906" };
const npcIdentity = { type: "other", storyId: "999999999907" };
const batchSpeakerIdentity = { type: "other", storyId: "999999999908" };
const inheritedReferenceIdentity = { type: "other", storyId: "999999999909" };

test("preserves spaces inside collective member stable keys", () => {
  assert.deepEqual(
    parseCollectiveMemberKeys("마시로 수영복ND, 츠루기，아즈사\n히후미"),
    ["마시로 수영복ND", "츠루기", "아즈사", "히후미"],
  );
});

test("reference sync finds distinct chapter outfit keys sharing the same character resources", () => {
  const items = [
    ["하나코", "花子"],
    ["하나코 학교 수영복", "花子"],
    ["하나코 학교 체육복", "花子"],
    ["하나코 학교 체육복", "花子"],
    ["코하루", "小春"],
    ["총학생회장", "联邦学生会长"],
    ["가짜 총학생회장", "联邦学生会长"],
  ].map(([stableKey, characterName]) => ({ resolution: { type: "character", stableKey, characterName } }));
  assert.deepEqual(referenceVariantsForSpeaker(items, "하나코 학교 수영복"), ["하나코", "하나코 학교 체육복"]);
  assert.deepEqual(referenceVariantsForSpeaker(items, "코하루"), []);
  assert.deepEqual(referenceVariantsForSpeaker(items, "총학생회장"), []);
});

test("shares a reference across chapters without changing another outfit's selection", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-shared-reference-"));
  const previousDirectory = process.env.BA_SHARED_REFERENCE_DIR;
  process.env.BA_SHARED_REFERENCE_DIR = directory;
  t.after(() => {
    if (previousDirectory === undefined) delete process.env.BA_SHARED_REFERENCE_DIR;
    else process.env.BA_SHARED_REFERENCE_DIR = previousDirectory;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const [first, second] = ["reference-test-a", "reference-test-b"].map(storyId => {
    const identity = { type: "other", storyId };
    const dir = workspaceDirectory(identity);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const workspace = ensureWorkspace(identity);
    initializeProduction(workspace.id, story(), { source: "test" });
    recordSpeakerScan(workspace.id, ["fixture-hanako", "fixture-hanako-swimsuit"].map(stableKey => ({
      stableKey, sourceSpeaker: stableKey, requiresHuman: false,
      resolution: { type: "character", stableKey, characterName: "花子" },
    })));
    return workspace.id;
  });
  const key = "fixture-hanako";
  const other = "fixture-hanako-swimsuit";
  const old = writeReferenceArtifact(second, { [key]: ["old"], [other]: ["swimsuit"] }, { source: "automatic" });
  shareReferenceSelections(first, { [key]: ["new"] });
  shareReferenceSelections(second, { [key]: ["old"] }, { defaultOnly: true });
  const references = getProduction(second).voice.references;
  assert.deepEqual(references.selections, { [key]: ["new"], [other]: ["swimsuit"] });
  assert.deepEqual(references.regenerateSpeakers, [key]);
  assert.notEqual(references.digest, old.voice.references.digest);
});

function story() {
  return {
    GroupId: 999999999902,
    content: [
      { GroupId: 999999999902, ScriptKr: "1;테스트;00;대사", TextJp: "台詞。", TextTw: "台詞。", TextCn: "台词。", TextJpVoice: "台詞。", VoiceJp: "" },
      { GroupId: 999999999902, ScriptKr: "1;테스트;00;침묵", TextJp: "……", TextTw: "……", TextCn: "……", TextJpVoice: "……", VoiceJp: "" },
    ],
  };
}

test("builds multilingual name references from every resolvable story character key", () => {
  const stableKey = "히후미 수영복ND";
  const characterId = getPlayerCharacterId(stableKey);
  const references = buildStoryCharacterNameReferences({
    content: [
      { ScriptKr: `1;${stableKey};00;대사\n2;히후미;00` },
      { ScriptKr: `3;${stableKey};01;다른 대사` },
      { ScriptKr: "1;???;00;알 수 없음" },
      { ScriptKr: "1;일동;00;함께 말함" },
    ],
  }, [
    {
      CharacterName: characterId,
      NameCN: "日富美（泳装）",
      NameJP: "ヒフミ（水着）",
      NameKR: "히후미",
    },
    {
      CharacterName: getPlayerCharacterId("일동"),
      NameCN: "一同",
      NameJP: "一同",
      NameKR: "일동",
    },
  ]);
  assert.deepEqual(references, [
    {
      stableKey,
      nameCn: "日富美（泳装）",
      nameJp: "ヒフミ（水着）",
      nameKr: "히후미",
    },
    {
      stableKey: "일동",
      nameCn: "一同",
      nameJp: "一同",
      nameKr: "일동",
    },
  ]);
});

test("assembly inspection recognizes ns-tagged recording choices", () => {
  const inspection = inspectAssembly({
    content: [
      {
        ScriptKr: '[ns3] "첫 번째"\n[ns4] "두 번째"',
        TextJp: '[ns3] "一つ目"\n[ns4] "二つ目"',
        TextCn: '[ns3]「第一个」\n[ns4]「第二个」',
      },
      { ScriptKr: "1;test;00;response", SelectionGroup: 3 },
      { ScriptKr: "1;test;00;response", SelectionGroup: 4 },
    ],
  });
  assert.deepEqual(inspection.errors, []);
  assert.deepEqual(inspection.choices[0], {
    index: 0,
    options: [
      {
        selectionGroup: 3,
        text: '"첫 번째"',
        textCn: "「第一个」",
        textJp: '"一つ目"',
        responseIndex: 1,
        key: "0:3",
      },
      {
        selectionGroup: 4,
        text: '"두 번째"',
        textCn: "「第二个」",
        textJp: '"二つ目"',
        responseIndex: 2,
        key: "0:4",
      },
    ],
  });
});

test("keeps CN, speaker/reference, and voice-script artifacts independently editable", () => {
  const root = workspaceDirectory(identity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(identity);
    const base = story();
    initializeProduction(workspace.id, base, { source: "test" });

    const cnStory = structuredClone(base);
    cnStory.content[0].TextCn = "人工智能候选字幕。";
    recordCnGeneration(workspace.id, cnStory, { model: "test", changes: [] });
    approveCn(workspace.id);

    const voiceStory = structuredClone(base);
    voiceStory.content[0].TextJpVoice = "[gentle]台詞。";
    recordVoiceScriptGeneration(workspace.id, voiceStory, { changes: [] });
    approveVoiceScript(workspace.id);
    recordSpeakerScan(workspace.id, [{
      stableKey: "테스트",
      sourceSpeaker: "테스트",
      available: true,
      requiresHuman: false,
      resolution: { type: "character", stableKey: "테스트", characterName: "测试" },
    }]);
    writeReferenceArtifact(workspace.id, { 테스트: ["clip-1"] });

    const before = getProduction(workspace.id);
    assert.deepEqual(before.voice.speakers.items[0].storyIndices, [0, 1]);
    editCn(workspace.id, [{ index: 0, text: "人工最终字幕。" }], "录制微调");
    const afterCn = getProduction(workspace.id);
    assert.notEqual(afterCn.cn.digest, before.cn.digest);
    assert.equal(afterCn.voice.script.digest, before.voice.script.digest);

    editVoiceScript(workspace.id, [{ index: 0, text: "[calm]台詞。" }], "表演微调");
    const afterScript = getProduction(workspace.id);
    assert.equal(afterScript.cn.digest, afterCn.cn.digest);
    assert.notEqual(afterScript.voice.script.digest, afterCn.voice.script.digest);
    assert.deepEqual(afterScript.voice.script.effectiveSkippedIndices, [1]);

    setVoiceScriptSkip(workspace.id, 1, false, "保留停顿语气");
    assert.deepEqual(getProduction(workspace.id).voice.script.effectiveSkippedIndices, []);
    assert.equal(getProduction(workspace.id).voice.speakers.ready, true);
    assert.equal(getProduction(workspace.id).voice.references.ready, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("allows every unresolved speaker exception to use the default NPC preset", () => {
  const root = workspaceDirectory(npcIdentity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(npcIdentity);
    initializeProduction(workspace.id, story(), { source: "test" });
    recordSpeakerScan(workspace.id, [{
      stableKey: "여럿",
      sourceSpeaker: "众人",
      requiresHuman: true,
      reason: "collective-speaker",
      resolution: null,
    }]);
    updateSpeakerResolution(workspace.id, "여럿", { type: "npc" }, "默认 NPC");
    const speaker = getProduction(workspace.id).voice.speakers.items[0];
    assert.deepEqual(speaker.resolution, { type: "npc", preset: "anonymous-npc-v4" });
    assert.equal(getProduction(workspace.id).voice.speakers.ready, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("updates multiple speaker mappings atomically", () => {
  const root = workspaceDirectory(batchSpeakerIdentity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(batchSpeakerIdentity);
    initializeProduction(workspace.id, story(), { source: "test" });
    recordSpeakerScan(workspace.id, ["甲", "乙"].map(stableKey => ({
      stableKey,
      sourceSpeaker: stableKey,
      requiresHuman: true,
      reason: "unknown-speaker",
      resolution: null,
    })));
    updateSpeakerResolutions(
      workspace.id,
      ["甲", "乙"],
      { type: "character", stableKey: "아로나", characterName: "阿罗娜" },
      "批量映射",
    );
    const speakers = getProduction(workspace.id).voice.speakers;
    assert.equal(speakers.ready, true);
    assert.deepEqual(speakers.items.map(item => item.resolution), [
      { type: "character", stableKey: "아로나", characterName: "阿罗娜" },
      { type: "character", stableKey: "아로나", characterName: "阿罗娜" },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("keeps complete CN candidates switchable and approves the selected run", () => {
  const root = workspaceDirectory(candidateIdentity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(candidateIdentity);
    const base = story();
    initializeProduction(workspace.id, base, { source: "test" });

    const first = structuredClone(base);
    first.content[0].TextCn = "候选方案甲。";
    first.speakerNamesCn = { "테스트": "测试角色" };
    recordCnGeneration(workspace.id, first, {
      model: "model-a",
      netChanges: [{ index: 0, before: "台词。", after: "候选方案甲。" }],
      changes: [],
    });
    const firstRunId = getProduction(workspace.id).cn.llmRuns[0].id;

    // Legacy runs did not contain full rows; they remain exactly reconstructable from netChanges.
    const firstRunPath = path.join(
      getProduction(workspace.id).paths.root,
      "tracks", "cn", "llm-runs", `${firstRunId}.json`,
    );
    const legacyRun = JSON.parse(fs.readFileSync(firstRunPath, "utf8"));
    delete legacyRun.rows;
    fs.writeFileSync(firstRunPath, `${JSON.stringify(legacyRun, null, 2)}\n`);
    assert.equal(getCnRun(workspace.id, firstRunId).rows[0].text, "候选方案甲。");
    assert.deepEqual(getCnRun(workspace.id, firstRunId).speakerNamesCn, first.speakerNamesCn);

    const second = structuredClone(base);
    second.content[0].TextCn = "候选方案乙。";
    recordCnGeneration(workspace.id, second, {
      model: "model-b",
      netChanges: [{ index: 0, before: "台词。", after: "候选方案乙。" }],
      changes: [],
    });
    assert.equal(getProduction(workspace.id).cn.llmRuns.length, 2);

    approveCn(workspace.id, firstRunId);
    const approved = getProduction(workspace.id);
    assert.equal(approved.cn.approvedRunId, firstRunId);
    assert.equal(approved.cn.lastRunId, firstRunId);
    assert.equal(approved.story[0].TextCn, "候选方案甲。");

    editCn(workspace.id, [{ index: 1, text: "人工微调内容。" }], "测试微调");
    assert.equal(getProduction(workspace.id).cn.editCount, 1);
    revokeCnApproval(workspace.id);
    const revoked = getProduction(workspace.id);
    assert.equal(revoked.cn.ready, false);
    assert.equal(revoked.cn.editCount, 0);
    assert.equal(revoked.story[0].TextCn, "候选方案甲。");
    assert.equal(revoked.story[1].TextCn, "……");

    const secondRunId = revoked.cn.llmRuns[1].id;
    approveCn(workspace.id, secondRunId);
    const reapproved = getProduction(workspace.id);
    assert.equal(reapproved.cn.approvedRunId, secondRunId);
    assert.equal(reapproved.story[0].TextCn, "候选方案乙。");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("keeps complete voice-script candidates switchable and clears fine-tuning when approval is revoked", () => {
  const root = workspaceDirectory(voiceCandidateIdentity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(voiceCandidateIdentity);
    const base = story();
    initializeProduction(workspace.id, base, { source: "test" });

    const first = structuredClone(base);
    first.content[0].TextJpVoice = "[gentle]台詞。";
    recordVoiceScriptGeneration(workspace.id, first, {
      changes: [{ index: 0, before: "台詞。", after: "[gentle]台詞。" }],
    }, { model: "voice-model-a" });
    const firstRunId = getProduction(workspace.id).voice.script.llmRuns[0].id;

    // Older voice runs only stored their changes; keep them selectable as well.
    const firstRunPath = path.join(
      getProduction(workspace.id).paths.root,
      "tracks", "voice", "script-runs", `${firstRunId}.json`,
    );
    const legacyRun = JSON.parse(fs.readFileSync(firstRunPath, "utf8"));
    delete legacyRun.rows;
    fs.writeFileSync(firstRunPath, `${JSON.stringify(legacyRun, null, 2)}\n`);
    assert.equal(getVoiceScriptRun(workspace.id, firstRunId).rows[0].text, "[gentle]台詞。");

    const second = structuredClone(base);
    second.content[0].TextJpVoice = "[excited]台詞！";
    recordVoiceScriptGeneration(workspace.id, second, {
      changes: [{ index: 0, before: "台詞。", after: "[excited]台詞！" }],
    }, { model: "voice-model-b" });
    const generated = getProduction(workspace.id);
    const secondRunId = generated.voice.script.llmRuns[1].id;
    assert.equal(generated.voice.script.llmRuns.length, 2);

    approveVoiceScript(workspace.id, firstRunId);
    assert.equal(getProduction(workspace.id).story[0].TextJpVoice, "[gentle]台詞。");
    editVoiceScript(workspace.id, [{ index: 0, text: "[calm]台詞。" }], "manual tune");
    setVoiceScriptSkip(workspace.id, 1, false, "keep the pause");
    assert.equal(getProduction(workspace.id).voice.script.editCount, 2);

    revokeVoiceScriptApproval(workspace.id);
    const revoked = getProduction(workspace.id);
    assert.equal(revoked.voice.script.ready, false);
    assert.equal(revoked.voice.script.editCount, 0);
    assert.deepEqual(revoked.voice.script.ttsForcedIndices, []);
    assert.equal(revoked.story[0].TextJpVoice, "[gentle]台詞。");

    approveVoiceScript(workspace.id, secondRunId);
    const reapproved = getProduction(workspace.id);
    assert.equal(reapproved.voice.script.approvedRunId, secondRunId);
    assert.equal(reapproved.story[0].TextJpVoice, "[excited]台詞！");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("requires a current validated recording before final preview approval", () => {
  const root = workspaceDirectory(videoPreviewIdentity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(videoPreviewIdentity);
    const base = story();
    base.content.unshift({ ScriptKr: '[s1] "one"\n[s2] "two"', TextJp: '[s1] 一\n[s2] 二', TextCn: '[s1] 一\n[s2] 二' });
    base.content[1].SelectionGroup = 1;
    base.content[2].SelectionGroup = 2;
    initializeProduction(workspace.id, base, { source: "test" });
    const current = getProduction(workspace.id);
    const productionRoot = current.paths.root;
    const assemblyStoryPath = path.join(productionRoot, "assembly", "story.json");
    const assemblyManifestPath = path.join(productionRoot, "assembly", "manifest.json");
    fs.mkdirSync(path.dirname(assemblyStoryPath), { recursive: true });
    fs.writeFileSync(assemblyStoryPath, `${JSON.stringify(base, null, 2)}\n`);
    const assemblyDigest = storyDigest(base);
    fs.writeFileSync(assemblyManifestPath, `${JSON.stringify({
      schemaVersion: 1,
      inputs: {
        base: current.base.digest,
        cn: current.cn.digest,
        speakers: current.voice.speakers.digest,
        references: current.voice.references.digest,
        script: current.voice.script.digest,
        skipped: jsonDigest(current.voice.script.effectiveSkippedIndices),
        voice: null,
      },
      storyDigest: assemblyDigest,
    }, null, 2)}\n`);

    assert.deepEqual(validateProductionPreviewBranches(workspace.id).preview.branches.defaultSelectionGroups, { 0: 1 });
    assert.deepEqual(getProduction(workspace.id).preview.branches.checkedSelectionKeys, []);
    assert.throws(
      () => completeProductionPreview(workspace.id),
      /preview video first/u,
    );

    const legacyBranches = {
      schemaVersion: 1, defaultSelectionGroups: { 0: 2 },
      checkedSelectionKeys: ["0:1"], updatedAt: "previous-recording",
    };
    fs.writeFileSync(path.join(productionRoot, "branch-decisions.json"), JSON.stringify(legacyBranches));
    assert.deepEqual(validateProductionPreviewBranches(workspace.id).preview.branches, legacyBranches);

    const videoPath = path.join(productionRoot, "preview.mp4");
    fs.writeFileSync(videoPath, "validated-video-placeholder");
    fs.writeFileSync(path.join(productionRoot, "recording.json"), `${JSON.stringify({
      schemaVersion: 1,
      completedAt: new Date().toISOString(),
      assemblyDigest,
      branchDigest: jsonDigest(getProduction(workspace.id).preview.branches),
      output: videoPath,
      validation: { ffprobe: true, fullDecode: true },
    }, null, 2)}\n`);
    assert.equal(getProduction(workspace.id).recording.current, true);
    assert.equal(completeProductionPreview(workspace.id).preview.complete, true);
    const recordingPath = path.join(productionRoot, "recording.json");
    const metadataRecording = JSON.parse(fs.readFileSync(recordingPath, "utf8"));
    metadataRecording.validation = { ffprobe: true, fullDecode: false, metadataOnly: true };
    fs.writeFileSync(recordingPath, JSON.stringify(metadataRecording));
    assert.equal(getProduction(workspace.id).recording.current, true);
    metadataRecording.validation.ffprobe = false;
    fs.writeFileSync(recordingPath, JSON.stringify(metadataRecording));
    assert.equal(getProduction(workspace.id).recording.current, false);
    assert.equal(getProduction(workspace.id).preview.complete, false);
    metadataRecording.validation.ffprobe = true;
    fs.writeFileSync(recordingPath, JSON.stringify(metadataRecording));
    assert.equal(getProduction(workspace.id).preview.complete, true);
    fs.unlinkSync(videoPath);
    assert.equal(getProduction(workspace.id).recording.current, false);
    assert.equal(getProduction(workspace.id).preview.complete, false);
    assert.throws(() => materializeProductionStory(workspace.id), /Confirm the current preview video/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("marks complete existing viewer tracks ready without inventing LLM runs", () => {
  const root = workspaceDirectory(baselineIdentity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(baselineIdentity);
    const base = story();
    initializeProduction(workspace.id, base, {
      source: "test",
      baseline: { adopted: true, preservedVoiceIndices: [1] },
    }, {
      approveCnBaseline: true,
      approveVoiceScriptBaseline: true,
    });
    const production = getProduction(workspace.id);
    assert.equal(production.cn.ready, true);
    assert.equal(production.cn.approvalSource, "existing-viewer-baseline");
    assert.equal(production.cn.generationCount, 0);
    assert.equal(production.voice.script.ready, true);
    assert.equal(production.voice.script.approvalSource, "existing-viewer-baseline");
    assert.equal(production.voice.script.generationCount, 0);
    assert.deepEqual(production.base.baseline.preservedVoiceIndices, [1]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("regenerates inherited voice only for a speaker whose reference selection changed", () => {
  const root = workspaceDirectory(inheritedReferenceIdentity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(inheritedReferenceIdentity);
    const base = story();
    base.content[0].VoiceJp = "https://example.test/old-0.mp3";
    base.content[1].ScriptKr = "1;다른;00;대사";
    base.content[1].TextJp = "別の台詞。";
    base.content[1].TextJpVoice = "別の台詞。";
    base.content[1].VoiceJp = "https://example.test/old-1.mp3";
    initializeProduction(workspace.id, base, {
      source: "test", baseline: { adopted: true, preservedVoiceIndices: [0, 1] },
    }, { approveCnBaseline: true, approveVoiceScriptBaseline: true });
    recordSpeakerScan(workspace.id, ["테스트", "다른"].map(stableKey => ({
      stableKey, sourceSpeaker: stableKey, available: true, requiresHuman: false,
      resolution: { type: "character", stableKey, characterName: stableKey },
    })));
    writeReferenceArtifact(workspace.id, { 테스트: ["clip-1"], 다른: ["clip-a"] }, { source: "automatic" });
    assert.deepEqual(productionTtsIndices(getProduction(workspace.id), base), []);
    writeReferenceArtifact(workspace.id, { 테스트: ["clip-2"], 다른: ["clip-a"] }, { source: "human-fine-tune" });
    const production = getProduction(workspace.id);
    assert.deepEqual(production.voice.references.regenerateSpeakers, ["테스트"]);
    assert.deepEqual(productionTtsIndices(production, base), [0]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('silent character resolution skips only its dialogue, preserves tracks and restores without losing manual line skips', () => {
  const identity = { type:'other', storyId:'999999999910' };
  const root=workspaceDirectory(identity);
  fs.rmSync(root,{recursive:true,force:true});
  try {
    const workspace=ensureWorkspace(identity);
    const base={GroupId:Number(identity.storyId),content:[
      {ScriptKr:'1;new;00;hello\n2;other;00',TextJp:'こんにちは。',TextCn:'你好。',TextJpVoice:'[happy]こんにちは。',VoiceJp:'https://example.test/0.mp3'},
      {ScriptKr:'2;other;00;reply\n1;new;00',TextJp:'はい。',TextCn:'好的。',TextJpVoice:'はい。',VoiceJp:''},
      {ScriptKr:'#na;new;more',TextJp:'先生。',TextCn:'老师。',TextJpVoice:'先生。',VoiceJp:'https://example.test/2.mp3'},
    ]};
    initializeProduction(workspace.id,base,{source:'test'},{approveCnBaseline:true,approveVoiceScriptBaseline:true});
    recordSpeakerScan(workspace.id,[
      {stableKey:'new',sourceSpeaker:'new',requiresHuman:true,reason:'japanese-voice-missing',resolution:null},
      {stableKey:'other',sourceSpeaker:'other',requiresHuman:false,resolution:{type:'character',stableKey:'other',characterName:'other'}},
    ]);
    setVoiceScriptSkip(workspace.id,1,true);
    const before=getProduction(workspace.id);
    updateSpeakerResolution(workspace.id,'new',{type:'silent'},'未上线，暂无参考音');
    const current=getProduction(workspace.id);
    assert.equal(current.voice.speakers.ready,true);
    assert.deepEqual(current.voice.script.speakerSkippedIndices,[0,2]);
    assert.deepEqual(current.voice.script.effectiveSkippedIndices,[0,1,2]);
    assert.equal(current.voice.script.digest,before.voice.script.digest);
    assert.equal(current.cn.digest,before.cn.digest);
    const prepared=prepareProductionVoiceInput(workspace);
    assert.equal(prepared.story.content[0].TextJpVoice,'');
    assert.equal(prepared.story.content[2].TextJpVoice,'');
    assert.equal(prepared.story.content[1].TextJpVoice,'はい。');
    assert.equal(current.story[0].TextJpVoice,'[happy]こんにちは。');
    assert.equal(productionInputStory(workspace.id).content[0].VoiceJp,'');
    assert.deepEqual(productionTtsIndices(current,base),[]);
    updateSpeakerResolution(workspace.id,'new',{type:'character',stableKey:'new',characterName:'新角色'});
    const restored=getProduction(workspace.id);
    assert.deepEqual(restored.voice.script.speakerSkippedIndices,[]);
    assert.deepEqual(restored.voice.script.effectiveSkippedIndices,[1]);
    assert.equal(productionInputStory(workspace.id).content[0].VoiceJp,base.content[0].VoiceJp);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('scenario voice aliases require matching portrait and Spine and one named target', () => {
  const character = (key, NameKR, NameJP, id) => ({
    CharacterName: getPlayerCharacterId(key), NameKR, NameJP,
    SmallPortrait: `UIs/01_Common/01_Character/Student_Portrait_${id}`,
    SpinePrefabName: `UIs/03_Scenario/02_Character/CharacterSpine_${id}`,
  });
  const alias = character('카논 안대', '안대를 한 소녀', '眼帯の少女', 'CH0341');
  const canon = character('카논', '카논', 'カノン', 'CH0341');
  const other = character('우라라', '우라라', 'ウララ', 'CH0340');
  const resolve = scenarioVoiceAliases([alias, canon, other]);
  assert.equal(resolve('카논 안대'), '카논');
  assert.equal(resolve('카논'), undefined);
  assert.equal(resolve('???'), undefined);
  assert.equal(scenarioVoiceAliases([alias, canon, { ...other, SmallPortrait: alias.SmallPortrait }])('카논 안대'), '카논');
  assert.equal(scenarioVoiceAliases([
    alias, canon, { ...other, SmallPortrait: alias.SmallPortrait, SpinePrefabName: alias.SpinePrefabName },
  ])('카논 안대'), undefined);
});

test('an unknown line mapped to a named NPC uses the same NPC identity', () => {
  const identity = { type: 'other', storyId: '999999999925' };
  const workspace = ensureWorkspace(identity);
  try {
    initializeProduction(workspace.id, { GroupId: Number(identity.storyId), content: [
      { ScriptKr: '#na;???;test', TextJp: 'こんにちは。', TextJpVoice: 'こんにちは。' },
      { ScriptKr: '#na;마이;test', TextJp: 'はい。', TextJpVoice: 'はい。' },
    ] }, { source: 'test' }, { approveVoiceScriptBaseline: true });
    recordSpeakerScan(workspace.id, [
      { stableKey: 'line:0', storyIndex: 0, sourceSpeaker: '???', reason: 'unknown-speaker',
        resolution: { type: 'character', stableKey: '마이', characterName: '舞' } },
      { stableKey: '마이', sourceSpeaker: '마이', resolution: { type: 'npc' } },
    ]);
    const { config } = prepareProductionVoiceInput(workspace);
    assert.equal(config.lines[0].resolution, 'anonymous');
    assert.equal(config.lines[0].resolvedSpeaker, '마이');
    assert.equal(config.lines[1].resolution, 'anonymous');

    // Mapping the named NPC to itself should also work when the catalog
    // confirms that it has no downloadable Japanese voice.
    recordSpeakerScan(workspace.id, [
      { stableKey: 'line:0', storyIndex: 0, sourceSpeaker: '???', reason: 'unknown-speaker',
        resolution: { type: 'character', stableKey: '테스트', characterName: '测试无声角色' } },
      { stableKey: '테스트', sourceSpeaker: '마이', characterName: '测试无声角色', available: false,
        reason: 'download-source-missing',
        resolution: { type: 'character', stableKey: '테스트', characterName: '测试无声角色' } },
    ]);
    const fallback = prepareProductionVoiceInput(workspace);
    assert.deepEqual(fallback.config.lines.map(line => [line.storyIndex, line.resolution, line.resolvedSpeaker]), [
      [0, 'anonymous', '테스트'],
      [1, 'anonymous', '테스트'],
    ]);

    recordSpeakerScan(workspace.id, [
      { stableKey: '마이', sourceSpeaker: '마이', aliasTarget: '테스트',
        characterName: '测试无声角色', available: false, reason: 'download-source-missing',
        resolution: { type: 'character', stableKey: '테스트', characterName: '测试无声角色' } },
    ]);
    const aliasOnly = prepareProductionVoiceInput(workspace);
    assert.equal(aliasOnly.config.lines[0].resolvedSpeaker, '테스트');
    assert.equal(aliasOnly.config.lines[0].resolution, 'anonymous');
    assert.match(aliasOnly.story.content[1].ScriptKr, /;마이;/u);
    assert.deepEqual(listNpcVoices(workspace.id).map(voice => [voice.characterName, voice.sourceSpeaker]), [
      ['测试无声角色', '마이'],
    ]);
    assert.equal(npcVoiceOptions(workspace.id, '마이').options.speaker, '테스트');
  } finally { fs.rmSync(workspaceDirectory(identity), { recursive: true, force: true }); }
});

test('production scan resolves missing-voice aliases and defaults unavailable or ambiguous GameKee entries to NPC', async t => {
  const identity = { type: 'other', storyId: '999999999926' };
  const workspace = ensureWorkspace(identity);
  t.after(() => fs.rmSync(workspaceDirectory(identity), { recursive: true, force: true }));
  initializeProduction(workspace.id, { GroupId: Number(identity.storyId), content: [
    { ScriptKr: '#na;카논 안대;test', TextJp: 'こんにちは。' },
    { ScriptKr: '#na;와일드헌트 학생 A;test', TextJp: 'はい。' },
    { ScriptKr: '#na;학생;test', TextJp: 'こんにちは。' },
  ] }, { source: 'test' });
  const scan = await productionSpeakerScan(workspace, {
    scanAvailability: async () => [{
      stableKey: '카논 안대', aliasTarget: '카논', characterName: 'カノン',
      available: false, reason: 'download-source-missing',
    }, {
      stableKey: '와일드헌트 학생 A', characterName: '狂猎学生A',
      available: false, reason: 'download-source-no-version',
    }, {
      stableKey: '학생', characterName: '学生',
      available: false, reason: 'download-source-ambiguous',
    }],
  });
  assert.equal(scan.automatic, 3);
  assert.equal(scan.requiresHuman, 0);
  const [item, npc, ambiguous] = getProduction(workspace.id).voice.speakers.items;
  assert.deepEqual(item.resolution, { type: 'character', stableKey: '카논', characterName: 'カノン' });
  assert.deepEqual(npc.resolution, { type: 'npc' });
  assert.deepEqual(ambiguous.resolution, { type: 'npc' });
  updateSpeakerResolution(workspace.id, '학생', { type: 'silent' });
  assert.deepEqual(getProduction(workspace.id).voice.speakers.items[2].resolution, { type: 'silent' });
});

test('line-scoped silence does not mute other question-mark speakers', () => {
  const story={content:[{ScriptKr:'#na;???;one'},{ScriptKr:'#na;???;two'}]};
  assert.deepEqual(silentSpeakerIndices(story,[{storyIndex:0,sourceSpeaker:'???',resolution:{type:'silent'}}]),[0]);
});

test('an entirely silent cast completes the voice stage and assembly without synthesis or stale failed-task gates', () => {
  const identity={type:'other',storyId:'999999999911'};
  const root=workspaceDirectory(identity);
  fs.rmSync(root,{recursive:true,force:true});
  try {
    const workspace=ensureWorkspace(identity);
    const base=story();base.content[1]={...base.content[1],ScriptKr:'1;other;00;reply',TextJp:'はい。',TextJpVoice:'はい。',VoiceJp:'https://example.test/old.mp3'};
    initializeProduction(workspace.id,base,{source:'test'},{approveCnBaseline:true,approveVoiceScriptBaseline:true});
    recordSpeakerScan(workspace.id,['테스트','other'].map(key=>({stableKey:key,sourceSpeaker:key,requiresHuman:true,reason:'japanese-voice-missing',resolution:null})));
    updateSpeakerResolutions(workspace.id,['테스트','other'],{type:'silent'});
    assert.equal(productionReferencePrepare(workspace).speakers,0);
    const manifest=getProduction(workspace.id).voice.tts.manifestPath;
    fs.mkdirSync(path.dirname(manifest),{recursive:true});
    fs.writeFileSync(manifest,JSON.stringify({tasks:{0:{index:0,status:'FAILED'},1:{index:1,status:'FAILED'}}}));
    const result=productionTts(workspace);
    assert.equal(result.reusedExistingVoice,true);
    assert.equal(result.voicedRows,0);
    const current=getProduction(workspace.id);
    assert.equal(current.voice.tts.voiceStoryReady,true);
    assert.equal(current.voice.tts.total,0);
    assert.equal(current.voice.references.ready,true);
    const assembled=buildProductionStory(workspace.id);
    assert.equal(assembled.assembly.current,true);
    const artifact=JSON.parse(fs.readFileSync(assembled.paths.assemblyStory,'utf8'));
    assert.deepEqual(artifact.content.map(row=>row.VoiceJp),['','']);
    assert.deepEqual(artifact.content.map(row=>row.TextJp),base.content.map(row=>row.TextJp));
    assert.deepEqual(artifact.content.map(row=>row.ScriptKr),base.content.map(row=>row.ScriptKr));
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test("assembly carries source-audio gain from the voice output instead of the base story", () => {
  const identity = { type: "other", storyId: "999999999917" };
  const root = workspaceDirectory(identity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(identity);
    const base = story();
    base.content[0].VoiceJp = "https://example.test/source.mp3";
    initializeProduction(workspace.id, base, { source: "test", baseline: { adopted: true, preservedVoiceIndices: [0] } }, { approveCnBaseline: true, approveVoiceScriptBaseline: true });
    productionTts(workspace);
    const current = getProduction(workspace.id);
    const voicePath = path.join(current.paths.root, "tracks/voice/tts/story-with-voice.json");
    const output = JSON.parse(fs.readFileSync(voicePath, "utf8"));
    output.content[0].VoiceJpGainDb = 6;
    fs.writeFileSync(voicePath, JSON.stringify(output));
    const assembled = buildProductionStory(workspace.id);
    const artifact = JSON.parse(fs.readFileSync(assembled.paths.assemblyStory, "utf8"));
    assert.equal(artifact.content[0].VoiceJpGainDb, 6);
    assert.equal(artifact.content[1].VoiceJpGainDb, 0);
    const manifestPath = getProduction(workspace.id).voice.tts.manifestPath;
    const manifest = { tasks: { 0: { index: 0, speaker: "A", playbackGainDb: 6 } } };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const paths = { root: current.paths.root };
    saveVoiceVolume(paths, manifest, { scope: "speaker", speakerKey: "A", gainDb: 2 });
    saveVoiceVolume(paths, manifest, { scope: "line", index: 0, gainDb: -1 });
    assert.equal(getProduction(workspace.id).voice.tts.voiceStoryReady, true);
    assert.equal(getProduction(workspace.id).assembly.current, false);
    const adjusted = buildProductionStory(workspace.id);
    assert.equal(adjusted.assembly.current, true);
    assert.equal(JSON.parse(fs.readFileSync(adjusted.paths.assemblyStory)).content[0].VoiceJpGainDb, 7);
    assert.equal(JSON.parse(fs.readFileSync(voicePath)).content[0].VoiceJpGainDb, 6);
    saveVoiceVolume(paths, manifest, { scope: "speaker", speakerKey: "A", gainDb: 0 });
    saveVoiceVolume(paths, manifest, { scope: "line", index: 0, gainDb: 0 });
    assert.equal(getProduction(workspace.id).assembly.current, false);
    const restored = buildProductionStory(workspace.id);
    assert.equal(restored.assembly.current, true);
    assert.equal(JSON.parse(fs.readFileSync(restored.paths.assemblyStory)).content[0].VoiceJpGainDb, 6);

  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("recording defaults preserve valid choices and legacy metadata while filling missing or invalid defaults", () => {
  const stored = { defaultSelectionGroups: { 0: 2, 10: 99 }, checkedSelectionKeys: ["0:1"], updatedAt: "previous" };
  const choices = [0, 10, 20].map(index => ({ index, options: [{ selectionGroup: -1 }, { selectionGroup: 1 }, { selectionGroup: 2 }] }));
  assert.deepEqual(resolveRecordingBranches(stored, choices), {
    ...stored, defaultSelectionGroups: { 0: 2, 10: 1, 20: 1 },
  });
  assert.deepEqual(stored.defaultSelectionGroups, { 0: 2, 10: 99 });
  assert.deepEqual(resolveRecordingBranches(stored, []), stored);
});


test("collective inference stays pending until saved; batch defaults and rescans preserve choices", () => {
  const identity = { type: "other", storyId: "999999999921" };
  const root = workspaceDirectory(identity);
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const workspace = ensureWorkspace(identity);
    initializeProduction(workspace.id, story(), { source: "test" });
    const items = ["high", "medium", "low"].map((confidence, index) => ({
      stableKey: `line:${index}`, sourceSpeaker: "일동", storyIndices: [index],
      requiresHuman: true, reason: "collective-speaker", resolution: null,
      inference: { confidence, members: confidence === "low" ? [] : ["요시미", "나츠"], reason: "test" },
    }));
    recordSpeakerScan(workspace.id, items);
    assert.equal(getProduction(workspace.id).voice.speakers.unresolvedCount, 3);
    assert.ok(getProduction(workspace.id).voice.speakers.items.every(item => item.resolution === null));
    runInlineAction(workspace, "production-speakers-default-npc");
    let saved = getProduction(workspace.id).voice.speakers;
    assert.equal(saved.ready, true);
    assert.deepEqual(saved.items.map(item => item.resolution.type), ["collective", "npc", "npc"]);
    assert.equal(saved.items[1].inference.confidence, "medium");
    updateSpeakerResolution(workspace.id, "line:0", { type: "silent" }, "manual override");
    recordSpeakerScan(workspace.id, items);
    saved = getProduction(workspace.id).voice.speakers;
    assert.deepEqual(saved.items.map(item => item.resolution.type), ["silent", "npc", "npc"]);
    assert.deepEqual(saved.items[1].inference.members, ["요시미", "나츠"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
