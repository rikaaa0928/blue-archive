import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { configureVoiceOutputs, productionInputStory, initializeProduction, recordSpeakerScan, writeReferenceArtifact, getProduction, productionPaths, buildProductionStory, editCn, editVoiceScript, completeProductionPreview } from './production.mjs';
import { ensureWorkspace } from './workspaces.mjs';
import { jsonDigest, workspaceDirectory } from './utils.mjs';
import { withVoiceOutput, runVoiceOutputOperations, normalizeVoiceProviders } from './voice-outputs.mjs';
import { productionTts, productionTtsIndices, prepareProductionVoiceInput } from '../stage-runner.mjs';

const identity = { type: 'other', storyId: '999999999940' };
function initialize() {
  const workspace = ensureWorkspace(identity);
  initializeProduction(workspace.id, { GroupId: Number(identity.storyId), content: [{ ScriptKr: '1;test;00;台詞', TextJp: '台詞', TextCn: '台词', TextJpVoice: '台詞', VoiceJp: '' }] }, {}, { approveCnBaseline: true, approveVoiceScriptBaseline: true });
  recordSpeakerScan(workspace.id, [{ stableKey: 'test', sourceSpeaker: 'test', requiresHuman: true, storyIndices: [0], resolution: { type: 'silent' } }]);
  writeReferenceArtifact(workspace.id, {}, { source: 'test' });
  return workspace;
}

