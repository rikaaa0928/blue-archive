import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildOrLoadGlobalStorySummary,
  inspectGlobalStoryAvailability,
  supplementFromGlobalScenarioTable,
} from './ba-l10n-translations.mjs';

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

test('global video-only episode is available without Chinese dialogue; JP-only or untranslated dialogue is not', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-source-video-'));
  try {
    fs.mkdirSync(path.join(root, 'normal'));
    const video = { DataType: 'video', Message: { j_ja: '#video;11005', g_ja: '#video;11005', g_tw: '', c_cn: '[cn not found]' } };
    const cases = [
      [[{ DataType: 'cmd', Payload: { Type: 'bg' } }, video], true],
      [[{ DataType: 'video', Message: { j_ja: '#video;11005' } }], false],
      [[video, { Message: { j_ja: '未翻訳の台詞' } }], false],
      [[{ DataType: 'cmd' }], false],
      [[], false],
    ];
    for (const [i, [rows, expected]] of cases.entries()) {
      fs.writeFileSync(path.join(root, 'normal', `${i + 1}.json`), JSON.stringify(rows));
      const result = await inspectGlobalStoryAvailability({ storyId: i + 1, cacheRoot: root });
      assert.equal(result.globalAvailable, expected);
      assert.equal(result.stats.nonDialogueGlobal, expected);
      assert.equal(result.stats.twRows, 0);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('detects Global event and story availability from unpacked GL tables even when ba-l10n is empty', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-gl-table-check-'));
  try {
    const glDir = path.join(root, 'gl-tables');
    const l10nDir = path.join(root, 'l10n');
    fs.mkdirSync(glDir, { recursive: true });
    fs.mkdirSync(path.join(l10nDir, 'normal'), { recursive: true });

    fs.writeFileSync(
      path.join(glDir, 'EventContentSeasonDBSchema.json'),
      JSON.stringify([
        {
          EventContentId: 859,
          Bytes: {
            EventContentId: 859,
            OriginalEventContentId: 859,
            Name: 'Event_Name_859',
            EventContentType: 'Stage',
            EventContentOpenTime: '2026-10-13 11:00:00',
          },
        },
      ]),
    );
    fs.writeFileSync(
      path.join(glDir, 'EventContentScenarioDBSchema.json'),
      JSON.stringify([
        {
          EventContentId: 859,
          Bytes: {
            EventContentId: 859,
            Order: 1,
            ScenarioGroupId: [10054005],
          },
        },
      ]),
    );
    const glScriptPath = path.join(glDir, 'ScenarioScriptDBSchema.json');
    fs.writeFileSync(
      glScriptPath,
      JSON.stringify([
        {
          GroupId: 10054005,
          Bytes: {
            GroupId: 10054005,
            ScriptKr: '#title;프롤로그',
            TextJp: 'プロローグ;ある夏の日',
            TextTw: '序幕;某個炎熱的夏天',
            TextEn: 'Prologue;A Hot Summer Day',
            TextTh: '',
          },
        },
        {
          GroupId: 10054005,
          Bytes: {
            GroupId: 10054005,
            ScriptKr: '1;세이아;01;선생님?',
            TextJp: 'せ、先生？',
            TextTw: '您，您還好嗎？老師？',
            TextEn: 'A-Are you okay, Sensei?',
            TextTh: '',
          },
        },
      ]),
    );
    // Simulate outdated ba-l10n with empty g_tw
    fs.writeFileSync(
      path.join(l10nDir, 'normal', '10054005.json'),
      JSON.stringify([{ Message: { j_ja: 'プロローグ;ある夏の日', g_tw: '' } }]),
    );

    const summary = buildOrLoadGlobalStorySummary(glDir);
    assert.ok(summary);
    assert.deepEqual(summary.eventIds, [859]);
    assert.equal(summary.groups[10054005].twRows, 2);
    assert.equal(summary.groups[10054005].titleTw, '序幕;某個炎熱的夏天');

    const avail = await inspectGlobalStoryAvailability({
      storyId: 10054005,
      cacheRoot: l10nDir,
      globalSchemaPath: glScriptPath,
    });
    assert.equal(avail.globalAvailable, true);
    assert.equal(avail.globalTableAvailable, true);
    assert.equal(avail.recommendedSourceMode, 'global');
    assert.equal(avail.stats.twRows, 2);

    const content = [
      { GroupId: 10054005, TextJp: 'プロローグ;ある夏の日', TextTw: '', TextEn: '', TextCn: '' },
      { GroupId: 10054005, TextJp: 'せ、先生？', TextTw: '', TextEn: '', TextCn: '' },
    ];
    const supplemented = supplementFromGlobalScenarioTable(content, [10054005], {
      glSchemaPath: glScriptPath,
    });
    assert.ok(supplemented);
    assert.equal(supplemented.stats.filled.TextTw, 2);
    assert.equal(content[0].TextTw, '序幕;某個炎熱的夏天');
    assert.equal(content[1].TextTw, '您，您還好嗎？老師？');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
