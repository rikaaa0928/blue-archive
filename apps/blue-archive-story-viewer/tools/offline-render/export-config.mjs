import fs from 'node:fs';
import path from 'node:path';
import { validateRecordingSelections } from '../create-story/recording-selections.mjs';

export function loadExportConfig(flags, appRoot) {
  if (!flags['story-file']) throw new Error('--story-file is required');
  const source = path.resolve(String(flags['story-file']));
  const story = JSON.parse(fs.readFileSync(source, 'utf8'));
  if (!Array.isArray(story.content) || !story.content.length) throw new Error('Recording story has no content');
  const storyPath = String(
    flags['story-path'] ||
    story.customStoryPath ||
    `otherStory/${path.basename(source, path.extname(source))}`,
  );
  const subtitle = String(flags.subtitle || 'cn');
  if (!['cn', 'en'].includes(subtitle)) throw new Error('Canvas recording subtitles must be cn or en');
  const file = flags['selections-file'] ? path.resolve(String(flags['selections-file'])) : path.join(appRoot, 'tools/create-story/recording-preselections.json');
  const selectionsFromFile = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8'))[storyPath] : undefined;
  const embeddedSelections = Array.isArray(story.recordSelections)
    ? story.recordSelections
    : story.recordSelections && typeof story.recordSelections === 'object'
    ? Object.entries(story.recordSelections).map(([storyIndex, selectionGroup]) => ({
        storyIndex: Number(storyIndex),
        selectionGroup: Number(selectionGroup),
      }))
    : undefined;
  const selections = selectionsFromFile ?? embeddedSelections ?? [];
  validateRecordingSelections(story.content, selections);
  return { source, story, storyPath, subtitle, language: subtitle === 'en' ? 'En' : 'Cn',
    recordSelections: Object.fromEntries(selections.map(item => [item.storyIndex, item.selectionGroup])),
    maxSeconds: Number(flags['max-seconds'] || 7200),
  };
}

// Reject unsupported media before downloading assets or rendering a long story.
export function validateCanvasStory(story) {
  const index = story.content.findIndex(row => /#video;[^;\n]+;[^;\n]+/i.test(row.ScriptKr || ''));
  if (index >= 0) throw new Error(`Canvas 录制暂不支持嵌入视频（剧情行 ${index + 1}），请关闭新方式录制后重试`);
}
