import assert from "node:assert/strict";
import test from "node:test";
import { normalizeVoiceCatalogSummary, summarizeVoiceCatalog } from "./gamekee-voice-summary.mjs";

test("catalog and production cache schemas preserve Japanese voice availability", () => {
  for (const summary of [{ voiceLinesCount: 77 }, { voiceLineCount: 80, japaneseAudioCount: 77 }]) {
    const result = normalizeVoiceCatalogSummary(summary);
    assert.equal(result.japaneseAudioCount, 77);
    assert.equal(result.voiceLinesCount, 77);
  }
  assert.equal(normalizeVoiceCatalogSummary({ japaneseAudioCount: 0 }).voiceLinesCount, 0);
  assert.equal(normalizeVoiceCatalogSummary({ voiceLineCount: 77 }), null);
  assert.equal(normalizeVoiceCatalogSummary({}), null);
  assert.equal(normalizeVoiceCatalogSummary(null), null);
});

test("full illustrated-book content is parsed even when baseData exists", () => {
  const editor = text => ({ type: "simpleEditor", data: [{ type: "paragraph", children: [{ text }] }] });
  const content = { baseData: [], section: {
    type: "audio-info", data: {
      tabs: [{ key: "jp", label: "日配" }],
      list: [{ filterTabKey: "jp", title: "通常", content: [{
        audio: "https://example.test/voice.ogg", name: editor("问候"), desc: editor("こんにちは。"),
      }] }],
    },
  } };
  const result = summarizeVoiceCatalog(content, { checkedAt: "test" });
  assert.equal(result.voiceLinesCount, 1);
  assert.equal(result.japaneseAudioCount, 1);
  assert.equal(result.checkedAt, "test");
});
