import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inspectGlobalStoryAvailability } from './ba-l10n-translations.mjs';

test('detects JP-only and multilingual source availability from cached messages', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-source-check-'));
  try {
    fs.mkdirSync(path.join(root, 'normal'));
    fs.writeFileSync(path.join(root, 'normal', '1.json'), JSON.stringify([{ Message: { j_ja: '日本語' } }]));
    fs.writeFileSync(path.join(root, 'normal', '2.json'), JSON.stringify([{ Message: { g_ja: '日本語', g_tw: '繁體中文', g_en: 'English' } }]));
    const jp = await inspectGlobalStoryAvailability({ storyId: 1, cacheRoot: root });
    assert.equal(jp.globalAvailable, false);
    assert.equal(jp.recommendedSourceMode, 'jp');
    assert.equal(jp.stats.jpRows, 1);
    const global = await inspectGlobalStoryAvailability({ storyId: 2, cacheRoot: root });
    assert.equal(global.globalAvailable, true);
    assert.deepEqual(global.allowedSourceModes, ['global', 'jp']);
    assert.equal(global.stats.twRows, 1);
    assert.equal(global.stats.jpRows, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
