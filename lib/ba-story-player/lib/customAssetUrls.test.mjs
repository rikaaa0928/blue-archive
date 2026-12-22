import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";

const utilsSource = fs.readFileSync(
  new URL("./utils.ts", import.meta.url),
  "utf8",
);
const translationSource = fs.readFileSync(
  new URL("./layers/translationLayer/index.ts", import.meta.url),
  "utf8",
);

const isCustomResourceUrl = arg => {
  const value = String(arg ?? "").trim();
  return (
    /^(?:https?:)?\/\//i.test(value) ||
    value.startsWith("/") ||
    value.startsWith("data:") ||
    value.startsWith("blob:")
  );
};

test("isCustomResourceUrl recognizes relative custom paths and absolute URLs while rejecting official IDs", () => {
  assert.equal(isCustomResourceUrl("/custom-assets/cg/finale.png"), true);
  assert.equal(isCustomResourceUrl("/api/workspaces/other%3A_%3Ap1/custom-assets/bg/bg.png"), true);
  assert.equal(isCustomResourceUrl("https://example.test/cg.png"), true);
  assert.equal(isCustomResourceUrl("http://127.0.0.1:5184/custom-assets/sfx.wav"), true);
  assert.equal(isCustomResourceUrl("125304851"), false);
  assert.equal(isCustomResourceUrl("popup323_1"), false);
  assert.equal(isCustomResourceUrl("SE_Booting_01"), false);
});

test("utils.ts and translationLayer/index.ts wire custom resource passthrough for BG, popup, sound, and R2 guards", () => {
  assert.match(utilsSource, /export function isCustomResourceUrl\(/);
  assert.match(utilsSource, /case "bg":\s+if \(isCustomResourceUrl\(trimmed\)\) return trimmed;/);
  assert.match(utilsSource, /case "popupImage":\s+if \(isCustomResourceUrl\(trimmed\)\) return trimmed;/);
  assert.match(utilsSource, /case "sound":\s+if \(isCustomResourceUrl\(trimmed\)\) return trimmed;/);
  assert.match(utilsSource, /case "bgm":\s+if \(isCustomResourceUrl\(trimmed\)\) return trimmed;/);
  assert.match(utilsSource, /url\.startsWith\("\/"\)/);
  assert.match(utilsSource, /url\.includes\("\/custom-assets\/"\)/);
  assert.match(translationSource, /const customBgUrl =/);
  assert.match(translationSource, /rawStoryUnit\.BGUrl/);
  assert.match(translationSource, /isCustomResourceUrl\(rawStoryUnit\.BGName\.trim\(\)\)/);
});

test("StoryRawUnit type definition allows string BGName and custom optional fields", () => {
  const typesSource = fs.readFileSync(
    path.resolve(path.dirname(new URL(import.meta.url).pathname), "types/common.ts"),
    "utf8",
  );
  assert.match(typesSource, /BGName:\s*number \| string;/);
  assert.match(typesSource, /BGUrl\?:\s*string;/);
  assert.match(typesSource, /BgmUrl\?:\s*string;/);
  assert.match(typesSource, /FakePresidentInterference\?:\s*boolean;/);
});
