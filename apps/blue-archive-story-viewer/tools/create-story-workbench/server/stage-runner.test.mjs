import assert from "node:assert/strict";
import test from "node:test";

import { productionTtsIndices } from "./stage-runner.mjs";

test("excludes preserved viewer voice and reviewed no-voice lines from TTS", () => {
  const story = {
    GroupId: 31010,
    content: [
      { ScriptKr: "1;아루;00;기존", TextJp: "既存", TextJpVoice: "既存", VoiceJp: "Main_31010_001" },
      { ScriptKr: "1;아루;00;생성", TextJp: "生成", TextJpVoice: "[calm]生成", VoiceJp: "" },
      { ScriptKr: "1;아루;00;생략", TextJp: "省略", TextJpVoice: "省略", VoiceJp: "" },
    ],
  };
  const production = {
    base: { baseline: { preservedVoiceIndices: [0] } },
    voice: { script: { effectiveSkippedIndices: [2] } },
  };
  assert.deepEqual(productionTtsIndices(production, story), [1]);
});

test('canvas Chrome AV1 recording is the default and realtime remains explicit', async () => {
  const { recordingModeArguments } = await import('./stage-runner.mjs');
  assert.deepEqual(recordingModeArguments({}), ['--recording-mode=canvas','--adaptive-frames=true','--encoder-backend=webcodecs','--encoder-queue=12']);
  assert.deepEqual(recordingModeArguments({recordingMode:'realtime'}), ['--recording-mode=realtime']);
  assert.deepEqual(recordingModeArguments({recordingMode:'canvas'}), ['--recording-mode=canvas','--adaptive-frames=true','--encoder-backend=webcodecs','--encoder-queue=12']);
  assert.deepEqual(recordingModeArguments({recordingMode:'canvas',adaptiveFrames:false}), ['--recording-mode=canvas','--adaptive-frames=false','--encoder-backend=webcodecs','--encoder-queue=12']);
  assert.throws(()=>recordingModeArguments({recordingMode:'canvas',adaptiveFrames:'false'}), /must be boolean/);
  assert.deepEqual(recordingModeArguments({recordingMode:'canvas',encoderBackend:'svt-av1',encoderQueue:24}), ['--recording-mode=canvas','--adaptive-frames=true','--encoder-backend=svt-av1','--encoder-queue=24']);
  assert.throws(()=>recordingModeArguments({encoderBackend:'unknown'}), /Unsupported encoder backend/);
  assert.throws(()=>recordingModeArguments({encoderQueue:33}), /encoderQueue/);
  assert.throws(()=>recordingModeArguments({recordingMode:'other'}), /Unsupported recording mode/);
});

test('forwards a selected GUFO provider and endpoint without changing default ZeroTTS models', async () => {
  const { ttsProviderArguments } = await import('./stage-runner.mjs');
  assert.deepEqual(ttsProviderArguments({ ttsProvider: 'gufo', gufoUrl: 'http://127.0.0.1:8080/v1', gufoModel: 'fish-drama-3' }), ['--tts-provider','gufo','--tts-base-url','http://127.0.0.1:8080/v1','--model','fish-drama-3']);
  assert.deepEqual(ttsProviderArguments({ ttsProvider: 'zerotts', gufoModel: 'ignored' }), ['--tts-provider','zerotts']);
  assert.deepEqual(ttsProviderArguments({}, { provider: 'gufo', ttsBaseUrl: 'http://saved.test/v1', model: 'saved-model' }), ['--tts-provider','gufo','--tts-base-url','http://saved.test/v1','--model','saved-model']);
  assert.throws(() => ttsProviderArguments({ ttsProvider: 'unknown' }), /Unsupported/);
  assert.throws(() => ttsProviderArguments({ ttsProvider: 'gufo', gufoUrl: 'file:///tmp/test' }), /HTTP/);
});
