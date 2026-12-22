import assert from "node:assert/strict";
import test from "node:test";

import {
  extractIllustratedBookVoiceLines,
  extractVoiceLines,
  fetchContentJson,
  GameKeeContentUnavailableError,
  GameKeeAmbiguousCharacterError,
  searchCharacter,
  searchCharacterWithStudentAliases,
} from "./download-ba-character.mjs";

test("distinguishes a GameKee entry without published versions from a lookup failure", async () => {
  const empty = async () => ({ code: 0, data: [] });
  const failed = async () => ({ code: 503, data: null });
  await assert.rejects(fetchContentJson(674840, { request: empty }), GameKeeContentUnavailableError);
  await assert.rejects(fetchContentJson(674840, { request: failed }), error =>
    !(error instanceof GameKeeContentUnavailableError) && /无法获取版本列表/u.test(error.message));
});

test('Rin resolves independently from Karin and partial suffixes cannot identify characters', () => {
  const karin = { name: '花凛', name_alias: 'カリン,Karin,黑皮女仆' };
  const rin = { name: '凛', name_alias: '学生,琳' };
  const characters = [karin, rin, { name: '测试', name_alias: 'ミユキ' }];
  assert.equal(searchCharacter(characters, 'リン'), rin);
  assert.equal(searchCharacter(characters, '七神凛'), rin);
  assert.equal(searchCharacter(characters, 'カリン'), karin);
  assert.equal(searchCharacter([karin], 'リン'), null);
  assert.equal(searchCharacter(characters, 'ユキ'), null);
  assert.equal(searchCharacter(characters, 'Karin'), karin);
  assert.equal(searchCharacter(characters, '黑皮女仆'), karin);
});

test("resolves Manami's project and multilingual names to the exact GameKee entry", () => {
  const manami = { name: "学美", name_alias: "议长", content_id: 730560 };
  const other = { name: "美", name_alias: "ミナミ" };
  for (const name of ["真奈美", "雲類鷲マナミ", "マナミ", "우루와시 마나미", "마나미", "学美"]) {
    assert.equal(searchCharacterWithStudentAliases([manami, other], name), manami);
  }
  assert.equal(searchCharacterWithStudentAliases([manami, other], "奈美"), null);
});

test("does not infer a reference voice when student aliases resolve to distinct GameKee entries", () => {
  const student = { name: { cn: "甲" }, nickname: ["乙", "丙"] };
  const characters = [{ name: "乙", content_id: 1 }, { name: "丙", content_id: 2 }];
  assert.equal(searchCharacterWithStudentAliases(characters, "甲", [student]), null);
});

test("identifies ambiguous exact GameKee aliases without choosing an arbitrary character", () => {
  const characters = [{ name: "凛", name_alias: "学生" }, { name: "葵", name_alias: "学生" }];
  assert.throws(() => searchCharacterWithStudentAliases(characters, "学生", []), GameKeeAmbiguousCharacterError);
});

function editor(...paragraphs) {
  return {
    type: "simpleEditor",
    data: paragraphs.map(text => ({
      type: "paragraph",
      children: [{ text }],
    })),
  };
}

function audioSection() {
  return {
    type: "audio-info",
    data: {
      title: "角色台词及语音",
      tabs: [
        { key: "jp", label: "日配" },
        { key: "old-jp", label: "旧版日配" },
        { key: "cn", label: "国配" },
      ],
      list: [
        {
          filterTabKey: "jp",
          title: "通常",
          content: [
            {
              key: "current",
              audio: "//example.test/current.ogg",
              name: editor("日程进入1"),
              desc: editor(
                "ここでは先生がスケジュールを決められます！",
                "老师能在这里决定日程！",
              ),
            },
          ],
        },
        {
          filterTabKey: "old-jp",
          title: "通常",
          content: [{
            key: "old",
            audio: "//example.test/old.ogg",
            name: editor("旧版"),
            desc: editor("古い音声です。"),
          }],
        },
      ],
    },
  };
}

test("extracts current Japanese illustrated-book audio and separates translations", () => {
  const lines = extractIllustratedBookVoiceLines([{
    type: "illustrated-book",
    data: [audioSection()],
  }]);

  assert.deepEqual(lines, [{
    category: "通常",
    name: "日程进入1",
    textJp: "ここでは先生がスケジュールを決められます！",
    textCn: "老师能在这里决定日程！",
    textCnDub: "",
    audioJp: "//example.test/current.ogg",
    audioCn: "",
    audioKr: "",
  }]);
});

test("deduplicates repeated illustrated-book audio sections by audio URL", () => {
  const section = audioSection();
  const outerSection = structuredClone(section);
  outerSection.data.list[0].content[0].desc = "";
  const content = [
    {
      type: "illustrated-book",
      data: [{
        ...outerSection,
        nested: structuredClone(section),
      }],
    },
  ];

  assert.equal(extractVoiceLines(content).length, 1);
});

test("keeps the legacy baseData voice parser", () => {
  const cell = (value, type = "text", extra = {}) => ({ value, type, ...extra });
  const baseData = [
    [cell("配音语言", "text", { isGlobal: true })],
    [],
    [
      cell("通常", "text", { isGlobal: true }),
      cell("登录"),
      cell("こんにちは"),
      cell("你好"),
      cell("//example.test/legacy.ogg", "audio"),
    ],
  ];

  assert.equal(
    extractVoiceLines({ baseData })[0].audioJp,
    "//example.test/legacy.ogg",
  );
});

test("extracts NPC audio with per-clip language labels instead of tabs", () => {
  const content = [{ type: "audio-info", data: {
    title: "台词语音（编辑中）", tabs: [], isShowTabs: false,
    list: [{ title: editor("np0035_academy_in_1"), filterTabKey: null, content: [
      { name: editor("日配"), audio: "//example.test/plana-jp.ogg", desc: editor("おかえりなさい、先生。", "お仕事を選んでください。") },
      { name: editor("中配"), audio: "", desc: editor("暂未实装") },
      { name: editor("韩配"), audio: "//example.test/plana-kr.ogg", desc: editor("선생님") },
    ] }],
  } }];
  const lines = extractVoiceLines(content);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].name, "np0035_academy_in_1");
  assert.equal(lines[0].audioJp, "//example.test/plana-jp.ogg");
  assert.equal(lines[0].textJp, "おかえりなさい、先生。\nお仕事を選んでください。");
  assert.equal(lines[0].textCn, "");
  assert.deepEqual(extractVoiceLines([{ type: "audio-info", data: { tabs: [], list: [{title: editor("unknown"), content:[{name:editor("韩配"), audio:"//example.test/kr.ogg",desc:editor("한국어")}]}] } }]), []);
});
