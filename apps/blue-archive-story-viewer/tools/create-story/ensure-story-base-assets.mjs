import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { resolveContainerRuntime, containerRunArgs, containerProxyUrl } from "./container-runtime.mjs";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import {
  getPlayerCharacterId,
  syncPlayerExcelTablesFromUnpacked,
} from "./ba-character-catalog.mjs";
import { parseLocalJson, scenarioSchemaPath, serializeLocalJson } from "./local-paths.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, "..", "..");
const repoRoot = path.resolve(appRoot, "..", "..");

loadEnvFile(path.join(appRoot, ".env"));
loadEnvFile(path.join(repoRoot, ".env"));

const primaryDataBaseUrl = "https://yuuka.cdn.diyigemt.com/image/ba-all-data";
const primarySpine42BaseUrl = "https://yuuka.cdn.diyigemt.com/image/ba-all-data-spine42";
const defaultR2PublicBaseUrl =
  (process.env.R2_PUBLIC_BASE_URL || "https://r2.rikaaa0928.moe").replace(/\/+$/u, "");
const r2AssetBaseUrl = `${defaultR2PublicBaseUrl}/ba-story-viewer/assets`;

const mimeTypes = new Map([
  [".json", "application/json; charset=utf-8"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".ogg", "audio/ogg"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".skel", "application/octet-stream"],
  [".atlas", "text/plain; charset=utf-8"],
]);

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u.exec(trimmed);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hmac(key, value) {
  return crypto.createHmac("sha256", key).update(value).digest();
}

function hmacHex(key, value) {
  return crypto.createHmac("sha256", key).update(value).digest("hex");
}

function getSignatureKey(secretAccessKey, dateStamp, regionName, serviceName) {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, regionName);
  const kService = hmac(kRegion, serviceName);
  return hmac(kService, "aws4_request");
}

function formatAmzDate(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/gu, "");
}

function encodePathSegment(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/gu, char =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeObjectKey(value) {
  return String(value)
    .split("/")
    .map(segment => encodePathSegment(segment))
    .join("/");
}

function getR2Config(overrides = {}) {
  return {
    accountId: overrides.accountId || process.env.CLOUDFLARE_ACCOUNT_ID || "",
    accessKeyId: overrides.accessKeyId || process.env.R2_ACCESS_KEY_ID || "",
    secretAccessKey: overrides.secretAccessKey || process.env.R2_SECRET_ACCESS_KEY || "",
    bucket: overrides.bucket || process.env.R2_BUCKET || "ba-story-assets",
    publicBaseUrl: (overrides.publicBaseUrl || defaultR2PublicBaseUrl).replace(/\/+$/u, ""),
    cacheControl: overrides.cacheControl || "public, max-age=31536000, immutable",
  };
}

export async function uploadFileToR2(localPath, objectKey, options = {}) {
  const r2 = getR2Config(options);
  if (!r2.accountId || !r2.accessKeyId || !r2.secretAccessKey || !r2.bucket) {
    throw new Error(
      "Missing Cloudflare R2 credentials (CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET)",
    );
  }
  const body = fs.readFileSync(localPath);
  const ext = path.extname(localPath).toLowerCase();
  const contentType = options.contentType || mimeTypes.get(ext) || "application/octet-stream";
  const cacheControl = options.cacheControl || r2.cacheControl;
  const host = `${r2.accountId}.r2.cloudflarestorage.com`;
  const encodedPath = `/${encodePathSegment(r2.bucket)}/${encodeObjectKey(objectKey)}`;
  const endpoint = `https://${host}${encodedPath}`;

  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const now = new Date();
      const amzDate = formatAmzDate(now);
      const dateStamp = amzDate.slice(0, 8);
      const payloadHash = sha256Hex(body);
      const headers = {
        "cache-control": cacheControl,
        "content-length": String(body.byteLength),
        "content-type": contentType,
        host,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
      };
      const signedHeaders = Object.keys(headers).sort().join(";");
      const canonicalHeaders = Object.keys(headers)
        .sort()
        .map(key => `${key}:${headers[key]}\n`)
        .join("");
      const canonicalRequest = [
        "PUT",
        encodedPath,
        "",
        canonicalHeaders,
        signedHeaders,
        payloadHash,
      ].join("\n");
      const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
      const stringToSign = [
        "AWS4-HMAC-SHA256",
        amzDate,
        credentialScope,
        sha256Hex(canonicalRequest),
      ].join("\n");
      const signingKey = getSignatureKey(r2.secretAccessKey, dateStamp, "auto", "s3");
      const signature = hmacHex(signingKey, stringToSign);
      const authorization = [
        `AWS4-HMAC-SHA256 Credential=${r2.accessKeyId}/${credentialScope}`,
        `SignedHeaders=${signedHeaders}`,
        `Signature=${signature}`,
      ].join(", ");

      const response = await fetch(endpoint, {
        method: "PUT",
        headers: {
          "Cache-Control": headers["cache-control"],
          "Content-Length": headers["content-length"],
          "Content-Type": headers["content-type"],
          "X-Amz-Content-Sha256": headers["x-amz-content-sha256"],
          "X-Amz-Date": headers["x-amz-date"],
          Authorization: authorization,
        },
        body,
        duplex: "half",
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`HTTP ${response.status} ${response.statusText}: ${text}`);
      }
      return `${r2.publicBaseUrl}/${objectKey}`;
    } catch (error) {
      lastError = error;
      if (attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
      }
    }
  }
  throw new Error(`Failed to upload ${objectKey} to R2: ${lastError?.message || lastError}`);
}

