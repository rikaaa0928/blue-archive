import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { recordingServerOptions } from './recording-server.mjs';

const require = createRequire(new URL('../../scripts/record-story/package.json', import.meta.url));
const { chromium } = require('playwright');
import { loadEnvFiles } from '../create-story-workbench/server/lib/utils.mjs';
import { configuredPath } from '../create-story/local-paths.mjs';
loadEnvFiles();

test('editing recording source files does not destroy the loaded browser context', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ba-recording-reload-')));
  const html = path.join(directory, 'index.html'), script = path.join(directory, 'main.js');
  fs.writeFileSync(html, '<script type="module" src="/main.js"></script>');
  fs.writeFileSync(script, 'window.recordingState = { frame: 123 };');
  let server, browser;
  try {
    server = await createServer({ root: directory, configFile: false, server: recordingServerOptions(directory, 0) });
    await server.listen();
    browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: configuredPath(process.env.CHROME_PATH) } : { channel: 'chrome' }), headless: true });
    const page = await browser.newPage();
    let navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.recordingState?.frame === 123);
    fs.writeFileSync(script, 'window.recordingState = { frame: 0 };');
    fs.appendFileSync(html, '\n<!-- source cleanup during recording -->');
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.equal(navigations, 1);
    assert.equal(await page.evaluate(() => window.recordingState.frame), 123);
  } finally {
    await browser?.close();
    await server?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
