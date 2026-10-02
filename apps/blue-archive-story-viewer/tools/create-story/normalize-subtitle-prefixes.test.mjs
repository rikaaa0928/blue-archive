import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeStorySubtitlePrefixes,
  normalizeSubtitleText,
} from "./normalize-subtitle-prefixes.mjs";

test("removes character headers without changing subtitle markup or newlines", () => {
  const source = "1;茜香;04;……啊，嗚哇！\r\n  3;茜香;11;[ruby=せりか]芹香[/ruby]！#n继续。\n[s1]选项";
  const expected = "……啊，嗚哇！\r\n  [ruby=せりか]芹香[/ruby]！#n继续。\n[s1]选项";
  assert.equal(normalizeSubtitleText(source), expected);
  assert.equal(normalizeSubtitleText(expected), expected);
});

test("preserves ordinary semicolons, incomplete headers and other player tags", () => {
  for (const text of [
    "正文中提及 1;茜香;04;",
    "1;茜香;04",
    "1;茜香;话题;正文",
    "6;茜香;04;正文",
    "[s1]选项\n[ns2]另一项",
    "[ruby=reading]汉字[/ruby]，[FF0000]颜色[-]；正文;正文",
    "#na;茜香;正文",
  ]) assert.equal(normalizeSubtitleText(text), text);
});

test("normalizes subtitle fields with an audit while preserving scene and voice data", () => {
  const content = [{
    ScriptKr: "1;세리카;04;대사\n#1;shake",
    TextTw: "1;茜香;04;嗚……",
    TextCn: "1;芹香;04;呜……",
    TextJp: "うう……",
    TextJpVoice: "[sad]うう……",
    VoiceJp: "existing.mp3",
  }];
  const original = structuredClone(content);
  const result = normalizeStorySubtitlePrefixes(content);
  assert.deepEqual(content, [{ ...original[0], TextTw: "嗚……", TextCn: "呜……" }]);
  assert.equal(result.changedRows, 1);
  assert.deepEqual(result.changes.map(({ index, field }) => ({ index, field })), [
    { index: 0, field: "TextTw" }, { index: 0, field: "TextCn" },
  ]);
  assert.equal(normalizeStorySubtitlePrefixes(content).changedRows, 0);
});