export async function syncPlayerExcelTablesToR2({ force = false, logger = console } = {}) {
  const synced = syncPlayerExcelTablesFromUnpacked();
  const playerDataDir = path.join(appRoot, ".local-files", "player-data");
  const manifestPath = path.join(playerDataDir, ".r2-excel-sync-manifest.json");
  const manifest = fs.existsSync(manifestPath)
    ? parseLocalJson(fs.readFileSync(manifestPath, "utf8"))
    : { files: {} };
  const uploaded = [];

  for (const item of synced) {
    const content = fs.readFileSync(item.path);
    const digest = sha256Hex(content);
    const objectKey = `ba-story-viewer/assets/data/${item.file}`;
    if (!force && manifest.files?.[item.file]?.sha256 === digest) {
      continue;
    }
    const publicUrl = await uploadFileToR2(item.path, objectKey, {
      cacheControl: "public, max-age=3600",
    });
    manifest.files[item.file] = {
      sha256: digest,
      rows: item.rows,
      objectKey,
      publicUrl,
      uploadedAt: new Date().toISOString(),
    };
    uploaded.push({ file: item.file, rows: item.rows, publicUrl });
    logger.log(`[r2-excel-sync] Uploaded ${item.file} (${item.rows} rows) -> ${publicUrl}`);
  }

  fs.writeFileSync(manifestPath, `${serializeLocalJson(manifest)}\n`);
  return { synced, uploaded };
}

