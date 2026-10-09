import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { downloadNextEpisodePreview } from "../../../../scripts/record-story/next-episode-preview.mjs";
import { nextChapter, registerNextEpisodeCover } from "./next-episode-cover.mjs";
import { resolveMainSeries } from "./series.mjs";

test("31090 preview belongs to 31100 according to the series order", () => {
  assert.equal(nextChapter(resolveMainSeries("31").chapters, "31090").storyId, "31100");
});

test("uses series order rather than arithmetic, and does not wrap at the end", () => {
  const chapters = [{ storyId: "1" }, { storyId: "25" }];
  assert.equal(nextChapter(chapters, "1").storyId, "25");
  assert.equal(nextChapter(chapters, "25"), null);
  assert.equal(nextChapter(chapters, "missing"), null);
});

test("downloads original artwork and registers it as an unselected next-chapter candidate", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "next-episode-"));
  const oldRoots = process.env.BA_PATH_ROOTS;
  process.env.BA_PATH_ROOTS = JSON.stringify({ ...JSON.parse(oldRoots || "{}"), testInputs: root });
  try {
    const metadataPath = path.join(root, "record.next-episode.json");
    const bytes = Buffer.from("artwork");
    const request = { get: async url => {
      assert.equal(url, "https://assets.example/bg.jpg");
      return { ok: () => true, headers: () => ({ "content-type": "image/jpeg" }), body: async () => bytes };
    } };
    await downloadNextEpisodePreview(request, {
      backgroundUrl: "https://assets.example/bg.jpg", storyIndex: 123, hasBgm: true, holdMs: 5000,
    }, metadataPath);
    const coverRoot = path.join(root, "covers");
    fs.mkdirSync(path.join(coverRoot, ".selections"), { recursive: true });
    const selectionPath = path.join(coverRoot, ".selections", "31100.json");
    fs.writeFileSync(selectionPath, '{"name":"31100-manual.png"}');
    const options = { coverRoot, series: { chapters: [{ storyId: "31090" }, { storyId: "31100" }] } };
    const cover = registerNextEpisodeCover({ type: "main", storyId: "31090" }, path.join(root, "record.mp4"), options);
    assert.equal(cover.name, "31100-next-episode-from-31090.jpg");
    assert.deepEqual(fs.readFileSync(cover.output), bytes);
    assert.equal(JSON.parse(fs.readFileSync(`${cover.output}.json`)).sourceStoryId, "31090");
    assert.equal(fs.readFileSync(selectionPath, "utf8"), '{"name":"31100-manual.png"}');
    registerNextEpisodeCover({ type: "main", storyId: "31090" }, path.join(root, "record.mp4"), options);
    assert.equal(fs.readdirSync(coverRoot).filter(name => name.endsWith(".jpg")).length, 1);
    assert.equal(registerNextEpisodeCover({ type: "main", storyId: "31100" }, path.join(root, "record.mp4"), options), null);
    assert.equal(registerNextEpisodeCover({ type: "main", storyId: "31090" }, path.join(root, "missing.mp4"), options), null);
  } finally {
    if (oldRoots === undefined) delete process.env.BA_PATH_ROOTS; else process.env.BA_PATH_ROOTS = oldRoots;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("skips previews without artwork and rejects failed downloads without publishing metadata", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "next-episode-error-"));
  try {
    const metadataPath = path.join(root, "preview.json");
    assert.equal(await downloadNextEpisodePreview({}, { backgroundUrl: "" }, metadataPath), null);
    await assert.rejects(downloadNextEpisodePreview({ get: async () => ({ ok: () => false, status: () => 404 }) },
      { backgroundUrl: "https://assets.example/missing" }, metadataPath), /HTTP 404/u);
    assert.equal(fs.existsSync(metadataPath), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
