import fs from "node:fs";
import path from "node:path";
import { resolveEventSeries, resolveMainSeries } from "./series.mjs";
import { localFilesRoot, readJson, writeJsonAtomic } from "./utils.mjs";

export function nextChapter(chapters, storyId) {
  const index = chapters.findIndex(chapter => String(chapter.storyId) === String(storyId));
  return index < 0 ? null : chapters[index + 1] ?? null;
}

export function registerNextEpisodeCover(identity, recordingOutput, options = {}) {
  const metadataPath = recordingOutput.replace(/\.mp4$/u, ".next-episode.json");
  if (!fs.existsSync(metadataPath)) return null;
  const preview = readJson(metadataPath);
  const series = options.series ?? (identity.type === "main"
    ? resolveMainSeries("all")
    : identity.type === "event" ? resolveEventSeries(identity.storyId) : null);
  const chapter = series && nextChapter(series.chapters, identity.storyId);
  if (!chapter) return null;
  const coverRoot = options.coverRoot ?? path.join(localFilesRoot, "covers");
  const name = `${chapter.storyId}-next-episode-from-${identity.storyId}${path.extname(preview.output)}`;
  const output = path.join(coverRoot, name);
  fs.mkdirSync(coverRoot, { recursive: true });
  fs.copyFileSync(preview.output, `${output}.tmp`);
  fs.renameSync(`${output}.tmp`, output);
  const candidate = { ...preview, output, name, storyId: chapter.storyId, sourceStoryId: identity.storyId };
  writeJsonAtomic(`${output}.json`, candidate);
  return candidate;
}