function loadPlayerTablesMap() {
  syncPlayerExcelTablesFromUnpacked();
  const playerDataDir = path.join(appRoot, ".local-files", "player-data");
  const readTable = file => {
    const filePath = path.join(playerDataDir, file);
    if (!fs.existsSync(filePath)) return [];
    const parsed = parseLocalJson(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(parsed?.DataList) ? parsed.DataList : [];
  };
  return {
    bgById: new Map(readTable("ScenarioBGNameExcelTable.json").map(r => [Number(r.Name), r])),
    charById: new Map(
      readTable("ScenarioCharacterNameExcelTable.json").map(r => [Number(r.CharacterName), r]),
    ),
    bgmById: new Map(readTable("BGMExcelTable.json").map(r => [Number(r.Id), r])),
    bgEffectById: new Map(
      readTable("ScenarioBGEffectExcelTable.json").map(r => [Number(r.Name), r]),
    ),
    emotionById: new Map(
      readTable("ScenarioCharacterEmotionExcelTable.json").map(r => [Number(r.Name), r]),
    ),
  };
}

export function scanStoryBaseAssets(story, { tables = loadPlayerTablesMap() } = {}) {
  if (!story || !Array.isArray(story.content)) {
    throw new Error("Story must contain content[]");
  }
  const assets = new Map();
  const missingTableEntries = [];

  const addAsset = item => {
    if (!assets.has(item.key)) {
      assets.set(item.key, item);
    }
  };

  for (let index = 0; index < story.content.length; index++) {
    const unit = story.content[index];
    if (!unit || typeof unit !== "object") continue;

    const bgId = Number(unit.BGName) || 0;
    if (bgId) {
      const bgRow = tables.bgById.get(bgId);
      if (!bgRow) {
        missingTableEntries.push({ type: "BGName", id: bgId, index });
      } else if (bgRow.BGType === "Image" && bgRow.BGFileName) {
        const relPath = `${bgRow.BGFileName}.jpg`;
        addAsset({
          key: `bg:${relPath}`,
          kind: "bg",
          label: bgRow.BGFileName,
          relPath,
          primaryUrls: [`${primaryDataBaseUrl}/${relPath}`],
          r2ObjectKeys: [`ba-story-viewer/assets/${relPath}`],
          r2Urls: [`${r2AssetBaseUrl}/${relPath}`],
          extractSpec: relPath,
          extractedRelPath: relPath,
        });
      } else if (bgRow.BGType === "Spine" && bgRow.BGFileName) {
        const spineId = String(bgRow.BGFileName).split("/").pop();
        const relSkel = `spine/${spineId}/${spineId}.skel`;
        addAsset({
          key: `l2d-spine:${spineId}`,
          kind: "spine",
          spineId,
          label: spineId,
          relPath: relSkel,
          primaryUrls: [
            `${primarySpine42BaseUrl}/${relSkel}`,
            `${primaryDataBaseUrl}/${relSkel.toLowerCase()}`,
          ],
          r2ObjectKeys: [
            `ba-story-viewer/assets/spine42/${relSkel}`,
            `ba-story-viewer/assets/${relSkel}`,
          ],
          r2Urls: [`${r2AssetBaseUrl}/spine42/${relSkel}`],
          extractSpec: relSkel,
          extractedSpineDir: `spine/${spineId}`,
        });
      }
    }

    const popup = String(unit.PopupFileName || "").trim();
    if (popup && !/^(?:https?:)?\/\//iu.test(popup) && !popup.startsWith("/") && !popup.startsWith("data:") && !popup.startsWith("blob:")) {
      const relPath = `UIs/03_Scenario/04_ScenarioImage/${popup}.png`;
      const upperPopup = popup.replace(/^popup/u, "Popup");
      const upperRelPath = `UIs/03_Scenario/04_ScenarioImage/${upperPopup}.png`;
      addAsset({
        key: `popup:${popup}`,
        kind: "popup",
        label: popup,
        relPath,
        primaryUrls: [
          `${primaryDataBaseUrl}/${relPath}`,
          ...(upperRelPath !== relPath ? [`${primaryDataBaseUrl}/${upperRelPath}`] : []),
        ],
        r2ObjectKeys: [`ba-story-viewer/assets/${relPath}`],
        r2Urls: [`${r2AssetBaseUrl}/${relPath}`],
        extractSpec: relPath,
        extractedRelPath: relPath,
      });
    }

    const bgmId = Number(unit.BGMId) || 0;
    if (bgmId && bgmId < 10000 && !String(unit.BgmUrl || "").trim()) {
      const bgmRow = tables.bgmById.get(bgmId);
      if (!bgmRow) {
        missingTableEntries.push({ type: "BGMId", id: bgmId, index });
      } else if (bgmRow.Path) {
        const bgmPath = Array.isArray(bgmRow.Path) ? bgmRow.Path[0] : bgmRow.Path;
        const relPath = `${bgmPath}.ogg`;
        addAsset({
          key: `bgm:${relPath}`,
          kind: "bgm",
          label: `${bgmId} (${bgmRow.Path})`,
          relPath,
          primaryUrls: [`${primaryDataBaseUrl}/${relPath}`],
          r2ObjectKeys: [`ba-story-viewer/assets/${relPath}`],
          r2Urls: [`${r2AssetBaseUrl}/${relPath}`],
          extractSpec: relPath,
          extractedRelPath: relPath,
        });
        const mp3Path = `${bgmPath}.mp3`;
        addAsset({
          key: `bgm:${mp3Path}`, kind: "bgm-mp3", label: `${bgmId} (${mp3Path})`,
          relPath: mp3Path,
          primaryUrls: [`${primaryDataBaseUrl}/${mp3Path}`],
          r2ObjectKeys: [`ba-story-viewer/assets/${mp3Path}`],
          r2Urls: [`${r2AssetBaseUrl}/${mp3Path}`],
          sourceUrls: [`${primaryDataBaseUrl}/${relPath}`, `${r2AssetBaseUrl}/${relPath}`],
          extractSpec: relPath, extractedRelPath: relPath, transcode: "mp3",
        });
      }
    }

    const sound = String(unit.Sound || "").trim();
    if (sound && !/^(?:https?:)?\/\//iu.test(sound) && !sound.startsWith("/") && !sound.startsWith("data:") && !sound.startsWith("blob:") && !/^fade\d/iu.test(sound)) {
      const relPath = `Audio/Sound/${sound}.wav`;
      addAsset({
        key: `sound:${sound}`,
        kind: "sound",
        label: sound,
        relPath,
        primaryUrls: [`${primaryDataBaseUrl}/${relPath}`],
        r2ObjectKeys: [`ba-story-viewer/assets/${relPath}`],
        r2Urls: [`${r2AssetBaseUrl}/${relPath}`],
        extractSpec: relPath,
        extractedRelPath: relPath,
      });
    }

    const scriptKr = String(unit.ScriptKr || "");
    for (const line of scriptKr.split("\n")) {
      const parts = line.split(";");
      const cmd = parts[0]?.trim();
      if (["1", "2", "3", "4", "5"].includes(cmd) && parts[1]) {
        const speaker = parts[1].trim();
        const charHash = getPlayerCharacterId(speaker);
        const charRow = tables.charById.get(charHash);
        if (!charRow) {
          missingTableEntries.push({ type: "CharacterName", speaker, id: charHash, index });
        } else if (charRow.SpinePrefabName) {
          let id = String(charRow.SpinePrefabName).split("/").pop().replace(/^CharacterSpine_/u, "");
          if (id.endsWith("ND")) id = id.slice(0, -2);
          const spineDir = `${id}_spr`;
          const relSkel = `spine/${spineDir}/${spineDir}.skel`;
          const lowerRelSkel = relSkel.toLowerCase();
          const isChOrNp = /^(?:(?:ch|np)\d+|sukeban_|schoolgirl\d+_sukebanswim_)/iu.test(id);
          addAsset({
            key: `char-spine:${spineDir}`,
            kind: "spine",
            spineId: spineDir,
            label: `${speaker} (${charRow.NameCN || charRow.NameJP || ""} / ${spineDir})`,
            relPath: relSkel,
            primaryUrls: isChOrNp
              ? [
                `${primarySpine42BaseUrl}/${lowerRelSkel}`,
                `${primarySpine42BaseUrl}/${relSkel}`,
                `${primaryDataBaseUrl}/${lowerRelSkel}`,
              ]
              : [`${primaryDataBaseUrl}/${lowerRelSkel}`, `${primarySpine42BaseUrl}/${relSkel}`],
            r2ObjectKeys: [
              `ba-story-viewer/assets/spine42/${relSkel}`,
              `ba-story-viewer/assets/${lowerRelSkel}`,
            ],
            r2Urls: [
              `${r2AssetBaseUrl}/spine42/${relSkel}`,
              `${r2AssetBaseUrl}/${lowerRelSkel}`,
            ],
            extractSpec: relSkel,
            extractedSpineDir: `spine/${spineDir}`,
          });
        }
      }
    }
  }

  return {
    assets: [...assets.values()],
    missingTableEntries,
  };
}

async function probeUrlExists(targetUrl, probeCache) {
  if (probeCache.has(targetUrl)) return probeCache.get(targetUrl);
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(targetUrl, {
        method: "HEAD",
        signal: AbortSignal.timeout(12_000),
      });
      if (response.ok) {
        probeCache.set(targetUrl, true);
        return true;
      }
      if (response.status === 404) {
        return false;
      }
    } catch {
      if (attempt === 2) return false;
    }
  }
  return false;
}

