import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("publication carries gain metadata, uses a source revision, and gain-only changes need no audio upload", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ba-publish-gain-"));
  try {
    const story = path.join(root, "story.json"), manifest = path.join(root, "manifest.json"), audio = path.join(root, "001.mp3");
    fs.writeFileSync(audio, "unchanged-source");
    fs.writeFileSync(story, JSON.stringify({ content: [{ TextJpVoice: "先生！", VoiceJp: "" }] }));
    const task = { index: 0, status: "COMPLETED", audioPath: audio, text: "先生！", taskId: "new", needsPublish: false, playbackGainDb: 6, speakerNormalization: { sourceHash: "abc123" }, publishedObjectKey: "voice/001.source-abc123.mp3" };
    fs.writeFileSync(manifest, JSON.stringify({ tasks: { 0: task } }));
    const args = [new URL("./publish-voice-r2.mjs", import.meta.url).pathname, story, "--manifest", manifest, "--local-file-root", root, "--public-base-url", "https://audio.test", "--key-prefix", "voice", "--skip-upload"];
    const run = () => {
      const result = childProcess.spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, BA_PATH_ROOTS: JSON.stringify({ fixture: root }) } });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /"pendingUploads": 0/);
      return JSON.parse(fs.readFileSync(story));
    };
    let output = run();
    assert.equal(output.content[0].VoiceJpGainDb, 6);
    assert.equal(output.content[0].VoiceJp, "https://audio.test/voice/001.source-abc123.mp3");
    task.playbackGainDb = -4;
    fs.writeFileSync(manifest, JSON.stringify({ tasks: { 0: task } }));
    output = run();
    assert.equal(output.content[0].VoiceJpGainDb, -4);
    assert.equal(fs.readFileSync(audio, "utf8"), "unchanged-source");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
