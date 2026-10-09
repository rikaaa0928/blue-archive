import assert from "node:assert/strict";
import test from "node:test";
import { parseSoundCommand } from "./soundCommand.ts";

test("fade1 controls the current SFX without requesting fade1.wav", () => {
  assert.deepEqual(parseSoundCommand("fade1"), { fadeSeconds: 1 });
  assert.deepEqual(parseSoundCommand("fade0"), { fadeSeconds: 0 });
  assert.deepEqual(parseSoundCommand("fade0.5"), { fadeSeconds: 0.5 });
});

test("real sound names remain assets and empty sound leaves playback alone", () => {
  for (const name of ["SE_FootStep_01", "SE_Close_01", "SFX_Emoticon_Motion_Angry", "fade_effect"]) {
    assert.deepEqual(parseSoundCommand(name), { name });
  }
  assert.deepEqual(parseSoundCommand(""), {});
});
