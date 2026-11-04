import path from "node:path";
import { fileURLToPath } from "node:url";

export const storyAppRoot = fileURLToPath(new URL("../../", import.meta.url));
const repoRoot = path.resolve(storyAppRoot, "../..");
const metadataKey = "__localPaths";

// Relative environment paths always use the app root, never the caller's cwd.
export function configuredPath(value, fallback) {
  return path.resolve(storyAppRoot, value || fallback);
}

export function assetDataDirectory() {
  if (process.env.BA_ASSET_DATA_DIR) return configuredPath(process.env.BA_ASSET_DATA_DIR);
  if (process.env.BA_SCENARIO_SCHEMA_PATH) {
    const directory = path.dirname(configuredPath(process.env.BA_SCENARIO_SCHEMA_PATH));
    if (directory.endsWith(`${path.sep}extracted${path.sep}Table${path.sep}ExcelDB`)) {
      return path.resolve(directory, "../../..");
    }
  }
  return configuredPath(".local-files/ba-asset-data");
}

export function scenarioSchemaPath() {
  return configuredPath(process.env.BA_SCENARIO_SCHEMA_PATH,
    path.join(assetDataDirectory(), "extracted/Table/ExcelDB/ScenarioScriptDBSchema.json"));
}

export function globalTableDirectory() {
  if (process.env.BA_GLOBAL_TABLE_DIR) return configuredPath(process.env.BA_GLOBAL_TABLE_DIR);
  if (process.env.BA_GLOBAL_SCENARIO_SCHEMA_PATH) {
    return path.dirname(configuredPath(process.env.BA_GLOBAL_SCENARIO_SCHEMA_PATH));
  }
  return path.join(assetDataDirectory(), "gl/android/extracted/Table/ExcelDB");
}

export function globalScenarioSchemaPath() {
  return configuredPath(process.env.BA_GLOBAL_SCENARIO_SCHEMA_PATH,
    path.join(globalTableDirectory(), "ScenarioScriptDBSchema.json"));
}

function roots() {
  const custom = JSON.parse(process.env.BA_PATH_ROOTS || "{}");
  if (!custom || Array.isArray(custom) || typeof custom !== "object") {
    throw new Error("BA_PATH_ROOTS must be a JSON object of name-to-directory mappings");
  }
  return { app: storyAppRoot, repo: repoRoot, assetData: assetDataDirectory(), schemaTables: path.dirname(scenarioSchemaPath()),
    ...Object.fromEntries(Object.entries(custom).map(([key, value]) => {
      if (["app", "repo", "assetData", "schemaTables"].includes(key) || typeof value !== "string" || !value) {
        throw new Error(`Invalid BA_PATH_ROOTS entry: ${key}`);
      }
      return [key, configuredPath(value)];
    })) };
}

function relativeInside(root, value) {
  const relative = path.relative(root, value);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    ? relative.split(path.sep).join("/") || "." : null;
}

function pathAliases() {
  const configured = JSON.parse(process.env.BA_PATH_ALIASES || "{}");
  if (!configured || Array.isArray(configured) || typeof configured !== "object") {
    throw new Error("BA_PATH_ALIASES must be a JSON object of old-to-new directory mappings");
  }
  return Object.entries(configured).map(([source, target]) => {
    if (!path.isAbsolute(source) || typeof target !== "string" || !target) throw new Error("Invalid BA_PATH_ALIASES directory");
    return [path.resolve(source), configuredPath(target)];
  }).sort((left, right) => right[0].length - left[0].length);
}

function legacyPath(value, aliases) {
  if (!path.isAbsolute(value) || value.startsWith("//")) return value;
  for (const [source, target] of aliases) {
    const relative = relativeInside(source, value);
    if (relative !== null) return path.resolve(target, relative);
  }
  const appMarker = "/apps/blue-archive-story-viewer/";
  const appIndex = value.indexOf(appMarker);
  if (appIndex >= 0) return path.resolve(storyAppRoot, value.slice(appIndex + appMarker.length));
  const tableMarker = "/extracted/Table/ExcelDB/";
  const tableIndex = value.indexOf(tableMarker);
  if (tableIndex >= 0) return path.join(path.dirname(scenarioSchemaPath()), value.slice(tableIndex + tableMarker.length));
  return value;
}

function mapStrings(value, transform, keys = []) {
  if (typeof value === "string") return transform(value, keys);
  if (Array.isArray(value)) return value.map((item, index) => mapStrings(item, transform, [...keys, index]));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, mapStrings(item, transform, [...keys, key])]));
  }
  return value;
}

// Explicit field metadata distinguishes filesystem paths from existing relative
// story identifiers and URLs. Runtime callers continue to receive absolute paths.
export function serializeLocalJson(value, space = 2) {
  const directories = roots();
  const aliases = pathAliases();
  const fields = [];
  const encoded = mapStrings(value, (original, keys) => {
    const text = legacyPath(original, aliases);
    if (!path.isAbsolute(text) || text.startsWith("//")) return text;
    for (const [root, directory] of Object.entries(directories)) {
      const relative = relativeInside(directory, text);
      if (relative !== null) {
        fields.push({ keys, root });
        return relative;
      }
    }
    const key = String(keys.at(-1));
    if (/(?:path|directory|root|dir)$/iu.test(key) || ["output", "sourceOutput", "destination", "file"].includes(key)) {
      if (!text.startsWith("/api/")) {
        throw new Error(`External file path in ${keys.join(".")} needs a BA_PATH_ROOTS directory mapping`);
      }
    }
    return text;
  });
  if (fields.length) {
    if (!encoded || Array.isArray(encoded) || typeof encoded !== "object" || metadataKey in encoded) {
      throw new Error("Portable local JSON must be an object without __localPaths");
    }
    encoded[metadataKey] = { version: 1, fields };
  }
  return JSON.stringify(encoded, null, space);
}

export function parseLocalJson(text) {
  const parsed = JSON.parse(text);
  const metadata = parsed?.[metadataKey];
  if (metadata) {
    if (metadata.version !== 1 || !Array.isArray(metadata.fields)) throw new Error("Invalid __localPaths metadata");
    const directories = roots();
    for (const { keys, root } of metadata.fields) {
      if (!Array.isArray(keys) || !keys.length || !Object.hasOwn(directories, root)) {
        throw new Error(`Missing or invalid portable path root: ${root}; configure BA_PATH_ROOTS`);
      }
      let parent = parsed;
      for (const key of keys.slice(0, -1)) {
        if (!parent || !Object.hasOwn(parent, key)) throw new Error("Invalid portable path field");
        parent = parent[key];
      }
      const key = keys.at(-1);
      if (!parent || !Object.hasOwn(parent, key) || typeof parent[key] !== "string" ||
          path.isAbsolute(parent[key]) || relativeInside(directories[root], path.resolve(directories[root], parent[key])) === null) {
        throw new Error("Invalid relative portable path");
      }
      parent[key] = path.resolve(directories[root], parent[key]);
    }
    delete parsed[metadataKey];
  }
  const aliases = pathAliases();
  return mapStrings(parsed, value => legacyPath(value, aliases));
}
