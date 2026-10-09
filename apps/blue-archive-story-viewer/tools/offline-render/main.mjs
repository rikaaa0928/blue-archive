import { createApp, h, ref } from 'vue';
import StoryPlayer from 'ba-story-player';
import 'ba-story-player/dist/style.css';
import { createCanvasExport } from './canvas-export.mjs';
const player = ref();
window.__OFFLINE_INIT_CANVAS__ = (fps, adaptive, encoding) => createCanvasExport(player.value, innerWidth, innerHeight, fps, adaptive, encoding).then(exporter => { window.__OFFLINE_CANVAS__ = exporter; });
const config = await (await fetch('/export-config.json')).json();
const story = await (await fetch('/story.json')).json();
createApp({
  render() {
    return h(StoryPlayer, {
      ref: player, story, width: window.innerWidth, height: window.innerHeight,
      dataUrl: 'https://yuuka.cdn.diyigemt.com/image/ba-all-data',
      localResourceUrl: `${location.origin}/resources/`, language: config.language,
      userName: 'エロマンガ', storySummary: { chapterName: '', summary: '' },
      recordMode: true, deferPlayback: true, recordSelections: config.recordSelections,
      renderResolution: window.innerHeight / 1012.5,
      preserveDrawingBuffer: true,
      useMp3: false,
      onInitiated(start) { window.__OFFLINE_START__ = start; window.__OFFLINE_READY__ = true; },
      onNextEpisodePreview(preview) { window.__OFFLINE_PREVIEW__(preview).catch(error => { window.__OFFLINE_ERROR__ = String(error); }); },
      onEnd() { window.__OFFLINE_ENDED__ = true; },
      onError(error) { window.__OFFLINE_ERROR__ = String(error?.stack || error); },
    });
  },
}).mount('#app');