test('both providers create independent TTS, assembly, preview and recording artifacts while sharing edits', async () => {
  const root = workspaceDirectory(identity);
  assert.equal(fs.existsSync(root), false);
  const job = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-voice-stage-'));
  try {
    const workspace = initialize();
    const result = await productionTts(workspace, { ttsProviders: ['zerotts', 'gufo'] }, job);
    assert.deepEqual(Object.keys(result), ['zerotts', 'gufo']);
    let current = getProduction(workspace.id);
    assert.equal(current.voice.tts.allReady, true);
    const zero = withVoiceOutput('zerotts', () => productionPaths(workspace.id));
    const gufo = withVoiceOutput('gufo', () => productionPaths(workspace.id));
    for (const key of ['ttsState', 'ttsManifest', 'ttsOutputStory', 'assemblyStory', 'assemblyManifest', 'recording', 'preview']) assert.notEqual(zero[key], gufo[key], key);
    for (const key of ['cn', 'speakers', 'script', 'references', 'branchDecisions']) assert.equal(zero[key], gufo[key], key);
    buildProductionStory(workspace.id);
    current = getProduction(workspace.id);
    assert.equal(current.assembly.allCurrent, true);
    for (const provider of ['zerotts', 'gufo']) withVoiceOutput(provider, () => {
      const paths = productionPaths(workspace.id);
      const p = getProduction(workspace.id);
      const story = JSON.parse(fs.readFileSync(paths.assemblyStory));
      assert.equal(story.voiceProvider, provider);
      const video = path.join(paths.root, 'test-preview.mp4');
      fs.writeFileSync(video, `${provider} validated placeholder`);
      fs.writeFileSync(paths.recording, JSON.stringify({ output: video, assemblyDigest: p.assembly.manifest.storyDigest, branchDigest: jsonDigest(p.preview.branches), validation: { ffprobe: true, fullDecode: true } }));
    });
    assert.equal(getProduction(workspace.id).recording.allCurrent, true);
    withVoiceOutput('zerotts', () => completeProductionPreview(workspace.id));
    assert.equal(getProduction(workspace.id).voice.outputs.zerotts.preview.complete, true);
    assert.equal(getProduction(workspace.id).voice.outputs.gufo.preview.complete, false);
    configureVoiceOutputs(workspace.id, { activeProvider: 'gufo' });
    assert.equal(getProduction(workspace.id).voiceOutput.provider, 'gufo');
    assert.equal(getProduction(workspace.id).preview.complete, false);
    editCn(workspace.id, [{ index: 0, text: '共享字幕微调' }], 'test shared subtitle');
    current = getProduction(workspace.id);
    assert.equal(current.voice.tts.allReady, true, 'subtitle edits do not regenerate speech');
    assert.equal(current.assembly.allCurrent, false);
    for (const output of Object.values(current.voice.outputs)) assert.equal(output.assembly.current, false);
    editVoiceScript(workspace.id, [{ index: 0, text: '[calm]台詞' }], 'test shared voice script');
    assert.equal(getProduction(workspace.id).voice.tts.allReady, false);
    assert.equal(JSON.parse(fs.readFileSync(zero.ttsOutputStory)).content[0].VoiceJp || '', '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(job, { recursive: true, force: true }); }
});

test('adding the second backend preserves a legacy GUFO manifest in place', () => {
  const root = workspaceDirectory(identity);
  assert.equal(fs.existsSync(root), false);
  try {
    const w = initialize();
    const legacy = productionPaths(w.id).ttsManifest;
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    const bytes = JSON.stringify({ provider: 'gufo', tasks: { 0: { taskId: 'gufo-old', status: 'COMPLETED' } } });
    fs.writeFileSync(legacy, bytes);
    configureVoiceOutputs(w.id, { providers: ['zerotts', 'gufo'] });
    assert.equal(withVoiceOutput('gufo', () => productionPaths(w.id).ttsManifest), legacy);
    assert.notEqual(withVoiceOutput('zerotts', () => productionPaths(w.id).ttsManifest), legacy);
    assert.equal(fs.readFileSync(legacy, 'utf8'), bytes);
    assert.throws(() => configureVoiceOutputs(w.id, { providers: [] }), /Select/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('parallel outputs drain the successful backend after its peer fails and retain its result', async () => {
  const started = [], saved = [];
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  let settled = false;
  const run = runVoiceOutputOperations(['zerotts', 'gufo'], async provider => {
    started.push(provider);
    if (provider === 'zerotts') throw new Error('zero failed');
    await hold; saved.push(provider); return 'published';
  }).then(() => { settled = true; }, error => { settled = true; return error; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ['zerotts', 'gufo']);
  assert.equal(settled, false);
  release();
  assert.match((await run).message, /zerotts: zero failed/);
  assert.deepEqual(saved, ['gufo']);
  assert.deepEqual(normalizeVoiceProviders(['gufo', 'gufo', 'zerotts']), ['gufo', 'zerotts']);
});

test('recording outputs execute serially and retain the next output even if the first fails', async () => {
  let active = 0, peak = 0;
  const events = [];
  await assert.rejects(runVoiceOutputOperations(['zerotts', 'gufo'], async provider => {
    peak = Math.max(peak, ++active); events.push(`start:${provider}`);
    await new Promise(resolve => setImmediate(resolve));
    active--; events.push(`end:${provider}`);
    if (provider === 'zerotts') throw new Error('recording failed');
    return 'gufo-video.mp4';
  }, { parallel: false }), /zerotts: recording failed/);
  assert.equal(peak, 1);
  assert.deepEqual(events, ['start:zerotts', 'end:zerotts', 'start:gufo', 'end:gufo']);
});

test('publisher rewrites each provider to distinct R2 namespaces and rejects cross-provider local paths', async () => {
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-output-publication-'));
  const publish = fileURLToPath(new URL('../../../create-story/publish-voice-r2.mjs', import.meta.url));
  const urls = [], sources = {};
  try {
    for (const provider of ['zerotts', 'gufo']) {
      const audioRoot = path.join(root, provider); fs.mkdirSync(audioRoot);
      const audio = path.join(audioRoot, '0000.mp3'); fs.writeFileSync(audio, provider);
      const story = path.join(root, `${provider}-story.json`);
      const manifest = path.join(root, `${provider}-manifest.json`);
      const output = path.join(root, `${provider}-published.json`);
      fs.writeFileSync(story, JSON.stringify({ content: [{ TextJpVoice: '台詞', VoiceJp: '' }] }));
      fs.writeFileSync(manifest, JSON.stringify({ provider, tasks: { 0: { index: 0, status: 'COMPLETED', text: '台詞', generatedText: '台詞', audioPath: audio, needsPublish: true } } }));
      const args = [publish, story, '--type', 'other', '--manifest', manifest, '--local-file-root', audioRoot, '--public-base-url', 'https://example.test', '--key-prefix', `ba-story-viewer/voice-outputs/${provider}`, '--output', output, '--skip-upload'];
      execFileSync(process.execPath, args, { stdio: 'pipe', env: { ...process.env, BA_PATH_ROOTS: JSON.stringify({ fixture: root }) } });
      const url = JSON.parse(fs.readFileSync(output)).content[0].VoiceJp;
      assert.match(url, new RegExp(`/voice-outputs/${provider}/0000.mp3$`)); urls.push(url);
      sources[provider] = { audio, manifest, args };
    }
    assert.notEqual(urls[0], urls[1]);
    const gufo = JSON.parse(fs.readFileSync(sources.gufo.manifest));
    delete gufo.__localPaths;
    gufo.tasks[0].audioPath = sources.zerotts.audio;
    fs.writeFileSync(sources.gufo.manifest, JSON.stringify(gufo));
    assert.throws(() => execFileSync(process.execPath, sources.gufo.args, { stdio: 'pipe', env: { ...process.env, BA_PATH_ROOTS: JSON.stringify({ fixture: root }) } }), /escapes local file root/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a synchronous startup failure in one backend does not prevent starting the other', async () => {
  const started = [];
  await assert.rejects(runVoiceOutputOperations(['zerotts', 'gufo'], provider => {
    started.push(provider);
    if (provider === 'zerotts') throw new Error('startup failure');
    return 'gufo result retained';
  }), /startup failure/);
  assert.deepEqual(started, ['zerotts', 'gufo']);
});

test('a new backend regenerates inherited speech instead of copying the legacy backend audio', () => {
  const root = workspaceDirectory(identity);
  assert.equal(fs.existsSync(root), false);
  try {
    const w = ensureWorkspace(identity);
    initializeProduction(w.id, { GroupId: Number(identity.storyId), content: [{ ScriptKr: '1;test;00;台詞', TextJp: '台詞', TextCn: '台词', TextJpVoice: '台詞', VoiceJp: 'legacy-published-voice' }] }, { baseline: { adopted: true, preservedVoiceIndices: [0] } }, { approveCnBaseline: true, approveVoiceScriptBaseline: true });
    recordSpeakerScan(w.id, []);
    writeReferenceArtifact(w.id, {}, { source: 'test' });
    configureVoiceOutputs(w.id, { providers: ['zerotts', 'gufo'] });
    assert.equal(withVoiceOutput('zerotts', () => productionInputStory(w.id).content[0].VoiceJp), 'legacy-published-voice');
    withVoiceOutput('gufo', () => {
      const input = productionInputStory(w.id);
      assert.equal(input.content[0].VoiceJp, '');
      assert.deepEqual(productionTtsIndices(getProduction(w.id), input), [0]);
      assert.throws(() => prepareProductionVoiceInput(w), /重新扫描说话人/);
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('new empty productions default to GUFO only while existing ZeroTTS manifests retain their backend', async () => {
  const { voiceOutputSelection } = await import('./voice-outputs.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-default-'));
  try {
    assert.deepEqual(voiceOutputSelection(root).providers, ['gufo']);
    fs.mkdirSync(path.join(root, 'tracks/voice/tts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tracks/voice/tts/manifest.json'), JSON.stringify({ provider: 'zerotts' }));
    assert.deepEqual(voiceOutputSelection(root).providers, ['zerotts']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('official game voice in a fresh import does not change the GUFO default into a legacy ZeroTTS track', async () => {
  const { voiceOutputSelection } = await import('./voice-outputs.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-game-default-'));
  try {
    fs.writeFileSync(path.join(root, 'base-story.json'), JSON.stringify({ content: [{ VoiceJp: 'official-game-voice' }] }));
    fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify({ base: { baseline: { adopted: false } } }));
    assert.deepEqual(voiceOutputSelection(root).providers, ['gufo']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
