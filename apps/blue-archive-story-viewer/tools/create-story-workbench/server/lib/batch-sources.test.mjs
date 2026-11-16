import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { selectBatchSource, patchBatchSources, describeBatchSource, normalizeBatchSourceMode, normalizeChapterSources } from './batch-sources.mjs';
import { mutateBatch } from './batch-state.mjs';
import { claimBatchChapter, batchActionParams } from '../batch-runner.mjs';
import { initializeProduction } from './production.mjs';
import { ensureWorkspace } from './workspaces.mjs';
import { workspaceDirectory, localFilesRoot, readJson, writeJsonAtomic } from './utils.mjs';

const fixture = () => ({ series: { type: 'main', id: '99999' }, params: {}, sourceContext: [
  { order: 1, storyId: '999999999931' }, { order: 2, storyId: '999999999932' }, { order: 3, storyId: '999999999933' },
], items: [{ order: 2, storyId: '999999999932', status: 'queued' }, { order: 3, storyId: '999999999933', status: 'queued' }] });
const info = identity => ({ prepared: identity.storyId === '999999999931', sourceMode: identity.storyId === '999999999931' ? 'jp' : null });

test('a subset batch inherits the earlier chapter outside its selected items, and explicit choices override inheritance', () => {
  const batch = fixture();
  assert.equal(describeBatchSource(batch, batch.items[0], info).effectiveSourceMode, 'jp');
  const patched = patchBatchSources(batch, { sourceMode: 'global', chapterSourceModes: { '999999999932': 'inherit' } }, info);
  assert.equal(describeBatchSource(patched, patched.items[0], info).effectiveSourceMode, 'jp');
  assert.equal(describeBatchSource(patched, patched.items[1], info).effectiveSourceMode, 'global');
  assert.equal(selectBatchSource({ versionSourceMode: 'jp', previousSourceMode: 'global' }), 'jp');
  assert.equal(selectBatchSource({}), 'auto');
});

test('new source settings never change a prepared or already claimed chapter; invalid API settings are rejected', () => {
  let batch = fixture();
  batch.items[0] = { ...batch.items[0], startedAt: '2026-11-03', sourceMode: 'jp', status: 'running' };
  batch = patchBatchSources(batch, { sourceMode: 'global' }, info);
  assert.equal(describeBatchSource(batch, batch.items[0], info).effectiveSourceMode, 'jp');
  assert.throws(() => patchBatchSources(batch, { chapterSourceModes: { '999999999932': 'global' } }, info), /已经开始/u);
  assert.throws(() => normalizeBatchSourceMode('auto'), /Unsupported/);
  assert.throws(() => normalizeChapterSources({ unknown: 'jp' }, new Set()), /outside batch/);
  assert.throws(() => patchBatchSources(batch, { chapterSourceModes: [] }, info), /object/);
});

test('runner rereads source edits before each chapter and passes them to preparation, preserving progress and model params', () => {
  const identities = ['999999999931', '999999999932', '999999999933'].map(storyId => ({ type: 'main', storyId }));
  const file = path.join(localFilesRoot, 'tmp', 'batch-source-integration.json');
  try {
    for (const identity of identities) fs.rmSync(workspaceDirectory(identity), { recursive: true, force: true });
    const workspace = ensureWorkspace(identities[0]);
    initializeProduction(workspace.id, { GroupId: 999999999931, content: [] }, { sourceMode: 'jp' });
    ensureWorkspace(identities[1]); ensureWorkspace(identities[2]);
    const batch = fixture(); batch.params = { llm: { model: 'existing-model' } };
    writeJsonAtomic(file, batch);
    let claimed = claimBatchChapter(file, '999999999932');
    assert.equal(claimed.items[0].sourceMode, 'jp');
    assert.deepEqual(batchActionParams('production-prepare', { ...claimed.params, sourceMode: claimed.items[0].sourceMode }), { sourceMode: 'jp' });
    mutateBatch(file, latest => patchBatchSources(latest, { sourceMode: 'global' }));
    claimed = claimBatchChapter(file, '999999999933');
    assert.equal(claimed.items[1].sourceMode, 'global');
    assert.equal(claimed.items[0].sourceMode, 'jp');
    assert.equal(claimed.items[0].status, 'running');
    assert.deepEqual(batchActionParams('production-cn-generate', claimed.params), { model: 'existing-model' });
    assert.deepEqual(batchActionParams('production-reference-prepare', { voiceDraft: { model: 'batch-voice-script-model' } }), { npcAnalysisModel: 'batch-voice-script-model' });
    assert.equal(readJson(file).params.sourceMode, 'global');
  } finally {
    for (const identity of identities) fs.rmSync(workspaceDirectory(identity), { recursive: true, force: true });
    fs.rmSync(file, { force: true });
  }
});

test('a later automatic global import does not replace an earlier explicit JP choice when inheriting', () => {
  const batch = fixture();
  batch.items = [batch.items[1]];
  const sourceInfo = identity => identity.storyId === '999999999931'
    ? { prepared: true, sourceMode: 'jp', choiceMode: 'jp' }
    : identity.storyId === '999999999932'
      ? { prepared: true, sourceMode: 'global', choiceMode: null }
      : { prepared: false, sourceMode: null };
  assert.equal(describeBatchSource(batch, batch.items[0], sourceInfo).effectiveSourceMode, 'jp');
  const manualGlobal = identity => identity.storyId === '999999999932' ? { prepared: true, sourceMode: 'global', choiceMode: 'global' } : sourceInfo(identity);
  assert.equal(describeBatchSource(batch, batch.items[0], manualGlobal).effectiveSourceMode, 'global');
});
