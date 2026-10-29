import assert from "node:assert/strict";
import test from "node:test";
import { mergeTtsLineBreaks } from "./tts-text-layout.mjs";

test("joins dialogue layout without changing words, punctuation or emotion cues", () => {
  assert.equal(mergeTtsLineBreaks("[delighted]来てくれてたんですね！\n[excited]そうです、バンドです！"), "[delighted]来てくれてたんですね！[excited]そうです、バンドです！");
  assert.equal(mergeTtsLineBreaks("[excited]\nそうなんです、先生！\r\nこれはセムラです。"), "[excited]そうなんです、先生！これはセムラです。");
});

test("inserts a period at unpunctuated reference boundaries including blank lines", () => {
  assert.equal(mergeTtsLineBreaks("今年もよろしくね\n\n先生と一緒で嬉しいです"), "今年もよろしくね。先生と一緒で嬉しいです");
  assert.equal(mergeTtsLineBreaks("你好\r\n  很高兴见到你"), "你好。很高兴见到你");
  assert.equal(mergeTtsLineBreaks("Hello\n\nGood morning"), "Hello. Good morning");
  assert.equal(mergeTtsLineBreaks("「よろしく」\nこんにちは"), "「よろしく」。こんにちは");
  assert.equal(mergeTtsLineBreaks("Trick or Treat～\n先生と一緒です"), "Trick or Treat～。先生と一緒です");
});

test("preserves existing punctuation and does not punctuate a standalone direction", () => {
  for (const mark of ["。", "！", "？", "、", "，", "……", "!", "?"]) {
    assert.equal(mergeTtsLineBreaks(`こんにちは${mark}\n先生`), `こんにちは${mark}先生`);
  }
  assert.equal(mergeTtsLineBreaks("「よろしく！」\nこんにちは"), "「よろしく！」こんにちは");
  assert.equal(mergeTtsLineBreaks("[excited]\n[happy]\nこんにちは"), "[excited][happy]こんにちは");
  const text = "[excited]こんにちは\n先生！";
  assert.equal(mergeTtsLineBreaks(mergeTtsLineBreaks(text)), mergeTtsLineBreaks(text));
});
