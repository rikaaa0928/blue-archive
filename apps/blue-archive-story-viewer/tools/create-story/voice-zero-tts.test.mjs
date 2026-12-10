import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createTask, effectiveTtsText, pollSingleTask, selectReferenceClips, uploadReference } from "./voice-zero-tts.mjs";
import { requireCharacterVoice, saveCharacterVoice } from "./character-voices.mjs";
import { normalizeTextJpVoice } from "./shared-config.mjs";
import {
  effectiveTtsText as workbenchEffectiveTtsText,
} from "../create-story-workbench/server/lib/utils.mjs";

function args(overrides = {}) {
  return {
    referenceSelection: "",
    referenceMinClip: 5,
    referenceMin: 20,
    referenceMax: 60,
    ...overrides,
  };
}

function candidate(baseName, duration, category = "通常") {
  return { baseName, duration, category };
}

test("warns and keeps the best available clips when total duration is below the recommendation", () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = message => warnings.push(String(message));
  try {
    const selected = selectReferenceClips([
      candidate("clip-1", 6.16),
      candidate("clip-2", 5.898),
    ], args(), "아로나");

    assert.deepEqual(selected.map(item => item.baseName), ["clip-1", "clip-2"]);
    assert.match(warnings[0], /아로나.*12\.858s.*未达到建议的 20s/u);
  } finally {
    console.warn = originalWarn;
  }
});

test("still rejects a character with no usable reference clips", () => {
  assert.throws(
    () => selectReferenceClips([], args(), "missing"),
    /No usable reference clips found/u,
  );
});

test("warns and honors explicitly selected short clips", () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = message => warnings.push(String(message));
  try {
    const selected = selectReferenceClips([
      candidate("short", 2.4),
      candidate("long", 6.2),
    ], args({
      referenceSelection: "fixture.json",
      referenceSelections: { "아로나": ["short", "long"] },
    }), "아로나");

    assert.deepEqual(selected.map(item => item.baseName), ["short", "long"]);
    assert.match(warnings[0], /아로나.*2 个参考片段.*1 个短于建议的 5s.*继续/u);
  } finally {
    console.warn = originalWarn;
  }
});

test("replaces [USERNAME] placeholder with default username in TTS text and voice script normalization", () => {
  assert.equal(
    effectiveTtsText({ TextJpVoice: "こんにちは、[USERNAME]先生。" }),
    "こんにちは、エロマンガ先生。",
  );
  assert.equal(
    effectiveTtsText({ TextJp: "ようこそ、[USERNAME]先生。" }),
    "ようこそ、エロマンガ先生。",
  );
  assert.equal(
    normalizeTextJpVoice("[calm]こんにちは、[USERNAME]先生。"),
    "[calm]こんにちは、エロマンガ先生。",
  );
  assert.equal(
    workbenchEffectiveTtsText({ TextJpVoice: "[calm]こんにちは、[USERNAME]先生。" }),
    "[calm]こんにちは、エロマンガ先生。",
  );
});

