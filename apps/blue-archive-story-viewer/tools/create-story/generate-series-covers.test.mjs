import assert from "node:assert/strict";
import test from "node:test";

import { parseSeriesCoverArguments, validateSeriesCoverPlan } from "./generate-series-covers.mjs";

const chapters = ["10002005", "10002010", "10002015", "10002020"]
  .map(storyId => ({ storyId }));

test("uses the stable Gemini image model by default", () => {
  const options = parseSeriesCoverArguments(["series.json"]);
  assert.equal(options.imageModel, "gemini-3.1-flash-image");
  assert.equal(options.resolution, "2K");
});

test("normalizes a varied series plan into chapter order", () => {
  const plan = validateSeriesCoverPlan({
    seriesArc: "summer arc",
    rotationStrategy: "alternate intensity",
    items: [
      { storyId: "10002015", coverDirection: "easter-egg" },
      { storyId: "10002005", coverDirection: "dramatic" },
      { storyId: "10002020", coverDirection: "symbolic" },
      { storyId: "10002010", coverDirection: "lyrical" },
    ],
  }, chapters);
  assert.deepEqual(plan.items.map(item => item.storyId), chapters.map(item => item.storyId));
});

test("rejects repetitive or incomplete series plans", () => {
  assert.throws(() => validateSeriesCoverPlan({ items: chapters.map((chapter, index) => ({
    storyId: chapter.storyId,
    coverDirection: index % 2 ? "lyrical" : "dramatic",
  })) }, chapters), /at least|uses only|Adjacent/u);
  assert.throws(() => validateSeriesCoverPlan({ items: [] }, chapters), /Expected 4/u);
});

test('series planning uses Responses and forwards the text client separately from image generation', async t => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { generateSeriesCovers } = await import('./generate-series-covers.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-series-responses-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storyPath = path.join(root,'1.json');
  fs.writeFileSync(storyPath,JSON.stringify({content:[{TextJp:'テスト'}]}));
  const ai = { responses: { async create(request) {
    assert.equal(request.model,'gemini-3.7-flash');
    assert.equal(request.text.format.type,'json_schema');
    return {output_text:JSON.stringify({seriesArc:'test',rotationStrategy:'one',items:[{storyId:'1',coverDirection:'lyrical'}]})};
  } } };
  const result = await generateSeriesCovers({series:{id:'test-responses-series'},chapters:[{storyId:'1',order:1,storyPath}]}, {analysisModel:'gemini-3.7-flash'}, {
    ai,
    async generateStoryCover(options, clients) {
      assert.equal(options.storyId,'1');
      assert.equal(clients.ai,ai);
      assert.equal(clients.imageAi,undefined);
      return {output:'test.jpg',qaPassed:true,qaScore:90,runId:'test'};
    },
  });
  t.after(() => fs.rmSync(result.runDirectory,{recursive:true,force:true}));
  assert.equal(result.status,'completed');
  assert.equal(result.items[0].status,'completed');
});
