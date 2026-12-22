import { configuredPath, serializeLocalJson } from "../create-story/local-paths.mjs";
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { retimeMp4 } from './retime-mp4.mjs';
import { probeVideo } from './video-validation.mjs';
import { installVirtualClock } from './virtual-clock.mjs';
import { loadExportConfig, validateCanvasStory } from './export-config.mjs';
import { downloadNextEpisodePreview } from '../../scripts/record-story/next-episode-preview.mjs';
import { scaleAtlasPixels, atlasPages } from './spine-atlas.mjs';
import { recordingServerOptions } from './recording-server.mjs';
import { renderBatch } from './render-batch.mjs';
import { startSvtEncoder } from './svt-encoder.mjs';
import { createAssetCache, normalizeAssetUrl, resolveCustomAssetFile } from './asset-cache.mjs';
import { createSerialProcessRunner } from './serial-process.mjs';
import { createAssetFileServer } from './asset-file-server.mjs';
import { ensureEnhancedImage } from './enhanced-image-cache.mjs';
const root = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(root, '../..');
const require = createRequire(path.join(appRoot, 'scripts/record-story/package.json'));
const { chromium } = require('playwright');
const flags = Object.fromEntries(process.argv.slice(2).map(arg => {
  const [key, ...value] = arg.replace(/^--/, '').split('='); return [key, value.join('=') || true];
}));
const width = Number(flags.width || 3840), height = Number(flags.height || 2160), fps = Number(flags.fps || 60);
const adaptive = !!flags['adaptive-frames'];
const encoderBackend = String(flags['encoder-backend'] || 'webcodecs');
const queueDepth = Number(flags['encoder-queue'] || 12);
if (!['webcodecs', 'svt-av1'].includes(encoderBackend)) throw new Error('Unsupported encoder backend');
if (!Number.isInteger(queueDepth) || queueDepth < 4 || queueDepth > 32) throw new Error('Encoder queue must be an integer from 4 to 32');
const exportConfig = loadExportConfig(flags, appRoot);
const { source, story, maxSeconds } = exportConfig;
validateCanvasStory(story);
const customAssetsDirs = [
  ...(flags['custom-assets-dir'] ? String(flags['custom-assets-dir']).split(',').map(p => p.trim()).filter(Boolean).map(p => path.resolve(p)) : []),
  ...(story.customAssetsDir
    ? [
        path.resolve(path.dirname(source), String(story.customAssetsDir)),
        path.resolve(appRoot, String(story.customAssetsDir)),
      ]
    : []),
  path.join(path.dirname(source), 'custom-assets'),
  path.join(appRoot, '.local-files/custom-assets'),
].filter((dir, idx, arr) => arr.indexOf(dir) === idx && fs.existsSync(dir));
const label = String(flags.label || `recording-${Date.now()}-${process.pid}`);
const directory = path.join(appRoot, '.local-files/offline-render', label);
const cache = path.join(appRoot, '.local-files/offline-render/asset-cache');
fs.mkdirSync(directory, { recursive: true }); fs.mkdirSync(cache, { recursive: true });
fs.writeFileSync(path.join(directory, 'story.json'), JSON.stringify(story, null, 2));
const manifest = new Map();
const contentTypes = { '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.atlas': 'text/plain', '.skel': 'application/octet-stream', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
const assetFiles = createAssetFileServer(contentTypes);
function mediaInfo(file) {
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,sample_rate:format=duration', '-of', 'json', file], { encoding: 'utf8' }));
}
let server, browser, svtEncoder, svtSockets;
const errors = [], audio = new Map();
const resources = [];
function sampleResources() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,%cpu=,rss='], { encoding: 'utf8' }).trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
  const ids = new Set([process.pid]);
  for (let i = 0; i < 8; i++) for (const [pid, ppid] of rows) if (ids.has(ppid)) ids.add(pid);
  const own = rows.filter(([pid]) => ids.has(pid));
  resources.push({ at: performance.now(), cpuPercent: own.reduce((sum, row) => sum + row[2], 0), rssMiB: own.reduce((sum, row) => sum + row[3], 0) / 1024 });
}
async function main() {
  console.log(`Offline renderer PID ${process.pid}`);
  const video = path.join(directory, 'video-only.mp4');
  if (encoderBackend === 'svt-av1') svtEncoder = startSvtEncoder({ width, height, fps, output: video, log: path.join(directory, 'svt-encoder.log') });
  server = await createServer({
    configFile: false, css: { postcss: { plugins: [] } }, root, publicDir: path.join(appRoot, 'public'),
    server: recordingServerOptions(path.resolve(appRoot, '../..')),
    plugins: [{ name: 'offline-recording', configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
        if (!pathname.startsWith('/custom-assets/')) return next();
        const file = resolveCustomAssetFile(pathname, customAssetsDirs);
        if (!file) { response.statusCode = 404; response.end(); return; }
        response.setHeader('Access-Control-Allow-Origin', '*');
        response.setHeader('Content-Type', contentTypes[path.extname(file).toLowerCase()] || 'application/octet-stream');
        response.setHeader('Content-Length', fs.statSync(file).size);
        response.setHeader('Cache-Control', 'no-store');
        if (request.method === 'HEAD') { response.end(); return; }
        const stream = fs.createReadStream(file);
        stream.on('error', error => response.destroy(error));
        response.on('close', () => stream.destroy());
        stream.pipe(response);
      });
      server.middlewares.use(assetFiles.middleware);
      server.middlewares.use('/export-config.json', (_request, response) => {
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({language:exportConfig.language,recordSelections:exportConfig.recordSelections}));
      });
      server.middlewares.use('/story.json', (_request, response) => {
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(story));
      });
    } }],
  });
  if (svtEncoder) {
    const { WebSocketServer } = createRequire(import.meta.resolve('vite'))('ws');
    svtSockets = new WebSocketServer({ noServer: true, maxPayload: width * height * 4 + 4 });
    server.httpServer.on('upgrade', (request, socket, head) => {
      if (request.url === '/raw-frames') svtSockets.handleUpgrade(request, socket, head, client => svtSockets.emit('connection', client));
    });
    svtSockets.on('connection', socket => {
      socket.on('error', error => errors.push(String(error)));
      socket.on('message', (data, binary) => {
        svtEncoder.frame(data, binary).then(() => { if (socket.readyState === 1) socket.send(JSON.stringify({ index: data.readUInt32LE(0) })); }, error => {
          if (socket.readyState === 1) socket.send(JSON.stringify({ error: String(error) }));
        });
      });
    });
  }
  await server.listen();
  browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: configuredPath(process.env.CHROME_PATH) } : { channel: 'chrome' }), headless: !flags['no-headless'], args: [
    '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--mute-audio',
    ...(process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist'] : []),
  ] });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const cachedAsset = createAssetCache({
    sharedDirectory: cache,
    voiceDirectory: path.join(directory, 'voice-assets'),
    voiceUrls: story.content.map(row => row.VoiceJp),
    request: context.request,
    customAssetsDirs,
  });
  async function asset(url) {
    const normalized = normalizeAssetUrl(url);
    const extension = path.extname(new URL(normalized).pathname) || '.bin';
    const file = await cachedAsset(url);
    if (!manifest.has(normalized)) {
      const entry = { url: normalized, file, bytes: fs.statSync(file).size };
      if (/\.(png|jpg|webp)$/i.test(extension)) Object.assign(entry, mediaInfo(file).streams?.[0]);
      manifest.set(normalized, entry);
    }
    return file;
  }
  const enhancedPages = new Map();
  const enhancements = new Map();
  const runSuperResolution = createSerialProcessRunner();
  async function enhance(file, entry, scale = 2) {
    const binary = process.env.REAL_ESRGAN_BIN ? configuredPath(process.env.REAL_ESRGAN_BIN) : "";
    const enhanced = `${file}.sr${scale}.png`;
    if (!enhancements.has(enhanced)) {
      const work = ensureEnhancedImage({ output: enhanced, width: entry.width * scale, height: entry.height * scale,
        onInvalid: error => console.warn(`[super-resolution] Rebuilding invalid cache ${enhanced}: ${error.message.split('\n')[0]}`),
        generate: async temporary => {
          if (!binary || !fs.existsSync(binary)) throw new Error('REAL_ESRGAN_BIN is required for uncached super-resolution assets');
          await runSuperResolution(binary, ['-i', file, '-o', temporary, '-s', String(scale), '-n', 'realesr-animevideov3', '-m', configuredPath(process.env.REAL_ESRGAN_MODELS, path.join(path.dirname(binary), 'models')), '-j', '1:1:1', '-t', '128']);
        } });
      enhancements.set(enhanced, work);
    }
    const info = await enhancements.get(enhanced);
    entry.superResolution = { model: 'realesr-animevideov3', scale, file: enhanced, ...info };
    return enhanced;
  }
  await context.route(/^(?:https:\/\/|https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/custom-assets\/)/, async route => {
    try {
      const url = route.request().url();
      let file = await asset(url);
      const entry = manifest.get(url.replace(/\?t=\d+$/, ''));
      if (flags['super-resolution'] && /\.atlas(?:\?|$)/i.test(url) && /\/spine\//i.test(url)) {
        const original = fs.readFileSync(file, 'utf8');
        for (const page of atlasPages(original)) {
          const pageUrl = new URL(page, url).href;
          const pageFile = await asset(pageUrl);
          enhancedPages.set(pageUrl, await enhance(pageFile, manifest.get(pageUrl)));
        }
        await route.fulfill({ body: scaleAtlasPixels(original, 2), contentType: 'text/plain' }); return;
      }
      if (enhancedPages.has(url)) file = enhancedPages.get(url);
      else if (flags['super-resolution'] && /\/01_Background\//i.test(url) && entry?.width < width) file = await enhance(file, entry, 4);
      else if (flags['super-resolution'] && /\/custom-assets\//i.test(url) && /\.(png|jpg|webp)$/i.test(file) && entry?.width > 0 && entry.width < width && !/popup/i.test(url)) {
        file = await enhance(file, entry, entry.width * 2 >= width ? 2 : 4);
      }
      // Keep stylesheet URLs intact so relative font URLs retain their CDN base.
      if (path.extname(file) === '.css') {
        await route.fulfill({ path: file, contentType: 'text/css', headers: { 'Access-Control-Allow-Origin': '*' } });
        return;
      }
      // Large enhanced textures must stream over HTTP instead of sending their
      // base64 bodies through the Chromium control pipe.
      await route.fulfill({ status: 302, headers: { Location: assetFiles.urlFor(file), 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
    } catch (error) {
      if (/^Error: Asset HTTP 404:/u.test(String(error))) {
        console.warn(`[offline-render] 404 on candidate URL (player fallback may handle): ${String(error)}`);
        await route.fulfill({ status: 404, body: 'Not Found', headers: { 'Access-Control-Allow-Origin': '*' } });
        return;
      }
      errors.push(String(error)); console.error(String(error)); await route.abort();
    }
  });
  const page = await context.newPage();
  const previewDownloads = [];
  const previewMetadataPath = (flags.output ? path.resolve(String(flags.output)) : path.join(directory, `${label}-${width}x${height}-${fps}fps-av1.mp4`)).replace(/\.mp4$/, '.next-episode.json');
  fs.rmSync(previewMetadataPath, {force:true});
  await page.exposeFunction('__OFFLINE_PREVIEW__', preview => {
    const work = downloadNextEpisodePreview(context.request, preview, previewMetadataPath);
    previewDownloads.push(work); return work;
  });
  page.on('pageerror', error => errors.push(String(error.stack || error)));
  page.on('console', message => { if (message.type() === 'error' || message.text().includes('长时间未完成')) console.error('[browser]', message.text()); });
  await page.exposeFunction('__OFFLINE_AUDIO_INFO__', async url => {
    if (!audio.has(url)) {
      const file = await asset(url);
      const duration = Number(mediaInfo(file).format.duration);
      if (!(duration > 0)) throw new Error(`Invalid audio duration: ${url}`);
      audio.set(url, { file, duration });
    }
    return audio.get(url).duration;
  });
  const bitstream = path.join(directory, 'video.ivf');
  const header = Buffer.alloc(32);
  header.write('DKIF'); header.writeUInt16LE(32, 6); header.write('AV01', 8);
  header.writeUInt16LE(width, 12); header.writeUInt16LE(height, 14);
  header.writeUInt32LE(fps, 16); header.writeUInt32LE(1, 20);
  if (encoderBackend === 'webcodecs') fs.writeFileSync(bitstream, header);
  await page.exposeFunction('__OFFLINE_VIDEO_CHUNK__', (chunk, timestamp) => {
    const bytes = Buffer.from(chunk, 'base64'), frameHeader = Buffer.alloc(12);
    frameHeader.writeUInt32LE(bytes.length);
    frameHeader.writeBigUInt64LE(BigInt(Math.round(timestamp * fps / 1e6)), 4);
    fs.appendFileSync(bitstream, frameHeader);
    fs.appendFileSync(bitstream, bytes);
  });
  await page.addInitScript(() => {
    window.__OFFLINE_WALL_NOW__ = performance.now.bind(performance);
    window.__OFFLINE_NATIVE_TIMEOUT__ = window.setTimeout.bind(window);
  });
  await page.addInitScript(installVirtualClock);
  await page.addInitScript(() => {
    localStorage.setItem('volume', JSON.stringify({ masterVolume: 1, bgmVolume: 0.25, sfxVolume: 0.9, voiceVolume: 1 }));
    const events = [], pending = new Set(), channels = new Map();
    const clock = () => window.__OFFLINE_CLOCK__.time / 1000;
    function stop(channel) {
      for (const [name, event] of channels) if (!channel || name === channel) {
        event.stop = clock(); clearTimeout(event.timer); clearTimeout(event.fadeTimer); channels.delete(name);
      }
    }
    window.__OFFLINE_AUDIO__ = {
      events, stop,
      fade(channel, seconds) {
        const event = channels.get(channel);
        if (!event) return;
        event.fade = { start: clock(), seconds };
        clearTimeout(event.fadeTimer);
        event.fadeTimer = setTimeout(() => {
          if (channels.get(channel) === event) stop(channel);
        }, seconds * 1000);
      },
      play(url, channel, volume, loop) {
        stop(channel);
        const event = { url, channel, volume, loop, start: clock() };
        events.push(event); channels.set(channel, event);
        const work = window.__OFFLINE_AUDIO_INFO__(url).then(duration => {
          event.duration = duration;
          if (!loop && channels.get(channel) === event) {
            event.timer = setTimeout(() => {
              if (channels.get(channel) !== event) return;
              channels.delete(channel); window.__OFFLINE_AUDIO_DONE__(channel, url);
            }, Math.max(0, (event.start + duration - clock()) * 1000));
          }
        }).catch(error => { window.__OFFLINE_ERROR__ = String(error); });
        pending.add(work); work.finally(() => pending.delete(work));
      },
      async settle() { while (pending.size) await Promise.all([...pending]); },
    };
  });
  const loadStart = performance.now();
  await page.goto('http://127.0.0.1:5184/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__OFFLINE_READY__ || window.__OFFLINE_ERROR__, null, { timeout: 600000 });
  if (await page.evaluate(() => window.__OFFLINE_ERROR__)) throw new Error(await page.evaluate(() => window.__OFFLINE_ERROR__));
  // Do not activate the virtual recording clock while intercepted textures
  // are still being enhanced, even if the player reports readiness early.
  await Promise.all(enhancements.values());
  sampleResources();
  console.log(`Assets ready in ${((performance.now() - loadStart) / 1000).toFixed(2)}s; ${manifest.size} assets`);
  if (errors.length) throw new Error(errors.join("\n"));
  await page.evaluate(async scales => {
    window.__OFFLINE_ASSET_SCALES__ = scales;
    const text = (await (await fetch('/story.json')).json()).content.map(row => (row.TextCn || '') + (row.TextEn || '') + (row.NameCN || '')).join('') + '绫音星野芹香野宫白子对策委员会';
    await document.fonts.load('16px "Resource Han Rounded CN Medium"', text);
    await document.fonts.ready;
    if (!document.fonts.check('16px "Resource Han Rounded CN Medium"', text)) throw new Error('Recording font is not ready');
  }, Object.fromEntries([...manifest.values()].filter(entry => entry.superResolution).map(entry => [entry.url, entry.superResolution.scale])));
  await page.evaluate(({fps, adaptive, encoding}) => window.__OFFLINE_INIT_CANVAS__(fps, adaptive, encoding), {fps, adaptive, encoding: { encoderBackend, queueDepth }});
  const renderStart = performance.now();
  await page.evaluate(async () => { window.__OFFLINE_CLOCK__.activate(); window.__OFFLINE_START__(); await window.__OFFLINE_AUDIO__.settle(); });
  const timings = { advanceSeconds: 0, directFrameCallSeconds: 0, batchCallSeconds: 0, batchCalls: 0 };
  const maximumFrames = Math.ceil(maxSeconds * fps);
  // One virtual second per call bounds progress/error reporting and yields to the browser.
  const batchSize = Math.max(1, Math.round(fps));
  let frames = 0, ended = false, nextProgressFrame = 0;
  while (frames < maximumFrames) {
    const stageStart = performance.now();
    const status = await page.evaluate(renderBatch, {
      firstFrame: frames, count: Math.min(batchSize, maximumFrames - frames), fps,
    });
    timings.batchCallSeconds += (performance.now() - stageStart) / 1000;
    timings.batchCalls++;
    timings.advanceSeconds += status.timings.advanceSeconds;
    timings.directFrameCallSeconds += status.timings.directFrameCallSeconds;
    if (errors.length) throw new Error(errors.join('\n'));
    frames += status.frames;
    if (frames >= nextProgressFrame) {
      sampleResources();
      console.log(`Rendered ${((frames - 1) / fps).toFixed(1)}s, ${(frames / ((performance.now() - renderStart) / 1000)).toFixed(1)} frames/s`);
      nextProgressFrame = frames + fps * 5;
    }
    if (status.ended) { ended = true; break; }
  }
  timings.browserBridgeSeconds = Math.max(0, timings.batchCallSeconds - timings.advanceSeconds - timings.directFrameCallSeconds);
  timings.frameGenerationSeconds = (performance.now() - renderStart) / 1000;
  const events = await page.evaluate(() => window.__OFFLINE_AUDIO__.events.map(({ timer, ...event }) => event));
  timings.webcodecs = await page.evaluate(() => window.__OFFLINE_CANVAS__.finish());
  const copyStart = performance.now();
  if (svtEncoder) {
    const finishStart = performance.now();
    const result = await svtEncoder.finish();
    timings.svtFlushSeconds = (performance.now() - finishStart) / 1000;
    if (result.frames !== timings.webcodecs.timings.chunks) throw new Error('SVT frame count mismatch');
    timings.webcodecs.timings.outputBytes = result.bytes;
    timings.svtConfig = result.config;
  } else {
    const fd = fs.openSync(bitstream, 'r+'), count = Buffer.alloc(4);
    count.writeUInt32LE(timings.webcodecs.timings.chunks);
    try { fs.writeSync(fd, count, 0, 4, 24); } finally { fs.closeSync(fd); }
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-fflags', '+genpts', '-r', String(fps), '-f', 'ivf', '-i', bitstream,
      '-c:v', 'copy', '-tag:v', 'av01', '-movflags', '+faststart', video], {stdio: 'inherit'});
  }
  if (adaptive) retimeMp4(video, timings.webcodecs.adaptive.spans, fps);
  timings.videoMuxSeconds = (performance.now() - copyStart) / 1000 - (timings.svtFlushSeconds || 0);
  timings.encodingSeconds = null;
  const renderSeconds = (performance.now() - renderStart) / 1000;
  console.log(`Video pipeline finished: ${renderSeconds.toFixed(3)}s; encoding: overlapping`);
  await Promise.all(previewDownloads);
  await browser.close(); browser = null;
  await server.close(); server = null;
  const duration = frames / fps;
  fs.writeFileSync(path.join(directory, 'audio-events.json'), JSON.stringify(events, null, 2));
  fs.writeFileSync(path.join(directory, 'assets.json'), JSON.stringify([...manifest.values()].map(entry => ({ ...entry, file: path.relative(appRoot, entry.file), ...(entry.superResolution ? { superResolution: { ...entry.superResolution, file: path.relative(appRoot, entry.superResolution.file) } } : {}) })), null, 2));
  if (!ended) throw new Error(`Story did not end within ${maxSeconds}s; partial video retained for diagnosis`);
  const wav = path.join(directory, 'audio.wav');
  const inputs = [], filters = [], outputs = [];
  for (const [index, event] of events.entries()) {
    const item = audio.get(event.url);
    const length = Math.max(0, Math.min(event.stop ?? duration, duration) - event.start);
    if (!length) continue;
    const inputIndex = inputs.length / 2; inputs.push('-i', item.file);
    let source = `[${inputIndex}:a]aresample=48000,asetpts=PTS-STARTPTS`;
    if (event.loop && length > item.duration) {
      const loopStart = event.loop.start;
      // Match Howler: first play the full track, then repeat its configured sprite.
      const loopLength = Math.min(event.loop.end || item.duration, item.duration - loopStart);
      filters.push(`${source},asplit=2[initial${index}][repeat${index}]`);
      filters.push(`[repeat${index}]atrim=start=${loopStart}:duration=${loopLength},asetpts=PTS-STARTPTS,aloop=loop=-1:size=${Math.round(loopLength * 48000)}[loop${index}]`);
      filters.push(`[initial${index}][loop${index}]concat=n=2:v=0:a=1[join${index}]`);
      source = `[join${index}]anull`;
    }
    const fade = event.fade && event.fade.seconds > 0
      ? `,afade=t=out:st=${Math.max(0, event.fade.start - event.start)}:d=${event.fade.seconds}` : '';
    filters.push(`${source},atrim=duration=${length},volume=${event.volume}${fade},adelay=${Math.round(event.start * 48000)}S:all=1[a${index}]`);
    outputs.push(`[a${index}]`);
  }
  filters.push(outputs.length ? `${outputs.join('')}amix=inputs=${outputs.length}:normalize=0,apad,atrim=duration=${duration}[mix]` : `anullsrc=r=48000:cl=stereo,atrim=duration=${duration}[mix]`);
  const filterFile = path.join(directory, 'audio-filter.txt'); fs.writeFileSync(filterFile, filters.join(';\n'));
  let postStart = performance.now();
  console.log('Audio mixing started');
  // FFmpeg 9 removed the legacy option. Older versions may still need it.
  const ffmpegHelp = execFileSync('ffmpeg', ['-hide_banner', '-h', 'full'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const filterFileOption = /^-filter_complex_script\s/m.test(ffmpegHelp) ? '-filter_complex_script' : '-/filter_complex';
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...inputs, filterFileOption, filterFile, '-map', '[mix]', '-c:a', 'pcm_s16le', wav], { stdio: 'inherit' });
  timings.audioMixSeconds = (performance.now() - postStart) / 1000;
  console.log(`Audio mixing finished: ${timings.audioMixSeconds.toFixed(3)}s`);
  postStart = performance.now();
  console.log('AAC encoding and MP4 mux started');
  const output = path.join(directory, `${label}-${width}x${height}-${fps}fps-av1.mp4`);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', video, '-i', wav, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-tag:v', 'av01', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-t', String(duration), output], { stdio: 'inherit' });
  timings.audioEncodeMuxSeconds = (performance.now() - postStart) / 1000;
  console.log(`Audio encoding and mux finished: ${timings.audioEncodeMuxSeconds.toFixed(3)}s`);
  postStart = performance.now();
  console.log('Video metadata check started');
  const probe = probeVideo(output);
  const videoStream = probe.streams.find(stream => stream.codec_type === 'video');
  const [rateNumerator, rateDenominator] = videoStream.r_frame_rate.split('/').map(Number);
  const expectedEncodedFrames = adaptive ? timings.webcodecs.adaptive.encodedFrames : frames;
  if (timings.webcodecs.timings.chunks !== expectedEncodedFrames) throw new Error('WebCodecs dropped frames');
  if ((!adaptive && rateNumerator / rateDenominator !== fps) || Math.abs(Number(probe.format.duration) - duration) > 1 / fps) throw new Error('Output timing contract failed');
  if (videoStream.width !== width || videoStream.height !== height || videoStream.codec_name !== 'av1' || Number(videoStream.nb_frames) !== expectedEncodedFrames) throw new Error('Output contract failed');
  timings.validationSeconds = (performance.now() - postStart) / 1000;
  console.log(`Video metadata check finished: ${timings.validationSeconds.toFixed(3)}s`);
  const report = { adaptive, directCanvas: true, pipelineSeconds: renderSeconds, timings, source, originalIndices: [0, story.content.length - 1], recordSelections: exportConfig.recordSelections, width, height, fps, frames, duration, renderSeconds, speed: duration / renderSeconds, loadSeconds: (renderStart - loadStart) / 1000, encoder: encoderBackend === 'svt-av1' ? 'svt-av1' : 'webcodecs-av1', queueDepth, resources: { peakRssMiB: Math.max(...resources.map(s => s.rssMiB)), peakCpuPercent: Math.max(...resources.map(s => s.cpuPercent)), samples: resources }, superResolution: !!flags['super-resolution'], ended, output, probe, validation: { fullDecode: false, metadataOnly: true, exactFrameCount: true, exactFrameRate: !adaptive, variableFrameTiming: adaptive, duration: true, noPageScreenshots: true } };
  if (flags.output) {
    const destination=path.resolve(String(flags.output)); fs.mkdirSync(path.dirname(destination),{recursive:true});
    const temporary=`${destination}.tmp-${process.pid}`;fs.copyFileSync(output,temporary);fs.renameSync(temporary,destination);report.publishedOutput=destination;
  }
  fs.writeFileSync(path.join(directory, 'report.json'), serializeLocalJson(report)); console.log(JSON.stringify(report, null, 2));
}
try { await main(); } catch (error) { console.error(error); process.exitCode = 1; }
finally { await browser?.close(); svtSockets?.close(); await server?.close(); await svtEncoder?.close(); }
