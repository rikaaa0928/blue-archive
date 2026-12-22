import fs from "node:fs";
import path from "node:path";

import { parseScenarioScriptSpeakers } from "../../../create-story/scenario-script-speakers.mjs";
import {
  appRoot,
  assertInsideDirectory,
  isInsideDirectory,
  localFilesRoot,
  nowIso,
  publicStoryPath,
  readJson,
  validateStoryIdentity,
  writeJsonAtomic,
} from "./utils.mjs";
import { listWorkspaces, loadWorkspace } from "./workspaces.mjs";

export const customStoriesRoot = path.join(localFilesRoot, "custom-stories");
const customAssetsUrlPrefix = "/custom-assets/";
const projectVersionPattern = /^(.+?)_v(\d+)$/iu;

const customMediaContentTypes = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
  [".opus", "audio/ogg"],
  [".flac", "audio/flac"],
  [".m4a", "audio/mp4"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".json", "application/json; charset=utf-8"],
]);

export function customAssetContentType(filePath) {
  return customMediaContentTypes.get(path.extname(filePath).toLowerCase()) || "application/octet-stream";
}

export function isCustomResourceUrl(value) {
  const text = String(value ?? "").trim();
  return /^(?:https?:)?\/\//iu.test(text) || text.startsWith("/") || text.startsWith("data:") || text.startsWith("blob:");
}

