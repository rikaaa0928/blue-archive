import assert from "node:assert/strict";
import test from "node:test";
import { containerExtractionError } from "./ensure-story-base-assets.mjs";

test("container failure includes missing resources even when stderr only contains download logs", () => {
  const stdout = '__STORY_ASSETS_JSON__:{"missing":["Audio/Sound/SE_Reload_06.wav"]}\n';
  const error = containerExtractionError(2, stdout, "INFO All files have been downloaded.");
  assert.match(error.message, /未能提取 1 项资源/);
  assert.match(error.message, /Audio\/Sound\/SE_Reload_06.wav/);
  assert.match(error.message, /INFO All files/);
  assert.match(containerExtractionError(1, "partial output", "Traceback").message, /Traceback\npartial output/);
});

test('BGM readiness includes the MP3 used by players even when the original OGG is available', async () => {
  const { scanStoryBaseAssets } = await import('./ensure-story-base-assets.mjs');
  const tables = { bgById: new Map(), charById: new Map(), bgmById: new Map([[198, { Id: 198, Path: ['Audio/BGM/Theme_198'] }]]), bgEffectById: new Map(), emotionById: new Map() };
  const result = scanStoryBaseAssets({ content: [{ BGMId: 198 }, { BGMId: 198 }] }, { tables });
  const audio = result.assets.filter(item => item.kind.startsWith('bgm'));
  assert.equal(audio.length, 2);
  const mp3 = audio.find(item => item.kind === 'bgm-mp3');
  assert.equal(mp3.relPath, 'Audio/BGM/Theme_198.mp3');
  assert.equal(mp3.extractSpec, 'Audio/BGM/Theme_198.ogg');
  assert.equal(mp3.transcode, 'mp3');
  assert.ok(mp3.sourceUrls.every(url => url.endsWith('Theme_198.ogg')));
  assert.ok(mp3.primaryUrls.every(url => url.endsWith('Theme_198.mp3')));
});

test('converts an original BGM into fully decodable MP3 instead of renaming OGG bytes', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { transcodeBgmMp3 } = await import('./ensure-story-base-assets.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bgm-mp3-'));
  try {
    const source = path.join(root, 'original.ogg'), target = path.join(root, 'output.mp3');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', '-c:a', 'libopus', source]);
    transcodeBgmMp3(source, target);
    execFileSync('ffmpeg', ['-v', 'error', '-i', target, '-f', 'null', '-']);
    const codec = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', target], { encoding: 'utf8' }).trim();
    assert.equal(codec, 'mp3');
    assert.throws(() => transcodeBgmMp3(path.join(root, 'missing.ogg'), target), /conversion failed/);
    assert.equal(fs.readdirSync(root).some(name => name.includes('.tmp.')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
