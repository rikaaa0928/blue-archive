#!/usr/bin/env node
import { parseLocalJson, serializeLocalJson } from "./local-paths.mjs";

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { generateStoryCover } from "./generate-story-cover.mjs";

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(currentDirectory, "..", "..");
const repoRoot = path.resolve(appRoot, "..", "..");
const localFilesRoot = path.join(appRoot, ".local-files");

const defaults = Object.freeze({
  analysisModel: "gemini-3.7-flash",
  imageModel: "gemini-3.1-flash-image",
  qaModel: "gemini-3.7-flash",
  resolution: "2K",
  minQaScore: 82,
});

const help = `
Usage:
  pnpm generate-series-covers <series-input.json> [options]

The input contains one series and story paths. Each selected chapter produces
one single-character cover, followed by visual review.

Options:
  --guidance <text>
  --analysis-model <name>   default: ${defaults.analysisModel}
  --image-model <name>      default: ${defaults.imageModel}
  --qa-model <name>         default: ${defaults.qaModel}
  --resolution <1K|2K|4K>   default: ${defaults.resolution}
  --include-lobby
  --result-json <path>
  --project <id>
  --location <region>
  --help
`;

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u.exec(line);
    if (!match || match[1] in process.env) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
}

function loadEnvFiles() {
  loadEnvFile(path.join(appRoot, ".env"));
  loadEnvFile(path.join(repoRoot, ".env"));
}

function takeValue(argv, index, name) {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

export function parseSeriesCoverArguments(argv) {
  const options = { ...defaults, guidance: "", includeLobby: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") options.help = true;
    else if (!argument.startsWith("--") && !options.inputPath) options.inputPath = argument;
    else if (argument === "--guidance") options.guidance = takeValue(argv, index++, argument);
    else if (argument === "--analysis-model") options.analysisModel = takeValue(argv, index++, argument);
    else if (argument === "--image-model") options.imageModel = takeValue(argv, index++, argument);
    else if (argument === "--qa-model") options.qaModel = takeValue(argv, index++, argument);
    else if (argument === "--resolution") options.resolution = takeValue(argv, index++, argument).toUpperCase();
    else if (argument === "--min-qa-score") options.minQaScore = Number(takeValue(argv, index++, argument));
    else if (argument === "--result-json") options.resultJson = takeValue(argv, index++, argument);
    else if (argument === "--project") options.project = takeValue(argv, index++, argument);
    else if (argument === "--location") options.location = takeValue(argv, index++, argument);
    else if (argument === "--include-lobby") options.includeLobby = true;
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!options.help && !options.inputPath) throw new Error("A series input JSON path is required");
  if (!new Set(["1K", "2K", "4K"]).has(options.resolution)) throw new Error("--resolution must be 1K, 2K, or 4K");
  return options;
}

function readJson(filePath) {
  return parseLocalJson(fs.readFileSync(filePath, "utf8"));
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporaryPath, `${serializeLocalJson(value)}\n`);
  fs.renameSync(temporaryPath, filePath);
}

function timestampId(date = new Date()) {
  return date.toISOString().replace(/[-:]/gu, "").replace(/\.\d{3}Z$/u, "Z");
}

export async function generateSeriesCovers(input, options = {}, dependencies = {}) {
  loadEnvFiles();
  options = { ...defaults, ...options };
  if (!input?.series?.id || !Array.isArray(input?.chapters) || !input.chapters.length) {
    throw new Error("Series input must contain series.id and chapters[]");
  }
  const runId = timestampId(dependencies.now?.() || new Date());
  const runDirectory = path.join(localFilesRoot, "covers", ".series-runs", String(input.series.id), runId);
  fs.mkdirSync(runDirectory, { recursive: true });
  const result = {
    schemaVersion: 1,
    runId,
    series: input.series,
    startedAt: new Date().toISOString(),
    models: { analysis: options.analysisModel, image: options.imageModel, qa: options.qaModel },
    settings: { resolution: options.resolution, includeLobby: options.includeLobby, guidance: options.guidance || "" },
    items: [],
  };
  writeJsonAtomic(path.join(runDirectory, "manifest.json"), result);
  for (const chapter of input.chapters) {
    const progress = { storyId: String(chapter.storyId), status: "running" };
    dependencies.onProgress?.(progress, result);
    console.log(`[${chapter.order}] ${chapter.storyId}: generating a single-character cover`);
    try {
      const cover = await (dependencies.generateStoryCover || generateStoryCover)({
        storyPath: chapter.storyPath,
        storyId: String(chapter.storyId),
        speakerConfig: chapter.speakerConfig || undefined,
        characters: [],
        characterVersions: options.characterVersions || {},
        guidance: options.guidance,
        analysisModel: options.analysisModel,
        imageModel: options.imageModel,
        qaModel: options.qaModel,
        resolution: options.resolution,
        minQaScore: options.minQaScore ?? defaults.minQaScore,
        includeLobby: Boolean(options.includeLobby),
        force: false,
        project: options.project,
        location: options.location || process.env.GOOGLE_CLOUD_LOCATION,
      }, { ai: dependencies.ai, imageAi: dependencies.imageAi });
      const item = {
        ...progress,
        status: "completed",
        assignment: {
          coverDirection: cover.plan.coverDirection,
          chapterHook: cover.plan.chapterHook,
          characterName: cover.characterName,
        },
        output: cover.output,
        qaPassed: cover.qaPassed,
        qaScore: cover.qaScore,
        coverRunId: cover.runId,
      };
      result.items.push(item);
      dependencies.onProgress?.(item, result);
    } catch (error) {
      const item = { ...progress, status: "failed", error: error.message };
      result.items.push(item);
      dependencies.onProgress?.(item, result);
      console.error(`[${chapter.order}] ${chapter.storyId}: ${error.stack || error.message}`);
    }
    writeJsonAtomic(path.join(runDirectory, "manifest.json"), result);
  }
  result.completedAt = new Date().toISOString();
  result.status = result.items.some(item => item.status === "failed") ? "failed" : "completed";
  result.runDirectory = runDirectory;
  writeJsonAtomic(path.join(runDirectory, "manifest.json"), result);
  if (options.resultJson) writeJsonAtomic(path.resolve(options.resultJson), result);
  return result;
}

async function main() {
  const options = parseSeriesCoverArguments(process.argv.slice(2));
  if (options.help) { console.log(help.trim()); return; }
  const input = readJson(path.resolve(options.inputPath));
  const result = await generateSeriesCovers(input, options);
  if (result.status === "failed") process.exitCode = 2;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
}