function populateOfflineAssetCache(urlStrings, localFilePath) {
  const offlineCacheDir = path.join(appRoot, ".local-files", "offline-render", "asset-cache");
  if (!fs.existsSync(offlineCacheDir) || !fs.existsSync(localFilePath)) return;
  const ext = path.extname(localFilePath) || ".bin";
  for (const urlStr of urlStrings) {
    if (!urlStr) continue;
    const normalized = urlStr.replace(/\?t=\d+$/u, "");
    const cacheFile = path.join(offlineCacheDir, `${sha256Hex(normalized)}${ext}`);
    if (!fs.existsSync(cacheFile) || fs.statSync(cacheFile).size === 0) {
      fs.copyFileSync(localFilePath, cacheFile);
    }
  }
}

export function transcodeBgmMp3(sourceFile, outputFile) {
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  const temporary = `${outputFile}.${process.pid}.tmp.mp3`;
  try {
    const result = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", sourceFile,
      "-vn", "-c:a", "libmp3lame", "-q:a", "2", temporary], { encoding: "utf8" });
    if (result.error || result.status !== 0 || !fs.existsSync(temporary) || fs.statSync(temporary).size === 0) {
      throw new Error(`BGM MP3 conversion failed: ${result.error?.message || result.stderr || sourceFile}`);
    }
    fs.renameSync(temporary, outputFile);
  } finally { fs.rmSync(temporary, { force: true }); }
  return outputFile;
}

