import assert from "node:assert/strict";
import test from "node:test";
import { buildPreferredCharacterNameMap, enrichAndMergeCharacterRows } from "./ba-character-catalog.mjs";

const students = [{ name: { jp: "セリナ", cn: "芹奈" } }];
const characters = [
  { name: "芹娜", name_alias: "芹奈,セリナ" },
  { name: "柯伊", name_alias: "ケイ,凯伊,Kei" },
  { name: "䌷", name_alias: "纺,紬,tsumugi" },
];

test("manual student names win; GameKee canonical names are the fallback", () => {
  const rows = [{ NameJP: "セリナ" }, { NameJP: "ケイ" }, { NameJP: "ツムギ" }];
  const map = buildPreferredCharacterNameMap(students, characters, rows);
  assert.equal(map.get("セリナ"), "芹奈");
  assert.equal(map.get("ケイ"), "柯伊");
  assert.equal(map.get("ツムギ"), "䌷");
  assert.equal(buildPreferredCharacterNameMap([{ name: { jp: "ケイ", cn: "用户修订" } }], characters, rows).get("ケイ"), "用户修订");
});

test("corrects nonempty legacy names across IDs while preserving identity and latest artwork", () => {
  const player = [
    { CharacterName: 1, NameJP: "セリナ", NameCN: "芹娜", SpinePrefabName: "old" },
    { CharacterName: 2, NameJP: "セリナ", NameCN: "旧译" },
    { CharacterName: 3, NameJP: "ケイ", NameCN: "Kei" },
    { CharacterName: 4, NameJP: "ツムギ", NameCN: "绸" },
    { CharacterName: 5, NameJP: "未収録", NameCN: "保留" },
  ];
  const result = enrichAndMergeCharacterRows([{ CharacterName: 1, NameJP: "セリナ", SpinePrefabName: "latest" }], player, students, characters);
  assert.deepEqual(result.map(row => row.NameCN), ["芹奈", "芹奈", "柯伊", "䌷", "保留"]);
  assert.equal(result[0].SpinePrefabName, "latest");
  assert.equal(result[0].CharacterName, 1);
  assert.equal(player[0].NameCN, "芹娜");
});

test("ambiguous GameKee aliases cannot replace an existing name", () => {
  const row = { CharacterName: 1, NameJP: "テスト", NameCN: "保留" };
  const ambiguous = [{ name: "甲", name_alias: "テスト" }, { name: "乙", name_alias: "テスト" }];
  assert.equal(enrichAndMergeCharacterRows([], [row], [], ambiguous)[0].NameCN, "保留");
});

test("uses curated character names for the player's real names and story aliases", () => {
  const rows = ["カノン", "眼帯の少女", "サヨ", "怖そうな寮監隊員", "トリニティ"]
    .map((NameJP, CharacterName) => ({ CharacterName, NameJP }));
  const gameKee = [{ name: "紗世", name_alias: "サヨ" }];
  assert.deepEqual(enrichAndMergeCharacterRows(rows, [], [], gameKee).map(row => row.NameCN), [
    "卡农", "眼罩少女", "小城小夜", "一脸凶相的舍监队员", undefined,
  ]);
  const student = { name: { jp: "サヨ", cn: "手动译名" } };
  assert.equal(enrichAndMergeCharacterRows(rows, [], [student], gameKee)[2].NameCN, "手动译名");
});

test('repairs stale Rin names without changing Karin, IDs, source names or manual priority', () => {
  const rows = [
    { CharacterName: 1, NameJP: 'リン', NameCN: '花凛', NameTW: '琳' },
    { CharacterName: 2, NameJP: 'カリン', NameCN: '花凛' },
  ];
  const characters = [{ name: '花凛', name_alias: 'カリン,Karin' }, { name: '凛', name_alias: '学生,琳' }];
  assert.deepEqual(enrichAndMergeCharacterRows([], rows, [], characters), [
    { CharacterName: 1, NameJP: 'リン', NameCN: '凛', NameTW: '琳' },
    { CharacterName: 2, NameJP: 'カリン', NameCN: '花凛' },
  ]);
  assert.equal(enrichAndMergeCharacterRows([], rows, [], [])[0].NameCN, '凛');
  assert.equal(buildPreferredCharacterNameMap([{ name: { jp: 'リン', cn: '手动修订' } }], characters, rows).get('リン'), '手动修订');
});