export function extractCustomStoryTitles(story, fallback = "") {
  const rows = Array.isArray(story?.content) ? story.content : [];
  const titleRow = rows.find(u => /^#title;/iu.test(String(u?.ScriptKr ?? "").trim()));
  const cleanJoined = value => String(value ?? "")
    .split(";")
    .map(part => part.trim())
    .filter(Boolean)
    .join(" · ");

  let titleCn = String(story?.titleCn || story?.title || "").trim();
  let titleJp = String(story?.titleJp || "").trim();

  if (titleRow) {
    if (!titleCn) titleCn = cleanJoined(titleRow.TextCn || titleRow.ScriptKr?.replace(/^#title;/iu, ""));
    if (!titleJp) titleJp = cleanJoined(titleRow.TextJp);
  }
  if (!titleCn) {
    const placeRow = rows.find(u => /^#place;/iu.test(String(u?.ScriptKr ?? "").trim()));
    if (placeRow?.TextCn) titleCn = String(placeRow.TextCn).trim();
    if (placeRow?.TextJp && !titleJp) titleJp = String(placeRow.TextJp).trim();
  }
  if (!titleCn) {
    const lineRow = rows.find(u => String(u?.TextCn ?? "").trim() && !/^#/.test(String(u.TextCn).trim()));
    if (lineRow) {
      const cleaned = String(lineRow.TextCn).replace(/^\[[^\]]+\]\s*/gu, "").replace(/\s+/gu, " ").trim();
      titleCn = cleaned.length > 42 ? `${cleaned.slice(0, 42)}…` : cleaned;
    }
  }
  if (!titleJp) {
    const lineRow = rows.find(u => String(u?.TextJp ?? "").trim());
    if (lineRow) {
      const cleaned = String(lineRow.TextJp).replace(/\[ruby=[^\]]*\](.*?)\[\/ruby\]/gu, "$1").replace(/^\[[^\]]+\]\s*/gu, "").replace(/\s+/gu, " ").trim();
      titleJp = cleaned.length > 42 ? `${cleaned.slice(0, 42)}…` : cleaned;
    }
  }
  return {
    titleCn: titleCn || fallback || "未命名自定义剧情",
    titleJp: titleJp || "",
  };
}

function resolveCandidateDirectory(candidate, baseDirs = []) {
  const raw = String(candidate ?? "").trim();
  if (!raw) return [];
  const candidates = path.isAbsolute(raw)
    ? [path.resolve(raw)]
    : baseDirs.filter(Boolean).map(dir => path.resolve(dir, raw));
  return candidates.filter(dir => isInsideDirectory(appRoot, dir) && fs.existsSync(dir) && fs.statSync(dir).isDirectory());
}

export function resolveCustomAssetsDirsForWorkspace(identityOrId) {
  const workspace = loadWorkspace(identityOrId);
  const statePath = path.join(
    workspace.paths.root, "versions", workspace.activeVersionId || "v001", "production", "state.json",
  );
  const state = readJson(statePath, {});
  const baseStoryPath = path.join(
    workspace.paths.root, "versions", workspace.activeVersionId || "v001", "production", "base-story.json",
  );
  const baseStory = readJson(baseStoryPath, null);
  const workspaceCustomStory = readJson(path.join(workspace.paths.root, "custom-base-story.json"), null);

  const storySourcePaths = [
    state.base?.customStoryPath,
    workspace.customStoryPath,
  ].filter(Boolean).map(p => path.resolve(String(p)));
  const storySourceDirs = storySourcePaths.map(p => path.dirname(p));

  const ordered = [
    path.join(workspace.paths.root, "custom-assets"),
    ...resolveCandidateDirectory(state.base?.customAssetsDir, [...storySourceDirs, workspace.paths.root, appRoot]),
    ...resolveCandidateDirectory(workspace.customAssetsDir, [...storySourceDirs, workspace.paths.root, appRoot]),
    ...storySourceDirs.map(dir => path.join(dir, "custom-assets")),
    ...resolveCandidateDirectory(baseStory?.customAssetsDir, [...storySourceDirs, workspace.paths.root, appRoot]),
    ...resolveCandidateDirectory(workspaceCustomStory?.customAssetsDir, [...storySourceDirs, workspace.paths.root, appRoot]),
  ];

  if (fs.existsSync(customStoriesRoot)) {
    for (const entry of fs.readdirSync(customStoriesRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        ordered.push(path.join(customStoriesRoot, entry.name, "custom-assets"));
      }
    }
  }
  ordered.push(path.join(localFilesRoot, "custom-assets"));

  return ordered
    .map(dir => path.resolve(dir))
    .filter((dir, index, all) =>
      all.indexOf(dir) === index &&
      isInsideDirectory(appRoot, dir) &&
      fs.existsSync(dir) &&
      fs.statSync(dir).isDirectory());
}

export function resolveCustomAssetFileForDirs(relPath, dirs = []) {
  const cleanRel = decodeURIComponent(String(relPath ?? "")).replace(/^\/+/u, "");
  if (!cleanRel || cleanRel.includes("\0")) return "";
  for (const dir of dirs) {
    try {
      const candidate = assertInsideDirectory(dir, path.join(dir, cleanRel), "custom asset");
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Escaped or missing in this candidate root; continue searching next valid dir.
    }
  }
  return "";
}

export function resolveCustomAssetFileForWorkspace(identityOrId, relPath) {
  return resolveCustomAssetFileForDirs(relPath, resolveCustomAssetsDirsForWorkspace(identityOrId));
}

export function resolveCustomAssetFileGlobal(relPath, preferredWorkspaceId = "") {
  if (preferredWorkspaceId) {
    try {
      const hit = resolveCustomAssetFileForWorkspace(preferredWorkspaceId, relPath);
      if (hit) return hit;
    } catch {}
  }
  const dirs = [];
  for (const ws of listWorkspaces().filter(item => !item.corrupt && item.identity?.type === "other")) {
    try {
      dirs.push(...resolveCustomAssetsDirsForWorkspace(ws.id));
    } catch {}
  }
  if (fs.existsSync(customStoriesRoot)) {
    for (const entry of fs.readdirSync(customStoriesRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        const dir = path.join(customStoriesRoot, entry.name, "custom-assets");
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) dirs.push(dir);
      }
    }
  }
  const shared = path.join(localFilesRoot, "custom-assets");
  if (fs.existsSync(shared) && fs.statSync(shared).isDirectory()) dirs.push(shared);
  const uniqueDirs = [...new Set(dirs.map(d => path.resolve(d)))];
  return resolveCustomAssetFileForDirs(relPath, uniqueDirs);
}

export function rewriteCustomAssetUrl(value, workspaceId) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith(customAssetsUrlPrefix)) return value;
  const rel = trimmed.slice(customAssetsUrlPrefix.length);
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/custom-assets/${rel}`;
}

export function rewriteCustomAssetUrlsForWorkspace(story, workspaceId) {
  if (!story || !Array.isArray(story.content)) return story;
  const fields = ["BGName", "BGUrl", "BgmUrl", "PopupFileName", "Sound", "VoiceJp"];
  return {
    ...story,
    content: story.content.map(unit => {
      if (!unit || typeof unit !== "object") return unit;
      const next = { ...unit };
      for (const field of fields) {
        if (typeof next[field] === "string" && next[field].trim().startsWith(customAssetsUrlPrefix)) {
          next[field] = rewriteCustomAssetUrl(next[field], workspaceId);
        }
      }
      return next;
    }),
  };
}

function matchEpisodeRenderFile(projectDir, storyId) {
  const rendersDir = path.join(projectDir, "renders");
  if (!fs.existsSync(rendersDir) || !fs.statSync(rendersDir).isDirectory()) return null;
  const mp4s = fs.readdirSync(rendersDir)
    .filter(name => /\.mp4$/iu.test(name))
    .sort((a, b) => a.localeCompare(b));
  if (!mp4s.length) return null;

  const partMatch = /^(part\d+)(?:_story)?(?:_(v\d+))?$/iu.exec(storyId);
  const exactStem = mp4s.find(name => name.replace(/\.mp4$/iu, "").toLowerCase() === storyId.toLowerCase());
  let chosen = exactStem || null;
  if (!chosen && partMatch) {
    const partToken = partMatch[1].toLowerCase();
    const versionToken = partMatch[2]?.toLowerCase() || "";
    const episodePattern = versionToken
      ? new RegExp(`^${partToken}(?:_story)?(?:_cn|_en|_jp)?_${versionToken}$`, "iu")
      : new RegExp(`^${partToken}(?:_story)?(?:_cn|_en|_jp)?$`, "iu");
    chosen = mp4s.find(name => episodePattern.test(name.replace(/\.mp4$/iu, ""))) || null;
    if (!chosen) {
      const looser = mp4s.filter(name => {
        const stem = name.replace(/\.mp4$/iu, "").toLowerCase();
        if (!stem.includes(partToken)) return false;
        return versionToken ? stem.includes(versionToken) : !/_v\d+/iu.test(stem);
      });
      chosen = looser.at(-1) || null;
    }
  }
  if (!chosen) return null;
  const fullPath = path.join(rendersDir, chosen);
  const stat = fs.statSync(fullPath);
  return { name: chosen, path: fullPath, size: stat.size };
}

export function findImportedRenderVideo(identityOrId) {
  const workspace = loadWorkspace(identityOrId);
  const statePath = path.join(
    workspace.paths.root, "versions", workspace.activeVersionId || "v001", "production", "state.json",
  );
  const state = readJson(statePath, {});
  const explicit = state.base?.importedRecording?.path;
  if (explicit && isInsideDirectory(appRoot, explicit) && fs.existsSync(explicit) && fs.statSync(explicit).isFile()) {
    return {
      name: path.basename(explicit),
      path: path.resolve(explicit),
      size: fs.statSync(explicit).size,
    };
  }
  const sourcePath = state.base?.customStoryPath || workspace.customStoryPath;
  if (sourcePath && isInsideDirectory(customStoriesRoot, sourcePath)) {
    const projectDir = path.dirname(path.resolve(sourcePath));
    return matchEpisodeRenderFile(projectDir, workspace.identity.storyId);
  }
  return null;
}

export function readManifestLenient(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return readJson(filePath, null);
  } catch {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const fields = Array.isArray(parsed?.__localPaths?.fields) ? parsed.__localPaths.fields : [];
      for (const entry of fields) {
        if (!Array.isArray(entry?.keys) || !entry.keys.length) continue;
        let parent = parsed;
        let ok = true;
        for (const key of entry.keys.slice(0, -1)) {
          if (!parent || !Object.hasOwn(parent, key)) { ok = false; break; }
          parent = parent[key];
        }
        const leaf = entry.keys.at(-1);
        if (ok && parent && Object.hasOwn(parent, leaf) && typeof parent[leaf] === "string" && !path.isAbsolute(parent[leaf])) {
          parent[leaf] = path.resolve(appRoot, parent[leaf]);
        }
      }
      if (parsed && typeof parsed === "object") delete parsed.__localPaths;
      return parsed;
    } catch {
      return null;
    }
  }
}

export function resolveCustomTtsSeedSource({ storyId, customStoryPath }) {
  if (!customStoryPath || !fs.existsSync(customStoryPath)) return null;
  const projectDir = path.dirname(path.resolve(customStoryPath));
  const versionMatch = projectVersionPattern.exec(storyId);
  const partMatch = /^(part\d+)/iu.exec(storyId);
  const versionTag = versionMatch ? `v${versionMatch[2]}` : "";
  const candidateDirs = [
    ...(versionTag ? [path.join(projectDir, `.tts-build-${versionTag}`)] : []),
    ...fs.readdirSync(projectDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name.startsWith(".tts-build"))
      .map(entry => path.join(projectDir, entry.name))
      .sort((a, b) => b.localeCompare(a)),
  ].filter((dir, index, arr) => arr.indexOf(dir) === index && fs.existsSync(dir));

  let manifestPath = "";
  for (const ttsDir of candidateDirs) {
    const candidates = [
      ...(partMatch ? [path.join(ttsDir, partMatch[1].toLowerCase(), "voice-zero-tts-manifest.json")] : []),
      path.join(ttsDir, "voice-zero-tts-manifest.json"),
      ...fs.readdirSync(ttsDir, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => path.join(ttsDir, entry.name, "voice-zero-tts-manifest.json")),
    ];
    for (const candidate of candidates) {
      if (!fs.existsSync(candidate)) continue;
      const manifest = readManifestLenient(candidate);
      if (manifest && (manifest.storyId === storyId || partMatch && candidate.includes(`${path.sep}${partMatch[1].toLowerCase()}${path.sep}`))) {
        manifestPath = candidate;
        break;
      }
    }
    if (manifestPath) break;
  }

  let collectiveConfigPath = "";
  const configCandidates = [
    ...(partMatch && versionTag ? [path.join(projectDir, `${partMatch[1].toLowerCase()}_${versionTag}_collective_config.json`)] : []),
    ...(partMatch ? [path.join(projectDir, `${partMatch[1].toLowerCase()}_collective_config.json`)] : []),
  ];
  for (const candidate of configCandidates) {
    if (fs.existsSync(candidate)) {
      collectiveConfigPath = candidate;
      break;
    }
  }
  return {
    manifestPath: manifestPath || null,
    collectiveConfigPath: collectiveConfigPath || null,
  };
}

export function seedCustomTtsManifestCache({ productionPaths: paths, seedManifestPath, story }) {
  if (!seedManifestPath || !fs.existsSync(seedManifestPath)) return null;
  const seed = readManifestLenient(seedManifestPath);
  if (!seed || !seed.tasks || typeof seed.tasks !== "object") return null;

  const existingManifest = readJson(paths.ttsManifest, { schemaVersion: 1, tasks: {}, references: {} });
  const cacheDir = path.join(paths.ttsRoot, "imported-cache");
  fs.mkdirSync(cacheDir, { recursive: true });

  const copyIntoCache = filePath => {
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return "";
    const target = path.join(cacheDir, path.basename(filePath));
    if (!fs.existsSync(target)) {
      fs.copyFileSync(filePath, target);
    }
    return target;
  };

  const seededTasks = {};
  for (const [key, rawTask] of Object.entries(seed.tasks)) {
    if (!rawTask || typeof rawTask !== "object") continue;
    const task = structuredClone(rawTask);
    if (task.audioPath) {
      const copied = copyIntoCache(task.audioPath);
      if (copied) task.audioPath = copied;
    }
    if (task.speakerNormalization?.sourcePath) {
      const copiedSource = copyIntoCache(task.speakerNormalization.sourcePath);
      if (copiedSource) task.speakerNormalization.sourcePath = copiedSource;
    }
    if (task.members && typeof task.members === "object") {
      for (const member of Object.values(task.members)) {
        if (member?.audioPath) {
          const copiedMember = copyIntoCache(member.audioPath);
          if (copiedMember) member.audioPath = copiedMember;
        }
        if (member?.speakerNormalization?.sourcePath) {
          const copiedSource = copyIntoCache(member.speakerNormalization.sourcePath);
          if (copiedSource) member.speakerNormalization.sourcePath = copiedSource;
        }
      }
    }
    seededTasks[key] = task;
  }

  const mergedReferences = { ...(seed.references || {}), ...(existingManifest.references || {}) };
  const mergedManifest = {
    ...seed,
    ...existingManifest,
    provider: seed.provider || existingManifest.provider || "gufo",
    ttsBaseUrl: seed.ttsBaseUrl || existingManifest.ttsBaseUrl,
    model: seed.model || existingManifest.model,
    storyId: paths.workspace?.identity?.storyId || seed.storyId,
    references: mergedReferences,
    tasks: Object.keys(existingManifest.tasks || {}).length ? existingManifest.tasks : seededTasks,
  };
  delete mergedManifest.__localPaths;
  writeJsonAtomic(paths.ttsManifest, mergedManifest);

  const voiceOutputsPath = path.join(paths.sharedRoot || paths.root, "voice-outputs.json");
  if (!fs.existsSync(voiceOutputsPath)) {
    const provider = mergedManifest.provider === "zerotts" ? "zerotts" : "gufo";
    writeJsonAtomic(voiceOutputsPath, {
      providers: [provider],
      legacyProvider: provider,
      activeProvider: provider,
    });
  }

  return {
    provider: mergedManifest.provider,
    seededTasks: Object.keys(seededTasks).length,
    storyRows: Array.isArray(story?.content) ? story.content.length : 0,
  };
}

function summarizeWorkspaceForCatalog(workspace) {
  if (!workspace) return { workspaceId: null, hasProduction: false };
  const prodStatePath = path.join(
    workspace.paths.root, "versions", workspace.activeVersionId || "v001", "production", "state.json",
  );
  if (!fs.existsSync(prodStatePath)) {
    return { workspaceId: workspace.id, hasProduction: false };
  }
  const prodRoot = path.dirname(prodStatePath);
  const cn = readJson(path.join(prodRoot, "tracks/cn/current.json"), {});
  const script = readJson(path.join(prodRoot, "tracks/voice/script.json"), {});
  const speakers = readJson(path.join(prodRoot, "tracks/voice/speakers.json"), {});
  const voiceOutputs = readJson(path.join(prodRoot, "voice-outputs.json"), {});
  const legacyProvider = voiceOutputs.activeProvider || "gufo";
  const ttsManifest = readJson(path.join(prodRoot, "tracks/voice/tts/manifest.json"), null)
    || readJson(path.join(prodRoot, `voice-outputs/${legacyProvider}/tts/manifest.json`), null);
  const tasks = Object.values(ttsManifest?.tasks || {});
  return {
    workspaceId: workspace.id,
    hasProduction: true,
    cnReady: Boolean(cn.approvedAt),
    voiceScriptReady: Boolean(script.approvedAt),
    speakerCount: Array.isArray(speakers.items) ? speakers.items.length : 0,
    ttsCompleted: tasks.filter(t => String(t?.status).toUpperCase() === "COMPLETED").length,
    ttsTotal: tasks.length,
  };
}

export function discoverCustomStoryCatalog() {
  const workspaces = listWorkspaces().filter(w => !w.corrupt && w.identity?.type === "other");
  const workspaceByStoryId = new Map(workspaces.map(w => [w.identity.storyId, w]));
  const coveredStoryIds = new Set();
  const projects = [];

  if (fs.existsSync(customStoriesRoot)) {
    const projectDirs = fs.readdirSync(customStoriesRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith("."))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const dirEntry of projectDirs) {
      const projectDir = path.join(customStoriesRoot, dirEntry.name);
      const jsonFiles = fs.readdirSync(projectDir, { withFileTypes: true })
        .filter(entry => entry.isFile() && /\.json$/iu.test(entry.name) && !entry.name.startsWith("."))
        .map(entry => entry.name)
        .sort((a, b) => a.localeCompare(b));

      const rawEpisodes = [];
      for (const fileName of jsonFiles) {
        const filePath = path.join(projectDir, fileName);
        let parsed;
        try {
          parsed = readJson(filePath, null);
        } catch {
          continue;
        }
        if (!parsed || !Array.isArray(parsed.content) || parsed.content.length === 0) continue;
        const stem = path.basename(fileName, ".json");
        try {
          validateStoryIdentity({ type: "other", storyId: stem });
        } catch {
          continue;
        }
        const versionMatch = projectVersionPattern.exec(stem);
        const baseKey = versionMatch ? versionMatch[1] : stem;
        const versionNumber = versionMatch ? Number(versionMatch[2]) : 1;
        const titles = extractCustomStoryTitles(parsed, stem);
        const voicedCount = parsed.content.filter(u => String(u?.VoiceJp ?? "").trim()).length;
        const speakerSet = new Set();
        for (const unit of parsed.content) {
          const { dialogueSpeaker } = parseScenarioScriptSpeakers(unit);
          if (dialogueSpeaker) speakerSet.add(dialogueSpeaker);
        }
        rawEpisodes.push({
          storyId: stem,
          baseKey,
          versionNumber,
          fileName,
          filePath,
          groupId: String(parsed.GroupId ?? ""),
          titleCn: titles.titleCn,
          titleJp: titles.titleJp,
          rowCount: parsed.content.length,
          voicedCount,
          speakerCount: speakerSet.size,
          hasCustomAssets: Boolean(
            (parsed.customAssetsDir && fs.existsSync(path.resolve(projectDir, String(parsed.customAssetsDir)))) ||
            fs.existsSync(path.join(projectDir, "custom-assets")) ||
            parsed.content.some(u => isCustomResourceUrl(u?.BGName) || isCustomResourceUrl(u?.VoiceJp) || isCustomResourceUrl(u?.BGUrl)),
          ),
          customAssetsDir: parsed.customAssetsDir
            ? path.resolve(projectDir, String(parsed.customAssetsDir))
            : (fs.existsSync(path.join(projectDir, "custom-assets")) ? path.join(projectDir, "custom-assets") : ""),
        });
      }

      if (!rawEpisodes.length) continue;

      const maxVersionByBaseKey = new Map();
      for (const ep of rawEpisodes) {
        maxVersionByBaseKey.set(ep.baseKey, Math.max(maxVersionByBaseKey.get(ep.baseKey) ?? 0, ep.versionNumber));
      }

      const episodes = rawEpisodes.map(ep => {
        const latestVersion = maxVersionByBaseKey.get(ep.baseKey) ?? ep.versionNumber;
        const isLegacyDraft = ep.versionNumber < latestVersion;
        const ws = workspaceByStoryId.get(ep.storyId);
        if (ws) coveredStoryIds.add(ep.storyId);
        const wsSummary = summarizeWorkspaceForCatalog(ws);
        const render = matchEpisodeRenderFile(projectDir, ep.storyId);
        const seedSource = resolveCustomTtsSeedSource({ storyId: ep.storyId, customStoryPath: ep.filePath });
        const published = fs.existsSync(publicStoryPath({ type: "other", storyId: ep.storyId }));
        return {
          ...ep,
          projectSlug: dirEntry.name,
          isPrimary: !isLegacyDraft,
          isLegacyDraft,
          renderName: render?.name || null,
          renderSize: render?.size || 0,
          hasSeedManifest: Boolean(seedSource?.manifestPath),
          published,
          ...wsSummary,
        };
      }).sort((a, b) => {
        if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
        return a.storyId.localeCompare(b.storyId);
      });

      const primaryWithAssets = episodes.find(e => e.isPrimary && e.hasCustomAssets) || episodes[0];
      const projectMeta = readJson(path.join(projectDir, "project.json"), {});
      projects.push({
        kind: "custom-project",
        projectSlug: dirEntry.name,
        title: String(projectMeta.title || (dirEntry.name === "part2-fake-president-ending" ? "第二部 假会长结局 IF（Second Story 尾声）" : dirEntry.name)),
        projectDir,
        hasCustomAssets: fs.existsSync(path.join(projectDir, "custom-assets")) || Boolean(primaryWithAssets?.hasCustomAssets),
        episodeCount: episodes.filter(e => e.isPrimary).length,
        totalEpisodeFiles: episodes.length,
        episodes,
      });
    }
  }

  const standaloneEpisodes = [];
  for (const ws of workspaces) {
    const storyId = ws.identity.storyId;
    if (coveredStoryIds.has(storyId)) continue;
    const baseStory = readJson(
      path.join(ws.paths.root, "versions", ws.activeVersionId || "v001", "production", "base-story.json"),
      null,
    ) || readJson(path.join(ws.paths.root, "custom-base-story.json"), null);
    if (!baseStory || !Array.isArray(baseStory.content)) continue;
    const titles = extractCustomStoryTitles(baseStory, ws.title || storyId);
    const wsSummary = summarizeWorkspaceForCatalog(ws);
    standaloneEpisodes.push({
      storyId,
      baseKey: storyId,
      versionNumber: 1,
      fileName: "",
      filePath: ws.customStoryPath || "",
      projectSlug: ws.projectSlug || "_standalone",
      groupId: String(baseStory.GroupId ?? ""),
      titleCn: ws.title || titles.titleCn,
      titleJp: titles.titleJp,
      rowCount: baseStory.content.length,
      voicedCount: baseStory.content.filter(u => String(u?.VoiceJp ?? "").trim()).length,
      speakerCount: 0,
      hasCustomAssets: resolveCustomAssetsDirsForWorkspace(ws.id).length > 0,
      customAssetsDir: ws.customAssetsDir || "",
      isPrimary: true,
      isLegacyDraft: false,
      renderName: findImportedRenderVideo(ws.id)?.name || null,
      published: fs.existsSync(publicStoryPath({ type: "other", storyId })),
      ...wsSummary,
    });
  }

  if (standaloneEpisodes.length) {
    projects.push({
      kind: "standalone",
      projectSlug: "_standalone",
      title: "独立自定义剧情工作区",
      projectDir: "",
      hasCustomAssets: standaloneEpisodes.some(e => e.hasCustomAssets),
      episodeCount: standaloneEpisodes.length,
      totalEpisodeFiles: standaloneEpisodes.length,
      episodes: standaloneEpisodes.sort((a, b) => a.storyId.localeCompare(b.storyId)),
    });
  }

  return projects;
}

export function isCustomStoryWorkspaceId(workspaceId) {
  try {
    return loadWorkspace(workspaceId).identity?.type === "other";
  } catch {
    return false;
  }
}

export function customBaseStoryPath(workspace) {
  return path.join(workspace.paths.root, "custom-base-story.json");
}

export function saveWorkspaceCustomBaseStory(workspace, story) {
  writeJsonAtomic(customBaseStoryPath(workspace), story);
}
