import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildPrompt,
  proofreadStoryTextCnWithLlm,
  translateMissingSpeakerNames,
  validateProofreadBatch,
} from "./proofread-text-cn-with-llm.mjs";

test("localizes a named speaker once while retaining official names and the script key", async () => {
  const story = { content: [{ ScriptKr: "#na;불법 경매상;대사" }] };
  const glossary = { storyCharacters: [
    { scriptSpeaker: "불법 경매상", nameJp: "違法競売人", nameCn: "" },
    { scriptSpeaker: "우라라", nameJp: "ウララ", nameCn: "乌拉拉" },
  ] };
  let calls = 0;
  const options = {
    ai: { responses: { create: async request => {
      calls++;
      assert.match(request.input, /違法競売人/u);
      assert.doesNotMatch(request.input, /ウララ/u);
      return { output_text: JSON.stringify({ speakers: [
        { scriptSpeaker: "불법 경매상", nameCn: "非法拍卖人" },
        { scriptSpeaker: "우라라", nameCn: "错误覆盖" },
      ] }) };
    } } },
    model: "model", mappings: new Map(), jpMappings: new Map(), logger: console,
  };
  const units = [{ speaker: "불법 경매상", textJp: "さあ、始めよう。" }, { speaker: "우라라" }];
  await translateMissingSpeakerNames(story, units, glossary, options);
  await translateMissingSpeakerNames(story, units, glossary, options);
  assert.deepEqual({ ...story.speakerNamesCn }, { "불법 경매상": "非法拍卖人" });
  assert.equal(glossary.storyCharacters[0].nameCn, "非法拍卖人");
  assert.equal(glossary.storyCharacters[1].nameCn, "乌拉拉");
  assert.equal(story.content[0].ScriptKr, "#na;불법 경매상;대사");
  assert.equal(calls, 1);
});

const batch = [
  {
    index: 12,
    textCn: "千，和纱酱！？\n我们只是想要……！",
  },
  {
    index: 18,
    textCn: "[s1]第一项[/s]\n[ruby=きょうやま]杏山[/ruby]和纱",
  },
];

test("accepts a contextual name-fragment correction with structure intact", () => {
  const items = validateProofreadBatch({
    items: [
      {
        index: 12,
        TextCn: "和，和纱酱！？\n我们只是想要……！",
        issueTypes: ["character-name consistency"],
        rationale: "The repeated fragment belongs to the same character name.",
      },
      {
        index: 18,
        TextCn: batch[1].textCn,
        issueTypes: [],
        rationale: "",
      },
    ],
  }, batch);

  assert.equal(items[0].TextCn, "和，和纱酱！？\n我们只是想要……！");
});

test("rejects a response that omits a target row", () => {
  assert.throws(
    () => validateProofreadBatch({ items: [] }, batch),
    /Expected 2 items/u,
  );
});

test("rejects changed line breaks", () => {
  assert.throws(
    () => validateProofreadBatch({
      items: [
        {
          index: 12,
          TextCn: "和，和纱酱！？我们只是想要……！",
          issueTypes: ["character-name consistency"],
          rationale: "",
        },
        {
          index: 18,
          TextCn: batch[1].textCn,
          issueTypes: [],
          rationale: "",
        },
      ],
    }, batch),
    /Line-break count changed/u,
  );
});

test("rejects changed player markup", () => {
  assert.throws(
    () => validateProofreadBatch({
      items: [
        {
          index: 12,
          TextCn: batch[0].textCn,
          issueTypes: [],
          rationale: "",
        },
        {
          index: 18,
          TextCn: "第一项\n杏山和纱",
          issueTypes: ["formatting"],
          rationale: "",
        },
      ],
    }, batch),
    /Player markup changed/u,
  );
});

