import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { nextEpisodeBgmState, nextEpisodeHoldMs } from "./nextEpisodePreview.ts";

test("recording holds the revealed preview for 3 seconds, or 5 with BGM", () => {
  assert.equal(nextEpisodeHoldMs(true, false), 3000);
  assert.equal(nextEpisodeHoldMs(true, true), 5000);
  assert.equal(nextEpisodeHoldMs(false, true), 0);
  assert.equal(nextEpisodeHoldMs(false, false), 0);
});

test("BGM continues across frames without a new track and respects explicit stops", () => {
  let active = nextEpisodeBgmState(false, { bgm: { url: "bgm.ogg" } });
  assert.equal(active, true);
  active = nextEpisodeBgmState(active, {});
  assert.equal(nextEpisodeHoldMs(true, active), 5000);
  active = nextEpisodeBgmState(active, { stopBgm: true });
  assert.equal(nextEpisodeHoldMs(true, active), 3000);
  assert.equal(nextEpisodeBgmState(true, { stopBgm: true, bgm: {} }), true);
});

test("31090 ends with next-episode artwork and a new BGM", () => {
  const story = JSON.parse(fs.readFileSync(new URL(
    "../../../apps/blue-archive-story-viewer/public/story/main/31090.json", import.meta.url,
  )));
  const preview = story.content.at(-1);
  assert.match(preview.ScriptKr, /#nextepisode;/u);
  assert.equal(preview.BGName, 283248060);
  assert.equal(preview.BGMId, 11);
});
