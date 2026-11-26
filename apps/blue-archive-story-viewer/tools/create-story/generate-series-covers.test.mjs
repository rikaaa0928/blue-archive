import assert from "node:assert/strict";
import test from "node:test";

import { parseSeriesCoverArguments } from "./generate-series-covers.mjs";

test("uses the stable Gemini image model by default", () => {
  const options = parseSeriesCoverArguments(["series.json"]);
  assert.equal(options.imageModel, "gemini-3.1-flash-image");
  assert.equal(options.resolution, "2K");
});

test('series dispatches one individual cover per selected chapter without a rotation planning call', async t => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { generateSeriesCovers } = await import('./generate-series-covers.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-series-responses-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storyPath = path.join(root,'1.json');
  fs.writeFileSync(storyPath,JSON.stringify({content:[{TextJp:'テスト'}]}));
  const ai = { responses: { async create() { assert.fail('Series dispatch must not call Responses'); } } };
  const seen = [];
  const result = await generateSeriesCovers({series:{id:'test-responses-series'},chapters:[{storyId:'1',order:1,storyPath},{storyId:'2',order:2,storyPath}]}, {analysisModel:'gemini-3.7-flash'}, {
    ai,
    async generateStoryCover(options, clients) {
      seen.push(options.storyId);
      assert.equal(clients.ai,ai);
      assert.equal(clients.imageAi,undefined);
      return {output:'test.jpg',qaPassed:true,qaScore:90,runId:'test',characterName:'日富美',plan:{coverDirection:'single-character'}};
    },
  });
  t.after(() => fs.rmSync(result.runDirectory,{recursive:true,force:true}));
  assert.equal(result.status,'completed');
  assert.equal(result.items[0].status,'completed');
  assert.deepEqual(seen, ['1', '2']);
});
