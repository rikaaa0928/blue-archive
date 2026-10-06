import assert from "node:assert/strict";
import test from "node:test";
import { characterScriptPattern, DEFAULT_CHARACTER_FACE, setCharacterAtPosition } from "./characterScript.ts";

test("recognizes the PMC director entrance without a face", () => {
  const match = characterScriptPattern.exec("4;카이저 PMC 이사");
  assert.equal(match[1], "4");
  assert.equal(match[2], "카이저 PMC 이사");
  assert.equal(match[3] || DEFAULT_CHARACTER_FACE, "01");
  assert.equal(match[4], undefined);
});

test("preserves explicit face and spoken dialogue", () => {
  const match = characterScriptPattern.exec("5;아야네;06;请看这个。");
  assert.equal(match[1], "5");
  assert.equal(match[2], "아야네");
  assert.equal(match[3], "06");
  assert.equal(match[4], "请看这个。");
});

test("preserves an explicit face without dialogue", () => {
  const match = characterScriptPattern.exec("4;카이저 PMC 이사;01");
  assert.equal(match[3], "01");
  assert.equal(match[4], undefined);
});

test("accepts an empty face field without dropping dialogue", () => {
  const match = characterScriptPattern.exec("4;카이저 PMC 이사;;台词");
  assert.equal(match[3] || DEFAULT_CHARACTER_FACE, "01");
  assert.equal(match[4], "台词");
});

test("does not consume the following character effect as a face", () => {
  const match = characterScriptPattern.exec("4;카이저 PMC 이사\n#4;BLACK");
  assert.equal(match[0], "4;카이저 PMC 이사");
  assert.equal(match[3], undefined);
  assert.equal(match[4], undefined);
});

test("does not treat effects, narration, or invalid entrances as characters", () => {
  for (const script of ["#4;BLACK", "#4;em;[...]", "#na;???;台词", "0;角色", "6;角色", "4;"]) {
    assert.equal(characterScriptPattern.exec(script), null, script);
  }
});

function character(id, position, effects = [], face = "01") {
  return { CharacterName: id, position, effects, face, spineUrl: `spine/${id}`, highlight: false, signal: false };
}

test("Kayoko replaces the inherited director and retains the preceding BLACK effect", () => {
  const black = { type: "action", effect: "BLACK", async: false };
  const mutsuki = character(1, 2, [black]);
  const characters = [mutsuki, character(2, 4, [black])];
  setCharacterAtPosition(characters, character(3, 4, [], "02"));
  assert.equal(characters.length, 2);
  assert.equal(characters[0], mutsuki);
  assert.equal(characters[1].CharacterName, 3);
  assert.equal(characters[1].spineUrl, "spine/3");
  assert.equal(characters[1].face, "02");
  assert.deepEqual(characters[1].effects, [black]);
  characters.find(c => c.position === 4).effects.push({ type: "action", effect: "al", async: false });
  assert.deepEqual(characters[1].effects.map(e => e.effect), ["BLACK", "al"]);
});

test("Aru replaces inherited Ayane at position five instead of overlapping her", () => {
  const characters = [character(4, 5, [{ type: "action", effect: "BLACK", async: false }])];
  setCharacterAtPosition(characters, character(5, 5));
  assert.deepEqual(characters.map(c => c.CharacterName), [5]);
  assert.deepEqual(characters[0].effects.map(e => e.effect), ["BLACK"]);
});

test("repeated declarations keep one actor at the position and preserve intervening actions", () => {
  const characters = [];
  setCharacterAtPosition(characters, character(1, 2));
  characters[0].effects.push({ type: "action", effect: "shake", async: false });
  setCharacterAtPosition(characters, character(1, 2, [], "06"));
  assert.equal(characters.length, 1);
  assert.equal(characters[0].face, "06");
  assert.deepEqual(characters[0].effects.map(e => e.effect), ["shake"]);
});

test("entrances at different positions remain separate", () => {
  const characters = [];
  setCharacterAtPosition(characters, character(1, 2));
  setCharacterAtPosition(characters, character(2, 4));
  assert.deepEqual(characters.map(c => c.position), [2, 4]);
});
