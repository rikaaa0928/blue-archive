import assert from "node:assert/strict";
import test from "node:test";
import { normalizeGeneratedVoiceScript, voiceScriptStyleGuide, voiceScriptProfile } from "./voice-script-rules.mjs";
import { drama3WordTags, validateWordDeliveryTags } from "./tts-word-tags.mjs";
import { zeroTtsRequestText, mergeTtsLineBreaks } from "./tts-text-layout.mjs";

test("removes dash punctuation while retaining Japanese long vowels", () => {
  const source = "――先生、コーヒーを——";
  for (const profile of ["standard", "drama-3"]) {
    assert.equal(normalizeGeneratedVoiceScript(source, source, profile), "先生、コーヒーを");
  }
});

test("shared script rules join layout and preserve all words and real emotion turns", () => {
  const source = "来てくれてたんですね！\nそうです、バンドです！";
  assert.equal(normalizeGeneratedVoiceScript("[delighted]来てくれてたんですね！\n[excited]そうです、バンドです！", source), "[delighted]来てくれてたんですね！[excited]そうです、バンドです！");
  assert.equal(normalizeGeneratedVoiceScript("こんにちは\n先生", "こんにちは\n先生"), "こんにちは。先生");
  for (const output of ["そうです、バンドです！", "来てくれてたんですね！", "", "来てくれてたんですね！来てくれてたんですね！そうです、バンドです！", "そうです、バンドでした！"]) {
    assert.throws(() => normalizeGeneratedVoiceScript(output, source), /preserve all source/);
  }
});

test("spoken fidelity permits existing annotation removal, ruby readings and username normalization", () => {
  assert.equal(normalizeGeneratedVoiceScript("[happy]先生！", "（走ってくる）先生！☆"), "[happy]先生！");
  assert.equal(normalizeGeneratedVoiceScript("", "（ドサッ）♪"), "");
  assert.equal(normalizeGeneratedVoiceScript("……", "……"), "");
  assert.equal(normalizeGeneratedVoiceScript("エロマンガ先生。", "[USERNAME]先生。"), "エロマンガ先生。");
  assert.throws(() => normalizeGeneratedVoiceScript("こんにちは。[happy]", "こんにちは。"), /precede spoken/);
});

test("Drama 3 allows the seven balanced local delivery tags, while the standard profile rejects them", () => {
  for (const tag of drama3WordTags) {
    const text = `私<${tag}>ツンデレ</${tag}>じゃなくない！？`;
    assert.equal(normalizeGeneratedVoiceScript(text, "私ツンデレじゃなくない！？", "drama-3"), text);
    assert.throws(() => normalizeGeneratedVoiceScript(text, "私ツンデレじゃなくない！？", "standard"), /Unsupported voice markup/);
  }
  for (const text of ["<whisper>先生", "先生</whisper>", "<soft><fast>先生</soft></fast>", "<whisper></whisper>", "<b>先生</b>", "<fast speed='2'>先生</fast>", "<|speaker:0|>先生"]) {
    assert.throws(() => validateWordDeliveryTags(text, true), /markup/);
  }
  assert.throws(() => voiceScriptProfile("unknown"), /Unsupported voice script profile/);
  assert.match(voiceScriptStyleGuide("drama-3").wordDelivery, /<forceful>/);
  assert.match(voiceScriptStyleGuide("standard").wordDelivery, /Do not output paired/);
});

test("ZeroTTS removes only Drama-3 markup; GUFO layout keeps it and existing punctuation", () => {
  const text = "[angry]私<emphasis>ツンデレ</emphasis>じゃなくない！？\n<forceful>ムカつくなぁっ！</forceful>";
  assert.equal(zeroTtsRequestText(text), "[angry]私ツンデレじゃなくない！？ムカつくなぁっ！");
  assert.equal(mergeTtsLineBreaks("<soft>先生！</soft>\nこんにちは"), "<soft>先生！</soft>こんにちは");
});

test("shortens long pauses and places emotion cues after pause punctuation", () => {
  for (const profile of ["standard", "drama-3"]) {
    for (const input of ["[surprised]……えっ？", "[surprised]......えっ？", "…[surprised]えっ？"]) {
      assert.equal(normalizeGeneratedVoiceScript(input, "……えっ？", profile), "…[surprised]えっ？");
    }
    assert.equal(normalizeGeneratedVoiceScript("[sad]……先生……！", "……先生……！", profile), "…[sad]先生…！");
    assert.equal(normalizeGeneratedVoiceScript("[happy]先生！", "先生！", profile), "[happy]先生！");
    assert.equal(normalizeGeneratedVoiceScript("[surprised][soft]……えっ？", "……えっ？", profile), "…[surprised][soft]えっ？");
  }
});