export function containerExtractionError(code, stdout, stderr) {
  const marker = "__STORY_ASSETS_JSON__:";
  const line = stdout.split(/\r?\n/u).find(line => line.startsWith(marker));
  let missing = [];
  try { missing = JSON.parse(line?.slice(marker.length) || "{}").missing || []; } catch {}
  const details = missing.length ? `\n未能提取 ${missing.length} 项资源：\n${missing.join("\n")}` : "";
  return new Error(`Container asset extraction failed (exit ${code}):${details}\n${[stderr, stdout].filter(Boolean).join("\n")}`);
}

async function runContainerAssetExtractor(specs, logger = console) {
  if (!specs.length) return;
  const schemaPath = scenarioSchemaPath();
  const dataRoot = path.resolve(path.dirname(schemaPath), "..", "..", "..");
  const outputDir = path.join(dataRoot, "extracted", "StoryAssets");
  const dockerImage = process.env.BA_ASSET_DOWNLOADER_IMAGE || process.env.BA_DOWNLOADER_IMAGE || "ba-asset-downloader:v3.0.0";
  const runtime = resolveContainerRuntime();
  const containerProxy = containerProxyUrl(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "");
  const dockerArgs = [
    ...containerRunArgs(runtime, dataRoot),
    "--entrypoint",
    "/app/.venv/bin/python",
    dockerImage,
    "/opt/ba-story-tools/extract-story-assets.py",
    "--workspace",
    "/data",
    "--output-dir",
    "/data/extracted/StoryAssets",
    ...(containerProxy ? ["--proxy", containerProxy] : []),
    ...specs.flatMap(spec => ["--asset", spec]),
  ];
  logger.log(
    `[base-assets] 启动容器按需解包 ${specs.length} 项日服缺失资源: ${specs.join(", ")}`,
  );
  await new Promise((resolve, reject) => {
    const child = spawn(runtime, dockerArgs, {
      cwd: appRoot,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderrBuf = "";
    let stdoutBuf = "";
    const handleChunk = (chunk, isErr = false) => {
      const text = chunk.toString("utf8");
      if (isErr) stderrBuf += text;
      else stdoutBuf += text;
      for (const line of text.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed) logger.log(`[container] ${trimmed}`);
      }
    };
    child.stdout.on("data", chunk => handleChunk(chunk, false));
    child.stderr.on("data", chunk => handleChunk(chunk, true));
    child.on("error", reject);
    child.on("close", code => {
      if (code !== 0) {
        reject(
          containerExtractionError(code, stdoutBuf, stderrBuf),
        );
      } else {
        resolve();
      }
    });
  });
  return outputDir;
}

export async function ensureStoryBaseAssets(
  storyOrPath,
  { checkOnly = false, logger = console } = {},
) {
  const story = typeof storyOrPath === "string"
    ? parseLocalJson(fs.readFileSync(path.resolve(storyOrPath), "utf8"))
    : storyOrPath;

  if (!checkOnly) {
    await syncPlayerExcelTablesToR2({ logger });
  } else {
    syncPlayerExcelTablesFromUnpacked();
  }

  const scan = scanStoryBaseAssets(story);
  if (scan.missingTableEntries.length > 0) {
    logger.warn(
      `[base-assets] Missing Excel table entries (${scan.missingTableEntries.length}): ` +
      JSON.stringify(scan.missingTableEntries.slice(0, 5)),
    );
  }

  const probeCachePath = path.join(
    appRoot,
    ".local-files",
    "player-data",
    ".base-asset-probe-cache.json",
  );
  const persistedProbe = fs.existsSync(probeCachePath)
    ? parseLocalJson(fs.readFileSync(probeCachePath, "utf8"))
    : { okUrls: [] };
  const probeCache = new Map((persistedProbe.okUrls || []).map(u => [u, true]));

  const primaryOk = [];
  const r2Ok = [];
  const missingFromAll = [];

  logger.log(`[base-assets] 共扫描到 ${scan.assets.length} 项去重底库资源，开始探测主站 CDN 与 R2 可用性...`);
  for (let idx = 0; idx < scan.assets.length; idx++) {
    const item = scan.assets[idx];
    if (idx > 0 && idx % 20 === 0) {
      logger.log(
        `[base-assets] 探测进度 ${idx}/${scan.assets.length}（主站就绪 ${primaryOk.length}，R2兜底 ${r2Ok.length}，缺失 ${missingFromAll.length}）...`,
      );
    }
    let foundPrimary = false;
    for (const candidateUrl of item.primaryUrls) {
      if (await probeUrlExists(candidateUrl, probeCache)) {
        foundPrimary = true;
        break;
      }
    }
    if (foundPrimary) {
      primaryOk.push(item);
      continue;
    }

    let foundR2 = false;
    for (const r2Url of item.r2Urls) {
      if (await probeUrlExists(r2Url, probeCache)) {
        foundR2 = true;
        break;
      }
    }
    if (foundR2) {
      r2Ok.push(item);
      logger.log(`[base-assets] ☁️ R2 兜底池已存在: [${item.kind}] ${item.label}`);
      continue;
    }

    missingFromAll.push(item);
    logger.log(`[base-assets] ⚠️ 主站与 R2 均缺失: [${item.kind}] ${item.label}`);
  }
  logger.log(
    `[base-assets] 探测完成：共 ${scan.assets.length} 项（主站 ${primaryOk.length}，R2 已存在 ${r2Ok.length}，待解包 ${missingFromAll.length}）`,
  );

  const extractedAndUploaded = [];
  if (!checkOnly && missingFromAll.length > 0) {
    const prepared = new Map();
    // The public pool may contain the original OGG but lack the MP3 requested
    // by use-mp3 players. Reuse that source before downloading game containers.
    for (const item of missingFromAll.filter(item => item.transcode === "mp3")) {
      for (const sourceUrl of item.sourceUrls) {
        try {
          const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(30_000) });
          if (!response.ok) continue;
          const sourceFile = path.join(appRoot, ".local-files", "base-assets", "audio-source", item.extractedRelPath);
          fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
          fs.writeFileSync(sourceFile, Buffer.from(await response.arrayBuffer()));
          const probe = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a:0",
            "-show_entries", "stream=codec_type", "-of", "csv=p=0", sourceFile], { encoding: "utf8" });
          if (probe.status !== 0 || probe.stdout.trim() !== "audio") throw new Error("BGM source is not decodable audio");
          prepared.set(item.key, sourceFile);
          logger.log(`[base-assets] Downloaded original BGM for MP3 compatibility: ${sourceUrl}`);
          break;
        } catch (error) {
          logger.warn(`[base-assets] BGM source unavailable: ${sourceUrl} (${error.message})`);
        }
      }
    }
    const specs = [...new Set(missingFromAll.filter(item => !prepared.has(item.key)).map(item => item.extractSpec).filter(Boolean))];
    const extractedRoot = specs.length ? await runContainerAssetExtractor(specs, logger) : "";

    for (const item of missingFromAll) {
      if (item.kind === "spine") {
        const localSpineDir = path.join(extractedRoot, item.extractedSpineDir);
        if (!fs.existsSync(localSpineDir)) {
          throw new Error(`Expected extracted Spine directory not found: ${localSpineDir}`);
        }
        const files = fs.readdirSync(localSpineDir).filter(f => !f.startsWith("."));
        const uploadedUrls = [];
        for (const fileName of files) {
          const localFile = path.join(localSpineDir, fileName);
          if (!fs.statSync(localFile).isFile()) continue;
          const relExact = `spine/${item.spineId}/${fileName}`;
          const relLower = relExact.toLowerCase();
          const keySpine42 = `ba-story-viewer/assets/spine42/${relExact}`;
          const keyLower = `ba-story-viewer/assets/${relLower}`;
          const url1 = await uploadFileToR2(localFile, keySpine42);
          const url2 = await uploadFileToR2(localFile, keyLower);
          uploadedUrls.push(url1, url2);
          probeCache.set(url1, true);
          probeCache.set(url2, true);
          populateOfflineAssetCache(
            [
              `${primarySpine42BaseUrl}/${relExact}`,
              `${primaryDataBaseUrl}/${relLower}`,
              url1,
              url2,
            ],
            localFile,
          );
        }
        extractedAndUploaded.push({
          key: item.key,
          kind: item.kind,
          label: item.label,
          uploadedUrls,
        });
        logger.log(`[base-assets] Extracted & uploaded Spine ${item.spineId} (${files.length} files) to R2`);
      } else {
        let localFile = prepared.get(item.key) || path.join(extractedRoot, item.extractedRelPath);
        if (!fs.existsSync(localFile)) {
          throw new Error(`Expected extracted media file not found: ${localFile}`);
        }
        if (item.transcode === "mp3") {
          const output = path.join(appRoot, ".local-files", "base-assets", "audio-mp3", item.relPath);
          transcodeBgmMp3(localFile, output);
          localFile = output;
        }
        const uploadedUrls = [];
        for (const objectKey of item.r2ObjectKeys) {
          const publicUrl = await uploadFileToR2(localFile, objectKey);
          uploadedUrls.push(publicUrl);
          probeCache.set(publicUrl, true);
        }
        populateOfflineAssetCache([...item.primaryUrls, ...uploadedUrls], localFile);
        extractedAndUploaded.push({
          key: item.key,
          kind: item.kind,
          label: item.label,
          uploadedUrls,
        });
        logger.log(`[base-assets] Extracted & uploaded ${item.kind} ${item.label} -> ${uploadedUrls[0]}`);
      }
    }
  }

  fs.mkdirSync(path.dirname(probeCachePath), { recursive: true });
  fs.writeFileSync(
    probeCachePath,
    `${serializeLocalJson({ updatedAt: new Date().toISOString(), okUrls: [...probeCache.keys()] })}\n`,
  );

  return {
    totalAssets: scan.assets.length,
    primaryOkCount: primaryOk.length,
    r2FallbackCount: r2Ok.length + extractedAndUploaded.length,
    alreadyOnR2Count: r2Ok.length,
    newlyExtractedCount: extractedAndUploaded.length,
    unresolvedCount: checkOnly ? missingFromAll.length : 0,
    missingTableEntries: scan.missingTableEntries,
    r2FallbackAssets: [
      ...r2Ok.map(item => ({ key: item.key, kind: item.kind, label: item.label, status: "already-on-r2" })),
      ...extractedAndUploaded.map(item => ({ ...item, status: "extracted-and-uploaded" })),
    ],
    unresolvedAssets: checkOnly
      ? missingFromAll.map(item => ({
        key: item.key,
        kind: item.kind,
        label: item.label,
        extractSpec: item.extractSpec,
      }))
      : [],
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const checkOnly = argv.includes("--check-only");
  const target = argv.find(arg => !arg.startsWith("-"));
  if (!target) {
    console.log(
      "Usage: node ./tools/create-story/ensure-story-base-assets.mjs <story-json-path> [--check-only]",
    );
    process.exitCode = 1;
    return;
  }
  const activeProxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY;
  if (
    activeProxy &&
    !process.execArgv.includes("--use-env-proxy") &&
    !(process.env.NODE_OPTIONS || "").includes("--use-env-proxy")
  ) {
    const child = spawnSync(
      process.execPath,
      ["--use-env-proxy", ...process.argv.slice(1)],
      { stdio: "inherit", env: process.env },
    );
    process.exit(child.status ?? 0);
  }
  const summary = await ensureStoryBaseAssets(target, { checkOnly });
  console.log(JSON.stringify(summary, null, 2));
}

const isDirectRun =
  process.argv[1] && url.pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  main().catch(error => {
    console.error(error.stack || error.message);
    process.exit(1);
  });
}