test("exposes current TextCn only on target rows, not story context", () => {
  const prompt = JSON.parse(buildPrompt({
    story: { GroupId: 1, translator: "source" },
    textUnits: [{
      index: 12,
      role: "dialogue",
      speaker: "speaker",
      textJp: "日本語",
      textTw: "繁中",
      textCn: "可能有误的简中",
      scriptKr: "speaker;dialogue",
    }],
    glossary: {},
    batch: [{
      index: 12,
      role: "dialogue",
      speaker: "speaker",
      textJp: "日本語",
      textTw: "繁中",
      textCn: "可能有误的简中",
      scriptKr: "speaker;dialogue",
    }],
    context: [{
      index: 12,
      role: "dialogue",
      speaker: "speaker",
      TextJp: "日本語",
      TextTw: "繁中",
      isTarget: true,
    }],
  }));
  assert.equal("currentTextCn" in prompt.globalStoryOutline[0], false);
  assert.equal("currentTextCn" in prompt.localContext[0], false);
  assert.equal(prompt.targetLines[0].currentTextCn, "可能有误的简中");
});

test("rejects punctuation style normalization", () => {
  assert.throws(
    () => validateProofreadBatch({
      items: [
        {
          index: 12,
          TextCn: "凯茜·帕鲁格！？\n我们只是想要……！",
          issueTypes: ["punctuation"],
          rationale: "",
        },
        {
          index: 18,
          TextCn: "[s1]第一项[/s]\n[ruby=きょうやま]杏山[/ruby]和纱",
          issueTypes: [],
          rationale: "",
        },
      ],
    }, [
      { index: 12, textCn: "凯茜．帕鲁格！？\n我们只是想要……！" },
      {
        index: 18,
        textCn: "[s1]第一项[/s]\n[ruby=きょうやま]杏山[/ruby]和纱",
      },
    ]),
    /Punctuation style changed/u,
  );
});