test("replaces a changed character reference before creating new TTS tasks", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-reference-test-"));
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.ZERO_TTS_API_KEY;
  const calls = [];
  try {
    const audioPath = path.join(directory, "reference.mp3");
    fs.writeFileSync(audioPath, "new reference audio");
    process.env.ZERO_TTS_API_KEY = "test-token";
    globalThis.fetch = async (url, options) => {
      calls.push({ url: String(url), method: options.method || "GET", body: options.body });
      const result = calls.length === 1
        ? [{ name: "BA 阿罗娜", referenceId: "old-reference", voiceId: 1 }]
        : calls.length === 3
          ? { referenceId: "new-reference", voiceId: 2, status: "READY" }
          : null;
      return Response.json({ code: 200, data: result });
    };
    const reference = {
      speaker: "아로나", characterName: "阿罗娜", audioPath,
      referenceText: "今年もよろしくね\n\n先生と一緒で嬉しいです", audioFingerprint: "a".repeat(64),
      uploadedFingerprint: "b".repeat(64), referenceId: "old-reference",
    };
    const updated = await uploadReference({ ttsBaseUrl: "https://example.test/api/tts", characterVoices: path.join(directory, "voices.json") }, reference);
    assert.deepEqual(calls.map(call => call.method), ["GET", "DELETE", "POST"]);
    assert.match(calls[1].url, /\/voices\/ref\/old-reference$/u);
    assert.equal(calls[2].body.get("name"), "BA 阿罗娜");
    assert.equal(calls[2].body.get("reference_text"), "今年もよろしくね。先生と一緒で嬉しいです");
    assert.equal(updated.referenceId, "new-reference");
    assert.equal(updated.uploadedFingerprint, reference.audioFingerprint);
    const line = { index: 7, speaker: "아로나", characterName: "阿罗娜", text: "[happy]こんにちは！\n<soft>先生</soft>" };
    globalThis.fetch = async (_url, options) => {
      calls.push({ method: options.method || "GET", body: options.body });
      return Response.json({ code: 200, data: { taskId: "new-task", status: "PENDING" } });
    };
    const task = await createTask(
      { ttsBaseUrl: "https://example.test/api/tts", model: "zerotts-v3", characterVoices: path.join(directory, "voices.json") },
      line, updated,
      { taskId: "old-task", referenceId: "old-reference", generatedText: line.text, speaker: line.speaker },
    );
    assert.equal(task.taskId, "new-task");
    assert.equal(task.referenceId, "new-reference");
    assert.equal(task.needsPublish, true);
    assert.equal(calls.at(-1).method, "POST");
    assert.equal(JSON.parse(calls.at(-1).body).referenceId, "new-reference");
    assert.equal(JSON.parse(calls.at(-1).body).text, "[happy]こんにちは！先生");
    assert.equal(task.generatedText, line.text);
    assert.equal(task.synthesisText, "[happy]こんにちは！先生");
    calls.length = 0;
    globalThis.fetch = async (_url, options) => {
      calls.push(options.method || "GET");
      return Response.json({ code: 200, data: [{ name: "BA 阿罗娜", referenceId: "new-reference", voiceId: 2 }] });
    };
    assert.equal((await uploadReference({ ttsBaseUrl: "https://example.test/api/tts", characterVoices: path.join(directory, "voices.json") }, updated)).referenceId, "new-reference");
    assert.deepEqual(calls, ["GET"]);
    calls.length = 0;
    globalThis.fetch = async (_url, options) => {
      calls.push(options.method || "GET");
      return Response.json({ code: 503, message: "voice list unavailable" });
    };
    await assert.rejects(
      uploadReference({ ttsBaseUrl: "https://example.test/api/tts", characterVoices: path.join(directory, "voices.json") }, reference),
      /voice list unavailable/u,
    );
    assert.deepEqual(calls, ["GET"]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.ZERO_TTS_API_KEY;
    else process.env.ZERO_TTS_API_KEY = originalToken;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("replaces only a completed task whose download explicitly reports a missing object", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "zero-tts-expired-"));
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.ZERO_TTS_API_KEY;
  process.env.ZERO_TTS_API_KEY = "test-token";
  const options = { characterVoices: path.join(directory, "voices.json"), ttsBaseUrl: "https://example.test/api/tts", localFileRoot: directory, type: "main", model: "zerotts-v3" };
  const task = { index: 7, taskId: "expired", status: "QUEUED", speaker: "hoshino", referenceId: "reference", generatedText: "[happy]こんにちは", text: "[happy]こんにちは", audioPath: "" };
  saveCharacterVoice(options, { characterName: "星野", speaker: task.speaker, referenceId: "reference" });
  const calls = [];
  try {
    const staleAudio = path.join(directory, "tts/main/11030/lines/0007.mp3");
    fs.mkdirSync(path.dirname(staleAudio), { recursive: true });
    fs.writeFileSync(staleAudio, "old-version-audio");
    globalThis.fetch = async (url, request) => {
      calls.push({ url, method: request.method || "GET", body: request.body });
      if (url.endsWith("/tasks/expired/download")) return Response.json({ code: 500, message: "The specified key does not exist.", data: null }, { status: 500 });
      if (url.endsWith("/tasks/expired")) return Response.json({ code: 200, data: { status: "COMPLETED" } });
      if (request.method === "POST") return Response.json({ code: 200, data: { taskId: "replacement", status: "QUEUED" } });
      if (url.endsWith("/tasks/replacement/download")) return new Response("new-audio", { headers: { "Content-Type": "audio/mpeg" } });
      if (url.endsWith("/tasks/replacement")) return Response.json({ code: 200, data: { status: "COMPLETED" } });
      throw new Error(`Unexpected request ${url}`);
    };
    assert.deepEqual(await pollSingleTask({ args: options, task, storyId: "11030" }), { active: 1, failed: false });
    assert.equal(task.taskId, "replacement");
    assert.deepEqual(task.expiredTaskIds, ["expired"]);
    assert.equal(task.missingAudioRecoveryCount, 1);
    assert.equal(task.needsPublish, true);
    assert.equal(fs.readFileSync(staleAudio, "utf8"), "old-version-audio");
    assert.equal(calls.filter(call => call.method === "POST").length, 1);
    const payload = JSON.parse(calls.find(call => call.method === "POST").body);
    assert.equal(payload.text, task.generatedText);
    assert.equal(payload.referenceId, "reference");
    assert.deepEqual(await pollSingleTask({ args: options, task, storyId: "11030" }), { active: 0, failed: false });
    assert.equal(fs.readFileSync(task.audioPath, "utf8"), "new-audio");
    assert.equal(task.downloadedTaskId, "replacement");
    calls.length = 0;
    await pollSingleTask({ args: options, task, storyId: "11030" });
    assert.equal(calls.length, 0, "completed matching audio must be reused without remote requests");
    fs.rmSync(task.audioPath);
    globalThis.fetch = async url => url.endsWith("/download")
      ? Response.json({ code: 500, message: "The specified key does not exist." }, { status: 500 })
      : Response.json({ code: 200, data: { status: "COMPLETED" } });
    await assert.rejects(pollSingleTask({ args: options, task, storyId: "11030" }), /HTTP 500/u);
    assert.equal(task.taskId, "replacement", "repeated missing objects must not cause unbounded paid replacements");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.ZERO_TTS_API_KEY; else process.env.ZERO_TTS_API_KEY = originalToken;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("unrelated download failures do not create replacement tasks", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "zero-tts-download-error-"));
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.ZERO_TTS_API_KEY;
  process.env.ZERO_TTS_API_KEY = "test-token";
  try {
    const methods = [];
    globalThis.fetch = async (url, options) => {
      methods.push(options.method || "GET");
      return url.endsWith("/download")
        ? Response.json({ code: 500, message: "service unavailable" }, { status: 500 })
        : Response.json({ code: 200, data: { status: "COMPLETED" } });
    };
    const task = { taskId: "old", status: "QUEUED", index: 7, speaker: "hoshino" };
    await assert.rejects(pollSingleTask({ args: { ttsBaseUrl: "https://example.test/api/tts", localFileRoot: directory, type: "main" }, task, storyId: "11030" }), /service unavailable/u);
    assert.deepEqual(methods, ["GET", "GET"]);
    assert.equal(task.taskId, "old");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.ZERO_TTS_API_KEY; else process.env.ZERO_TTS_API_KEY = originalToken;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});


test("other chapters reuse the centralized voice without restoring their old reference selection", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-shared-voice-"));
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.ZERO_TTS_API_KEY;
  const options = { ttsBaseUrl: "https://example.test/api/tts", characterVoices: path.join(directory, "voices.json") };
  const reference = { speaker: "하나코", characterName: "花子", referenceId: "deleted", uploadedFingerprint: "a".repeat(64), audioFingerprint: "a".repeat(64), audioPath: path.join(directory, "reference.mp3"), referenceText: "old selection" };
  try {
    fs.writeFileSync(reference.audioPath, "audio");
    saveCharacterVoice(options, { ...reference, referenceId: "current", uploadedFingerprint: "b".repeat(64) });
    process.env.ZERO_TTS_API_KEY = "test-token";
    const calls = [];
    globalThis.fetch = async (_url, request) => {
      calls.push(request.method || "GET");
      return Response.json({ code: 200, data: [{ name: "BA 花子", referenceId: "current" }] });
    };
    const updated = await uploadReference(options, reference);
    assert.equal(updated.referenceId, "current");
    assert.equal(updated.selectionFingerprint, reference.audioFingerprint);
    assert.deepEqual(calls, ["GET"]);
    await uploadReference(options, updated);
    assert.deepEqual(calls, ["GET", "GET"]);
    const task = { index: 9, speaker: reference.speaker, characterName: "花子", referenceId: "deleted", taskId: "failed", status: "FAILED", text: "hello" };
    globalThis.fetch = async (_url, request) => {
      assert.equal(JSON.parse(request.body).referenceId, "current");
      return Response.json({ code: 200, data: { taskId: "replacement", status: "QUEUED" } });
    };
    await pollSingleTask({ args: options, task, storyId: "31120" });
    assert.equal(task.referenceId, "current");
    assert.equal(task.taskId, "replacement");
    assert.throws(() => requireCharacterVoice({ ...options, ttsBaseUrl: "https://other.test" }, reference), /No current ZeroTTS voice/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.ZERO_TTS_API_KEY; else process.env.ZERO_TTS_API_KEY = originalToken;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("automatic references for both providers respect the 30 second limit including gaps", () => {
  const clips = [candidate("hall", 17.106), candidate("affection", 15.071, "好感度"), candidate("short", 12.1)];
  for (const provider of ["gufo", "zerotts"]) {
    const selected = selectReferenceClips(clips, args({ provider }), "츠무기 이벤트");
    assert.deepEqual(selected.map(clip => clip.baseName), ["hall"]);
    assert.throws(() => selectReferenceClips(clips, args({
      provider,
      referenceSelection: "fixture.json",
      referenceSelections: { test: ["hall", "short"] },
    }), "test"), /超过 30 秒上限/);
  }
});

test("ZeroTTS keeps separate reference voice IDs for the same character's outfits", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-voice-variants-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const options = { characterVoices: path.join(directory, "voices.json") };
  const normal = { characterName: "花子", speaker: "하나코", voiceVariant: "하나코" };
  const swimsuit = { characterName: "花子", speaker: "하나코 학교 수영복", voiceVariant: "하나코 학교 수영복" };
  saveCharacterVoice(options, { ...normal, referenceId: "normal" });
  saveCharacterVoice(options, { ...swimsuit, referenceId: "swimsuit" });
  assert.equal(requireCharacterVoice(options, normal).referenceId, "normal");
  assert.equal(requireCharacterVoice(options, swimsuit).referenceId, "swimsuit");
});
