import assert from "node:assert/strict";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import test from "node:test";

const source = fs.readFileSync(new URL("./voiceGain.ts", import.meta.url), "utf8");
function harness() {
  const context = vm.createContext({});
  vm.runInContext(stripTypeScriptTypes(source.replaceAll("export ", "")), context);
  return context;
}

test("voice gain supports boosts, attenuation, and legacy unity gain", () => {
  const { voiceGain } = harness();
  assert.equal(voiceGain(undefined), 1);
  assert.equal(voiceGain(NaN), 1);
  assert.equal(voiceGain(Infinity), 1);
  assert.equal(voiceGain(0), 1);
  assert.equal(voiceGain(20), 10);
  assert.equal(voiceGain(-20), 0.1);
});

test("Howler gain stage preserves channel gain, reuses its node, resets for legacy voices and releases", () => {
  const h = harness();
  let created = 0;
  const stage = { gain: { setValueAtTime(value) { stage.value = value; } }, connect() {}, disconnect() { stage.disconnected = true; } };
  const node = { gain: { value: 0.4 }, disconnect() {}, connect() {} };
  const context = { currentTime: 0, createGain() { created++; return stage; } };
  const howl = { _webAudio: true, _sounds: [{ _node: node }] };
  h.setHowlVoiceGain(howl, context, {}, 20);
  assert.equal(stage.value, 10);
  assert.equal(node.gain.value, 0.4);
  h.setHowlVoiceGain(howl, context, {}, -20);
  assert.equal(stage.value, 0.1);
  assert.equal(created, 1);
  h.setHowlVoiceGain(howl, context, {}, undefined);
  assert.equal(stage.value, 1);
  h.releaseHowlVoiceGain(howl);
  assert.equal(stage.disconnected, true);
});