test("runs two independent proofreading passes by default", async () => {
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cn-proofread-test-"));
  const seenPrompts = [];
  const ai = {
    responses: {
      async create(request) {
        seenPrompts.push(request.input);
        const currentTextCn = JSON.parse(request.input)
          .targetLines[0].currentTextCn;
        return {
          output_text: JSON.stringify({
            items: [{
              index: 0,
              TextCn: currentTextCn === "他来了。" ? "她来了。" : currentTextCn,
              issueTypes: currentTextCn === "他来了。" ? ["wrong pronoun"] : [],
              rationale: currentTextCn === "他来了。" ? "指代女性学生。" : "",
            }],
          }),
        };
      },
    },
  };
  const Type = {
    OBJECT: "OBJECT",
    ARRAY: "ARRAY",
    INTEGER: "INTEGER",
    STRING: "STRING",
  };
  const story = {
    GroupId: 1,
    proofreader: "",
    content: [{
      TextJp: "彼女が来た。",
      TextTw: "他來了。",
      TextCn: "他来了。",
      ScriptKr: "",
    }],
  };
  try {
    const result = await proofreadStoryTextCnWithLlm(story, {
      ai,
      Type,
      characterNameMappings: new Map(),
      cacheRoot,
      refreshCache: true,
      logger: { log() {}, warn() {} },
    });
    assert.equal(seenPrompts.length, 2);
    assert.match(seenPrompts[0], /"currentTextCn": "他来了。"/u);
    assert.match(seenPrompts[1], /"currentTextCn": "她来了。"/u);
    assert.equal(story.content[0].TextCn, "她来了。");
    assert.equal(result.passes, 2);
    assert.equal(result.netChanges.length, 1);
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("cleans legacy headers before proofreading and removes headers returned by the model", async () => {
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cn-prefix-test-"));
  const story = {
    GroupId: 11040,
    content: [{
      ScriptKr: "1;세리카;04;대사",
      TextJp: "うう……",
      TextTw: "1;茜香;04;嗚，嗚嗚……",
      TextCn: "1;芹香;04;呜，呜呜……",
      TextJpVoice: "[sad]うう……",
      VoiceJp: "existing.mp3",
    }],
  };
  const original = structuredClone(story.content[0]);
  const ai = { responses: { async create(request) {
    const prompt = JSON.parse(request.input);
    assert.doesNotMatch(request.input, /1;(?:茜香|芹香);04;/u);
    assert.equal(prompt.targetLines[0].currentTextCn, "呜，呜呜……");
    return { output_text: JSON.stringify({ items: [{
      index: 0, TextCn: "1;芹香;04;呜，呜呜……", issueTypes: [], rationale: "",
    }] }) };
  } } };
  try {
    const result = await proofreadStoryTextCnWithLlm(story, {
      ai,
      Type: { OBJECT: "OBJECT", ARRAY: "ARRAY", INTEGER: "INTEGER", STRING: "STRING" },
      passes: 1,
      characterNameMappings: new Map(),
      cacheRoot,
      refreshCache: true,
      logger: { log() {}, warn() {} },
    });
    assert.deepEqual(story.content[0], { ...original, TextCn: "呜，呜呜……" });
    assert.equal(result.deterministicSubtitleRows, 1);
    assert.equal(result.netChanges.length, 1);
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("translates JP-only rows on pass 1 and proofreads them on pass 2", async () => {
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jp-translate-test-"));
  const seenPrompts = [];
  const ai = {
    responses: {
      async create(request) {
        seenPrompts.push(JSON.parse(request.input));
        const currentTextCn = JSON.parse(request.input)
          .targetLines[0].currentTextCn;
        return {
          output_text: JSON.stringify({
            items: [{
              index: 0,
              TextCn: !currentTextCn
                ? "[s] 第1话\n开往过去的列车"
                : "[s] 第1话\n开往过去的列车！",
              issueTypes: !currentTextCn ? ["jp-to-cn-translation"] : ["punctuation"],
              rationale: !currentTextCn ? "日译简初稿。" : "二校润色。",
            }],
          }),
        };
      },
    },
  };
  const Type = {
    OBJECT: "OBJECT",
    ARRAY: "ARRAY",
    INTEGER: "INTEGER",
    STRING: "STRING",
  };
  const story = {
    GroupId: 10055005,
    translator: "Blue Archive JP",
    proofreader: "",
    content: [{
      TextJp: "[s] 第1話\n[ruby=かこ]過去[/ruby]行きの列車",
      TextTw: "",
      TextCn: "",
      ScriptKr: ";第1話\n過去行きの列車;",
    }],
  };
  try {
    const result = await proofreadStoryTextCnWithLlm(story, {
      ai,
      Type,
      characterNameMappings: new Map(),
      jpCharacterNameMappings: new Map(),
      cacheRoot,
      refreshCache: true,
      logger: { log() {}, warn() {} },
    });
    assert.equal(seenPrompts.length, 2);
    assert.match(seenPrompts[0].task, /Translate Japanese TextJp/u);
    assert.deepEqual(seenPrompts[0].targetLines[0].requiredMarkupTokens, ["[s]"]);
    assert.equal(seenPrompts[0].targetLines[0].requiredLineBreakCount, 1);
    assert.match(seenPrompts[1].task, /Conservatively proofread/u);
    assert.equal(story.content[0].TextCn, "[s] 第1话\n开往过去的列车！");
    assert.match(story.proofreader, /JP->CN translation/u);
    assert.match(story.proofreader, /CN review/u);
    assert.equal(result.netChanges.length, 1);
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test('rejects untranslated Japanese in both translation and second-pass proofreading', () => {
  const textJp = 'あ、アイリに言われたからって、その……！';
  for (const textCn of ['', '虽、虽然是爱莉这么说的，那个……！']) {
    const input = [{ index: 76, textJp, textCn }];
    const result = text => ({ items: [{ index: 76, TextCn: text, issueTypes: [], rationale: '' }] });
    assert.throws(() => validateProofreadBatch(result(textJp), input), /Untranslated Japanese.*76/u);
    assert.equal(validateProofreadBatch(result('虽、虽然是爱莉这么说的，那个……！'), input)[0].index, 76);
  }
  // Shared Chinese/Japanese kanji and ruby readings are not whole-sentence leaks.
  assert.equal(validateProofreadBatch({ items: [{ index: 1, TextCn: '先生', issueTypes: [], rationale: '' }] }, [{ index: 1, textJp: '先生', textCn: '先生' }])[0].TextCn, '先生');
});
