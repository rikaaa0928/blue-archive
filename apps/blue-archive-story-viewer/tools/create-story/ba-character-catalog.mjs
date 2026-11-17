import { presidentVoiceProfile } from './president-voice.mjs';
import { searchCharacter } from "./download-ba-character.mjs";
import { configuredPath, globalTableDirectory, scenarioSchemaPath } from "./local-paths.mjs";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import url from "url";

import yaml from "js-yaml";
import xxhash from "xxhashjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, "..", "..");
const repoRoot = path.resolve(appRoot, "..", "..");

loadEnvFile(path.join(appRoot, ".env"));
loadEnvFile(path.join(repoRoot, ".env"));

const defaultScenarioSchemaPath =
  scenarioSchemaPath();
const defaultCharacterTablePath =
  configuredPath(process.env.BA_CHARACTER_NAME_SCHEMA_PATH,
  path.join(
    path.dirname(defaultScenarioSchemaPath),
    "ScenarioCharacterNameDBSchema.json",
  ));
const playerDataBaseUrl =
  process.env.BA_PLAYER_DATA_URL ||
  "https://yuuka.cdn.diyigemt.com/image/ba-all-data";
const playerCharacterTableUrl =
  process.env.BA_PLAYER_CHARACTER_NAME_TABLE_URL ||
  `${playerDataBaseUrl.replace(/\/+$/u, "")}` +
    "/data/ScenarioCharacterNameExcelTable.json";
const playerCharacterTableOverridePath =
  process.env.BA_PLAYER_CHARACTER_NAME_TABLE_PATH ? configuredPath(process.env.BA_PLAYER_CHARACTER_NAME_TABLE_PATH) : "";
const playerCharacterTableCachePath = path.join(
  appRoot,
  ".local-files",
  "player-data",
  "ScenarioCharacterNameExcelTable.json",
);
const playerCharacterTableCacheTtlMs = 60 * 60 * 1000;
const playerStudentsYamlPath = path.join(
  appRoot,
  "public",
  "config",
  "yaml",
  "students.yaml",
);
const properNounsPath = path.join(__dirname, "zh-cn-proper-nouns.json");
const aggregatedLexiconCachePath = path.join(
  appRoot,
  ".local-files",
  "player-data",
  "aggregated-lexicon-cache.json",
);

let playerCharacterTablePromise;
let traditionalToSimplifiedCharacterNameMapPromise;
let japaneseToSimplifiedCharacterNameMapPromise;

const supplementalJpCharacterNameMap = new Map([
  ["リン", "凛"],
  ["エリ", "绘里"],
  ["カノエ", "鹿江"],
  ["レナ", "蕾娜"],
  ["ミヨ", "美代"],
  ["ツムギ", "䌷"],
  ["ミリア", "米莉娅"],
  ["フユ", "冬"],
  ["リツ", "律"],
  ["ヒロミ", "广美"],
  ["エリナ", "艾莉娜"],
  ["アンナ", "安娜"],
  ["ラナ", "拉娜"],
  ["スミカ", "澄香"],
  ["ミナト", "凑"],
  ["アミ", "爱海"],
  ["サナエ", "早苗"],
  ["ミツキ", "美月"],
  ["マキナ", "玛琪娜"],
  ["サユリ", "小百合"],
  ["ナナミ", "七海"],
  ["コトネ", "琴音"],
  ["ココロ", "心"],
  ["ショウコ", "憧子"],
  ["カレン", "可怜"],
  ["マユミ", "真由美"],
  ["ミスズ", "美铃"],
  ["ツバサ", "翼"],
  ["カナエ", "叶"],
  ["ヨウコ", "耀子"],
  ["ナゴミ", "和"],
  ["スイコ", "水子"],
  ["ミライ", "未来"],
  ["シノン", "诗音"],
  ["マイ", "舞"],
  ["オーウェル", "奥威尔"],
  ["ナツキ", "夏树"],
  ["リガトーニ", "里加托尼"],
  ["連邦生徒会長", "联邦学生会长"],
  ["アロナ＆プラナ", "阿罗娜&普拉娜"],
  ["オトギ＆クルミ", "音葵&胡桃"],
  ["アンナ&エリナ", "安娜&艾莉娜"],
  ["？？？", "？？？"],
]);

const supplementalJpNicknameMap = new Map([
  ["オカルト研究会", "神秘学研究会"],
  ["寮監隊", "舍监队"],
  ["183号特別クラス", "183号特别班"],
  ["トライデント", "三叉戟"],
  ["クルーズ運営部", "游轮运营部"],
  ["アイランド", "岛屿部"],
  ["ダイビング部", "潜水部"],
  ["ゲヘナ再興委員会", "格黑娜复兴委员会"],
  ["パンデモニウム・ソサエティー", "万魔殿"],
  ["風紀委員会", "风纪委员会"],
  ["玄龍門", "玄龙门"],
  ["玄武商会", "玄武商会"],
  ["矯正局", "矫正局"],
  ["疑似科学部", "伪科学部"],
  ["百鬼夜行", "百鬼夜行"],
]);

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) {
    return;
  }

  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u.exec(trimmed);
    if (!match) {
      continue;
    }
    let value = match[2].trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(match[1] in process.env)) {
      process.env[match[1]] = value;
    }
  }
}

export function getPlayerCharacterId(koreanName) {
  return xxhash.h32(String(koreanName), 0).toNumber();
}

function mergeRegionalCharacterRows(primaryRows, globalRows = []) {
  if (!globalRows.length) return primaryRows;
  const byId = new Map();
  for (const row of globalRows) {
    byId.set(Number(row.CharacterName), { ...row });
  }
  for (const row of primaryRows) {
    const id = Number(row.CharacterName);
    const gl = byId.get(id);
    if (!gl) {
      byId.set(id, { ...row });
      continue;
    }
    const merged = { ...gl, ...row };
    for (const field of ["NameTW", "NicknameTW", "NameEN", "NicknameEN", "NameTH", "NicknameTH"]) {
      if (!merged[field] && gl[field]) merged[field] = gl[field];
    }
    byId.set(id, merged);
  }
  return [...byId.values()];
}

function readLocalCharacterTable() {
  if (!fs.existsSync(defaultCharacterTablePath)) {
    throw new Error(
      "Local character name table does not exist: " +
      `${defaultCharacterTablePath}. Run pnpm sync-ba-story-data or set ` +
      "BA_CHARACTER_NAME_SCHEMA_PATH.",
    );
  }
  const primaryRows = readCharacterTableFile(defaultCharacterTablePath);
  if (process.env.BA_CHARACTER_NAME_SCHEMA_PATH) {
    return primaryRows;
  }
  const globalCharPath = path.join(globalTableDirectory(), "ScenarioCharacterNameDBSchema.json");
  const globalRows = fs.existsSync(globalCharPath) ? readCharacterTableFile(globalCharPath) : [];
  return mergeRegionalCharacterRows(primaryRows, globalRows);
}

function readCharacterTableFile(tablePath) {
  const payload = JSON.parse(
    fs.readFileSync(tablePath, "utf8"),
  );
  const records = Array.isArray(payload)
    ? payload
    : payload.content ?? payload.DataList;
  if (!Array.isArray(records)) {
    throw new Error(
      `${tablePath} must be an array or ` +
      "contain content[]/DataList[]",
    );
  }
  return records.map(record => record?.Bytes ?? record);
}

async function refreshPlayerCharacterTableCache() {
  const cacheKey = Math.floor(Date.now() / playerCharacterTableCacheTtlMs);
  const sourceUrl = new URL(playerCharacterTableUrl);
  sourceUrl.searchParams.set("t", String(cacheKey));
  const response = await fetch(sourceUrl, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(
      `GET ${sourceUrl} failed: ${response.status} ${response.statusText}`,
    );
  }
  const payload = await response.json();
  fs.mkdirSync(path.dirname(playerCharacterTableCachePath), {
    recursive: true,
  });
  const temporaryPath = `${playerCharacterTableCachePath}.tmp`;
  try {
    fs.writeFileSync(
      temporaryPath,
      `${JSON.stringify(payload, null, 2)}\n`,
    );
    fs.renameSync(temporaryPath, playerCharacterTableCachePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

export function buildTraditionalToSimplifiedCharacterNameMap(
  traditionalRows,
  playerRows,
) {
  const candidates = new Map();
  const playerById = new Map(
    (playerRows ?? []).map(row => [Number(row.CharacterName), row]),
  );
  const addCandidate = (traditional, simplified) => {
    const source = String(traditional ?? "").trim();
    const target = String(simplified ?? "").trim();
    // A single Han character can be both a valid character name and an
    // ordinary word fragment. Exact replacement has no way to disambiguate
    // those cases (for example, a name mapped from "步" inside "脚步").
    // Leave them to the contextual LLM review instead of corrupting prose.
    if ([...source].length < 2 || !target) return;
    const targets = candidates.get(source) ?? new Set();
    targets.add(target);
    candidates.set(source, targets);
  };

  for (const row of traditionalRows ?? []) {
    if (
      !row.SpinePrefabName &&
      (!row.SmallPortrait || /NPC_Portrait_Null$/u.test(row.SmallPortrait))
    ) {
      continue;
    }
    const playerRow = playerById.get(Number(row.CharacterName));
    if (!playerRow) {
      continue;
    }
    addCandidate(row.NameTW, playerRow.NameCN);
    addCandidate(row.NicknameTW, playerRow.NicknameCN);
  }

  for (const row of playerRows ?? []) {
    if (
      !row.SpinePrefabName &&
      (!row.SmallPortrait || /NPC_Portrait_Null$/u.test(row.SmallPortrait))
    ) {
      continue;
    }
    addCandidate(row.NameTW, row.NameCN);
    addCandidate(row.NicknameTW, row.NicknameCN);
  }

  return new Map(
    [...candidates]
      .filter(([, targets]) => targets.size === 1)
      .map(([traditional, targets]) => [traditional, [...targets][0]]),
  );
}

export function buildPlayerFamilyNameMap(studentRows) {
  const candidates = new Map();
  const addCandidate = (sourceValue, targetValue) => {
    const source = String(sourceValue ?? "").trim();
    const target = String(targetValue ?? "").trim();
    if ([...source].length < 2 || !target) return;
    const targets = candidates.get(source) ?? new Set();
    targets.add(target);
    candidates.set(source, targets);
  };
  for (const student of studentRows ?? []) {
    const familyName = student?.familyName;
    if (!familyName?.cn) continue;
    addCandidate(familyName.tw, familyName.cn);
    addCandidate(familyName.jp, familyName.cn);
  }
  return new Map(
    [...candidates]
      .filter(([, targets]) => targets.size === 1)
      .map(([source, targets]) => [source, [...targets][0]]),
  );
}

export function buildTraditionalToSimplifiedProperNounMap(payload) {
  if (!payload || !Array.isArray(payload.entries)) {
    throw new Error(`${properNounsPath} must contain entries[]`);
  }
  const mappings = new Map();
  for (const entry of payload.entries) {
    const target = String(entry?.simplified ?? "").trim();
    if (!target || !Array.isArray(entry?.traditional)) {
      throw new Error(
        `${properNounsPath} entries require traditional[] and simplified`,
      );
    }
    for (const sourceValue of entry.traditional) {
      const source = String(sourceValue ?? "").trim();
      if (!source) continue;
      const existing = mappings.get(source);
      if (existing && existing !== target) {
        throw new Error(
          `Conflicting proper-noun mapping for ${source}: ` +
            `${existing}, ${target}`,
        );
      }
      mappings.set(source, target);
    }
  }
  return mappings;
}

function readTraditionalToSimplifiedProperNounMap() {
  return buildTraditionalToSimplifiedProperNounMap(
    JSON.parse(fs.readFileSync(properNounsPath, "utf8")),
  );
}

export function buildJapaneseToSimplifiedProperNounMap(payload) {
  if (!payload || !Array.isArray(payload.entries)) {
    throw new Error(`${properNounsPath} must contain entries[]`);
  }
  const mappings = new Map();
  for (const entry of payload.entries) {
    const target = String(entry?.simplified ?? "").trim();
    if (!target) continue;
    const jpList = Array.isArray(entry?.japanese) ? entry.japanese : [];
    for (const sourceValue of jpList) {
      const source = String(sourceValue ?? "").trim();
      if (!source) continue;
      mappings.set(source, target);
    }
  }
  return mappings;
}

function readJapaneseToSimplifiedProperNounMap() {
  return buildJapaneseToSimplifiedProperNounMap(
    JSON.parse(fs.readFileSync(properNounsPath, "utf8")),
  );
}

function readAggregatedLexiconCache() {
  if (!fs.existsSync(aggregatedLexiconCachePath)) {
    return { characterJpToCn: {}, nicknameJpToCn: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(aggregatedLexiconCachePath, "utf8"));
  } catch {
    return { characterJpToCn: {}, nicknameJpToCn: {} };
  }
}

function cachedGameKeeCharacters() {
  const aggregated = readAggregatedLexiconCache();
  if (Array.isArray(aggregated.gamekeeCharacters)) return aggregated.gamekeeCharacters;
  const cachePath = path.join(appRoot, ".local-files/create-story/_shared/gamekee-voice-catalog-cache.json");
  if (!fs.existsSync(cachePath)) return [];
  try { return JSON.parse(fs.readFileSync(cachePath, "utf8")).characters?.items ?? []; }
  catch { return []; }
}

// Identity comes from the game table; preferred Chinese names come from
// students.yaml first, then exact GameKee matches (canonical names, not aliases).
export function buildPreferredCharacterNameMap(students, characters, rows = []) {
  const mappings = new Map();
  const japaneseNames = new Set([
    ...rows.map(row => String(row.NameJP ?? "").trim()),
    ...supplementalJpCharacterNameMap.keys(),
    ...characters.flatMap(character => String(character.name_alias ?? "").split(",")
      .map(alias => alias.trim()).filter(alias => /^[\u30A0-\u30FFー・]{2,}$/u.test(alias))),
  ]);
  for (const jp of japaneseNames) {
    if (!jp || jp === "？？？") continue;
    try {
      const fallback = supplementalJpCharacterNameMap.get(jp);
      const character = searchCharacter(characters, jp) ||
        (fallback ? searchCharacter(characters, fallback) : null);
      if (character?.name) mappings.set(jp, String(character.name).trim());
      else if (fallback) mappings.set(jp, fallback);
    } catch {
      // Ambiguous GameKee identities cannot choose a canonical name safely.
    }
  }
  for (const student of students ?? []) {
    const jp = String(student?.name?.jp ?? "").trim();
    const cn = String(student?.name?.cn ?? "").trim();
    if (jp && cn) mappings.set(jp, cn);
  }
  return mappings;
}

export function enrichAndMergeCharacterRows(localRows, playerRows, students, characters = cachedGameKeeCharacters()) {
  const nameJpToCn = new Map(supplementalJpCharacterNameMap);
  const nickJpToCn = new Map(supplementalJpNicknameMap);
  const aggCache = readAggregatedLexiconCache();
  for (const [jp, cn] of Object.entries(aggCache.characterJpToCn ?? {})) {
    if (jp && cn && !nameJpToCn.has(jp)) nameJpToCn.set(jp, cn);
  }
  for (const [jp, cn] of Object.entries(aggCache.nicknameJpToCn ?? {})) {
    if (jp && cn && !nickJpToCn.has(jp)) nickJpToCn.set(jp, cn);
  }

  for (const student of students ?? []) {
    if (student?.name?.jp && student?.name?.cn) {
      nameJpToCn.set(String(student.name.jp).trim(), String(student.name.cn).trim());
    }
  }
  for (const [jp, cn] of readJapaneseToSimplifiedProperNounMap()) {
    if (!nickJpToCn.has(jp)) nickJpToCn.set(jp, cn);
  }
  for (const row of playerRows ?? []) {
    const nameJp = String(row?.NameJP ?? "").trim();
    const nameCn = String(row?.NameCN ?? "").trim();
    if (nameJp && nameCn && nameJp !== "？？？" && !nameJpToCn.has(nameJp)) {
      nameJpToCn.set(nameJp, nameCn);
    }
    const nickJp = String(row?.NicknameJP ?? "").trim();
    const nickCn = String(row?.NicknameCN ?? "").trim();
    if (nickJp && nickCn && !nickJpToCn.has(nickJp)) {
      nickJpToCn.set(nickJp, nickCn);
    }
  }

  const preferredNames = buildPreferredCharacterNameMap(students, characters, [...(playerRows ?? []), ...(localRows ?? [])]);
  const byId = new Map();
  for (const row of playerRows ?? []) {
    byId.set(Number(row.CharacterName), { ...row });
  }
  for (const rawRow of localRows ?? []) {
    const id = Number(rawRow.CharacterName);
    const existing = byId.get(id);
    const merged = existing ? { ...rawRow, ...existing } : { ...rawRow };
    // Always keep latest SpinePrefabName / SmallPortrait / NameJP / NicknameJP from unpacked DB
    if (rawRow.SpinePrefabName) merged.SpinePrefabName = rawRow.SpinePrefabName;
    if (rawRow.SmallPortrait) merged.SmallPortrait = rawRow.SmallPortrait;
    if (rawRow.NameJP) merged.NameJP = rawRow.NameJP;
    if (rawRow.NicknameJP) merged.NicknameJP = rawRow.NicknameJP;
    for (const field of ["NameTW", "NicknameTW", "NameEN", "NicknameEN", "NameTH", "NicknameTH"]) {
      if (rawRow[field]) merged[field] = rawRow[field];
    }
    if (!String(merged.NameCN ?? "").trim() && merged.NameJP) {
      const mappedCn = nameJpToCn.get(String(merged.NameJP).trim());
      if (mappedCn) merged.NameCN = mappedCn;
    }
    if (!String(merged.NicknameCN ?? "").trim() && merged.NicknameJP) {
      const mappedNick = nickJpToCn.get(String(merged.NicknameJP).trim());
      if (mappedNick) merged.NicknameCN = mappedNick;
    }
    byId.set(id, merged);
  }
  for (const row of byId.values()) {
    const preferred = preferredNames.get(String(row.NameJP ?? "").trim());
    if (preferred) row.NameCN = preferred;
  }
  return [...byId.values()];
}

export function syncPlayerExcelTablesFromUnpacked() {
  const schemaDir = path.dirname(defaultScenarioSchemaPath);
  const playerDataDir = path.join(appRoot, ".local-files", "player-data");
  fs.mkdirSync(playerDataDir, { recursive: true });

  const tableSpecs = [
    {
      schemaFile: "ScenarioCharacterNameDBSchema.json",
      excelFile: "ScenarioCharacterNameExcelTable.json",
      keyField: "CharacterName",
      isCharacterTable: true,
    },
    {
      schemaFile: "ScenarioBGNameDBSchema.json",
      excelFile: "ScenarioBGNameExcelTable.json",
      keyField: "Name",
    },
    {
      schemaFile: "BGMDBSchema.json",
      excelFile: "BGMExcelTable.json",
      keyField: "Id",
    },
    {
      schemaFile: "ScenarioTransitionDBSchema.json",
      excelFile: "ScenarioTransitionExcelTable.json",
      keyField: "Name",
    },
    {
      schemaFile: "ScenarioBGEffectDBSchema.json",
      excelFile: "ScenarioBGEffectExcelTable.json",
      keyField: "Name",
    },
    {
      schemaFile: "ScenarioCharacterEmotionDBSchema.json",
      excelFile: "ScenarioCharacterEmotionExcelTable.json",
      keyField: "Name",
    },
  ];

  const students = fs.existsSync(playerStudentsYamlPath) ? readPlayerStudents() : [];
  const offlineAssetCacheDir = path.join(appRoot, ".local-files", "offline-render", "asset-cache");
  const synced = [];
  const globalSchemaDir = globalTableDirectory();
  for (const spec of tableSpecs) {
    const schemaPath = path.join(schemaDir, spec.schemaFile);
    const globalSchemaPath = path.join(globalSchemaDir, spec.schemaFile);
    const excelPath = path.join(playerDataDir, spec.excelFile);
    if (!fs.existsSync(schemaPath) && !fs.existsSync(globalSchemaPath) && (!spec.isCharacterTable || !fs.existsSync(excelPath))) continue;
    const jpRows = fs.existsSync(schemaPath) ? readCharacterTableFile(schemaPath) : [];
    const glRows = fs.existsSync(globalSchemaPath) ? readCharacterTableFile(globalSchemaPath) : [];
    const localRows = spec.isCharacterTable
      ? mergeRegionalCharacterRows(jpRows, glRows)
      : [...glRows, ...jpRows];
    const existingRows = fs.existsSync(excelPath)
      ? readCharacterTableFile(excelPath)
      : [];
    let mergedRows;
    if (spec.isCharacterTable) {
      mergedRows = enrichAndMergeCharacterRows(localRows, existingRows, students);
    } else {
      const byKey = new Map(existingRows.map(row => [row[spec.keyField], row]));
      for (const row of localRows) {
        byKey.set(row[spec.keyField], { ...(byKey.get(row[spec.keyField]) || {}), ...row });
      }
      mergedRows = [...byKey.values()];
    }
    const serialized = `${JSON.stringify({ DataList: mergedRows }, null, 2)}\n`;
    const temporaryPath = `${excelPath}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(temporaryPath, serialized);
      fs.renameSync(temporaryPath, excelPath);
    } finally {
      fs.rmSync(temporaryPath, { force: true });
    }
    if (fs.existsSync(offlineAssetCacheDir)) {
      for (const baseUrl of [
        "https://yuuka.cdn.diyigemt.com/image/ba-all-data/data",
        "https://r2.rikaaa0928.moe/ba-story-viewer/assets/data",
      ]) {
        const cacheKey = crypto
          .createHash("sha256")
          .update(`${baseUrl}/${spec.excelFile}`)
          .digest("hex") + ".json";
        const cachePath = path.join(offlineAssetCacheDir, cacheKey);
        fs.writeFileSync(cachePath, serialized);
      }
    }
    synced.push({ file: spec.excelFile, rows: mergedRows.length, path: excelPath });
  }
  return synced;
}

export function readPlayerStudents() {
  const students = yaml.load(fs.readFileSync(playerStudentsYamlPath, "utf8"));
  if (!Array.isArray(students)) {
    throw new Error(`${playerStudentsYamlPath} must contain an array`);
  }
  return students;
}

export async function loadTraditionalToSimplifiedCharacterNameMap() {
  if (!traditionalToSimplifiedCharacterNameMapPromise) {
    traditionalToSimplifiedCharacterNameMapPromise = Promise.all([
      Promise.resolve(readLocalCharacterTable()),
      loadPlayerCharacterNameTable(),
      Promise.resolve(readPlayerStudents()),
    ]).then(([traditionalRows, playerRows, students]) => {
      const mappings = buildTraditionalToSimplifiedCharacterNameMap(
        traditionalRows,
        playerRows,
      );
      for (const [source, target] of buildPlayerFamilyNameMap(students)) {
        if (!mappings.has(source)) mappings.set(source, target);
      }
      for (const [source, target] of readTraditionalToSimplifiedProperNounMap()) {
        mappings.set(source, target);
      }
      for (const student of students) {
        for (const [source, target] of [
          [student?.name?.tw, student?.name?.cn],
          [student?.familyName?.tw, student?.familyName?.cn],
          [`${student?.familyName?.tw ?? ""}${student?.name?.tw ?? ""}`, `${student?.familyName?.cn ?? ""}${student?.name?.cn ?? ""}`],
        ]) {
          if ([...String(source ?? "")].length >= 2 && target) mappings.set(source, target);
        }
      }
      return mappings;
    });
  }
  return traditionalToSimplifiedCharacterNameMapPromise;
}

export async function loadPlayerCharacterNameTable() {
  if (!playerCharacterTablePromise) {
    playerCharacterTablePromise = (async () => {
      if (playerCharacterTableOverridePath) {
        if (!fs.existsSync(playerCharacterTableOverridePath)) {
          throw new Error(
            "Player character name table does not exist: " +
              playerCharacterTableOverridePath,
          );
        }
        return enrichAndMergeCharacterRows([], readCharacterTableFile(playerCharacterTableOverridePath), readPlayerStudents());
      }

      const cacheIsFresh = fs.existsSync(playerCharacterTableCachePath) &&
        Date.now() - fs.statSync(playerCharacterTableCachePath).mtimeMs <
          playerCharacterTableCacheTtlMs;
      if (!cacheIsFresh) {
        try {
          await refreshPlayerCharacterTableCache();
        } catch (error) {
          if (!fs.existsSync(playerCharacterTableCachePath)) throw error;
        }
      }
      syncPlayerExcelTablesFromUnpacked();
      return enrichAndMergeCharacterRows([], readCharacterTableFile(playerCharacterTableCachePath), readPlayerStudents());
    })();
  }
  return playerCharacterTablePromise;
}

export async function loadJapaneseToSimplifiedCharacterNameMap() {
  if (!japaneseToSimplifiedCharacterNameMapPromise) {
    japaneseToSimplifiedCharacterNameMapPromise = Promise.all([
      loadPlayerCharacterNameTable(),
      Promise.resolve(readPlayerStudents()),
    ]).then(([playerRows, students]) => {
      const mappings = new Map();
      for (const [jp, cn] of supplementalJpCharacterNameMap) {
        if ([...jp].length >= 2 && cn && jp !== "？？？") mappings.set(jp, cn);
      }
      for (const [jp, cn] of supplementalJpNicknameMap) {
        if ([...jp].length >= 2 && cn) mappings.set(jp, cn);
      }
      for (const row of playerRows ?? []) {
        const nameJp = String(row?.NameJP ?? "").trim();
        const nameCn = String(row?.NameCN ?? "").trim();
        if ([...nameJp].length >= 2 && nameCn && nameJp !== "？？？" && !mappings.has(nameJp)) {
          mappings.set(nameJp, nameCn);
        }
        const nickJp = String(row?.NicknameJP ?? "").trim();
        const nickCn = String(row?.NicknameCN ?? "").trim();
        if ([...nickJp].length >= 2 && nickCn && !mappings.has(nickJp)) {
          mappings.set(nickJp, nickCn);
        }
      }
      for (const [source, target] of buildPlayerFamilyNameMap(students)) {
        if (!mappings.has(source)) mappings.set(source, target);
      }
      for (const student of students ?? []) {
        const jpName = String(student?.name?.jp ?? "").trim();
        const cnName = String(student?.name?.cn ?? "").trim();
        if ([...jpName].length >= 2 && cnName) mappings.set(jpName, cnName);
        const jpFull = `${student?.familyName?.jp ?? ""}${student?.name?.jp ?? ""}`.trim();
        const cnFull = `${student?.familyName?.cn ?? ""}${student?.name?.cn ?? ""}`.trim();
        if ([...jpFull].length >= 2 && cnFull) mappings.set(jpFull, cnFull);
      }
      for (const [source, target] of readJapaneseToSimplifiedProperNounMap()) {
        mappings.set(source, target);
      }
      const aggCache = readAggregatedLexiconCache();
      for (const [jp, cn] of Object.entries(aggCache.characterJpToCn ?? {})) {
        if ([...jp].length >= 2 && cn && !mappings.has(jp)) mappings.set(jp, cn);
      }
      for (const [jp, cn] of Object.entries(aggCache.nicknameJpToCn ?? {})) {
        if ([...jp].length >= 2 && cn && !mappings.has(jp)) mappings.set(jp, cn);
      }
      for (const [jp, cn] of buildPreferredCharacterNameMap(students, cachedGameKeeCharacters(), playerRows)) {
        if ([...jp].length >= 2) mappings.set(jp, cn);
      }
      // Keep full names consistent with the manually maintained student entry.
      for (const student of students) {
        const jp = `${student?.familyName?.jp ?? ""}${student?.name?.jp ?? ""}`.trim();
        const cn = `${student?.familyName?.cn ?? ""}${student?.name?.cn ?? ""}`.trim();
        if ([...jp].length >= 2 && cn) mappings.set(jp, cn);
      }
      return mappings;
    });
  }
  return japaneseToSimplifiedCharacterNameMapPromise;
}

export async function aggregateCharacterAndProperNounLexicon({
  logger = console,
} = {}) {
  const { fetchCharacterList } = await import("./download-ba-character.mjs");
  const existingCache = readAggregatedLexiconCache();
  const characterJpToCn = { ...(existingCache.characterJpToCn ?? {}) };
  const nicknameJpToCn = { ...(existingCache.nicknameJpToCn ?? {}) };

  let gamekeeCharacters = existingCache.gamekeeCharacters ?? cachedGameKeeCharacters();
  let gamekeeCharacterCount = 0;
  let gamekeeExtractedCount = 0;
  try {
    const characters = await fetchCharacterList();
    gamekeeCharacters = characters;
    gamekeeCharacterCount = characters.length;
    for (const item of characters) {
      const rawName = String(item?.name ?? "").trim();
      if (!rawName || /\(.*\)|（.*）/u.test(rawName)) continue;
      const aliases = String(item?.name_alias ?? "")
        .split(",")
        .map(a => a.trim())
        .filter(Boolean);
      for (const alias of aliases) {
        if (/^[\u30A0-\u30FFー・]{2,}$/u.test(alias)) {
          characterJpToCn[alias] = rawName;
          gamekeeExtractedCount += 1;
        }
      }
    }
    logger.log(
      `[lexicon-aggregate] GameKee characters=${gamekeeCharacterCount}, extracted JP->CN aliases=${ Object.keys(characterJpToCn).length}`,
    );
  } catch (error) {
    logger.warn(`[lexicon-aggregate] GameKee fetch warning: ${error.message}`);
  }

  let cheatSheetCount = 0;
  try {
    const dictUrl =
      "https://raw.githubusercontent.com/ba-archive/translator-cheatsheet/master/public/dictionary.json";
    const res = await fetch(dictUrl, { signal: AbortSignal.timeout(15_000) });
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list)) {
        cheatSheetCount = list.length;
        for (const entry of list) {
          const jp = String(entry?.TextJp ?? "").trim();
          const cn = String(entry?.TextCn ?? "").trim();
          if (jp && cn && !nicknameJpToCn[jp]) {
            nicknameJpToCn[jp] = cn;
          }
        }
      }
    }
  } catch (error) {
    logger.warn(`[lexicon-aggregate] translator-cheatsheet fetch warning: ${error.message}`);
  }

  fs.mkdirSync(path.dirname(aggregatedLexiconCachePath), { recursive: true });
  fs.writeFileSync(
    aggregatedLexiconCachePath,
    `${JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        gamekeeCharacterCount,
        gamekeeCharacters,
        cheatSheetCount,
        characterJpToCn,
        nicknameJpToCn,
      },
      null,
      2,
    )}\n`,
  );

  try {
    await refreshPlayerCharacterTableCache();
  } catch (error) {
    logger.warn(`[lexicon-aggregate] Remote Excel table refresh warning: ${error.message}`);
  }

  const syncedTables = syncPlayerExcelTablesFromUnpacked();
  playerCharacterTablePromise = undefined;
  traditionalToSimplifiedCharacterNameMapPromise = undefined;
  japaneseToSimplifiedCharacterNameMapPromise = undefined;

  const [playerRows, twMap, jpMap] = await Promise.all([
    loadPlayerCharacterNameTable(),
    loadTraditionalToSimplifiedCharacterNameMap(),
    loadJapaneseToSimplifiedCharacterNameMap(),
  ]);

  const visualRows = playerRows.filter(
    row =>
      row.SpinePrefabName ||
      (row.SmallPortrait && !/NPC_Portrait_Null$/u.test(String(row.SmallPortrait))),
  );
  const resolvedVisualRows = visualRows.filter(row => String(row.NameCN || "").trim());
  const unresolvedVisualCharacters = visualRows
    .filter(row => !String(row.NameCN || "").trim())
    .map(row => ({
      characterId: Number(row.CharacterName),
      nameKr: row.NameKR || "",
      nameJp: row.NameJP || "",
      nicknameJp: row.NicknameJP || "",
      spinePrefabName: row.SpinePrefabName || "",
    }));

  return {
    aggregatedAt: new Date().toISOString(),
    gamekeeCharacterCount,
    gamekeeJpAliasCount: Object.keys(characterJpToCn).length,
    cheatSheetCount,
    syncedTables,
    totalCharacterRows: playerRows.length,
    visualCharacterRows: visualRows.length,
    resolvedCnVisualRows: resolvedVisualRows.length,
    unresolvedVisualCount: unresolvedVisualCharacters.length,
    unresolvedVisualSample: unresolvedVisualCharacters.slice(0, 15),
    twToCnMapSize: twMap.size,
    jpToCnMapSize: jpMap.size,
  };
}

export async function resolveStoryCharacterRoster(characterRefs) {
  const uniqueRefs = new Map();
  for (const reference of characterRefs) {
    if (!reference?.speaker) continue;
    const speaker = String(reference.speaker).trim();
    const characterId = Number(reference.characterId) || 0;
    const existing = uniqueRefs.get(speaker);
    if (
      existing?.characterId &&
      characterId &&
      existing.characterId !== characterId
    ) {
      throw new Error(
        `Player speaker "${speaker}" has conflicting CharacterIds: ` +
          `${existing.characterId}, ${characterId}`,
      );
    }
    uniqueRefs.set(speaker, {
      speaker,
      characterId: existing?.characterId || characterId,
    });
  }
  if (uniqueRefs.size === 0) {
    return new Map();
  }

  const table = await loadPlayerCharacterNameTable();
  const rowsById = new Map(table.map(row => [Number(row.CharacterName), row]));
  const roster = new Map();
  for (const reference of uniqueRefs.values()) {
    const characterId = getPlayerCharacterId(reference.speaker);
    if (reference.characterId && reference.characterId !== characterId) {
      throw new Error(
        `Speaker mismatch: player hashes "${reference.speaker}" to ` +
          `${characterId}, but story CharacterId is ${reference.characterId}`,
      );
    }
    const row = rowsById.get(characterId);
    if (!row) {
      throw new Error(
        `Player cannot resolve "${reference.speaker}": hash ${characterId} ` +
          `is absent from ${playerCharacterTableUrl}`,
      );
    }
    // CharacterName is the hash of the scenario script identifier, while
    // NameKR is a display name. Alternate outfits, masks, injuries and signal
    // portraits intentionally use identifiers such as "통신카즈사" whose
    // table row still displays the canonical name "카즈사". An exact hash
    // lookup is authoritative; treating the differing display name as a hash
    // collision rejects valid game data.
    roster.set(reference.speaker, {
      speaker: reference.speaker,
      characterId,
      characterIds: [characterId],
      characterName: row.NameCN || row.NameJP,
      translationName: row.NameCN || row.NameJP,
      jaAliases: [row.NameJP].filter(Boolean),
      koAliases: [...new Set(
        [row.NameKR, reference.speaker].filter(Boolean),
      )],
      playerCharacter: row,
      matchedBy:
        row.NameKR === reference.speaker
          ? "player-character-name-table"
          : "player-character-name-table-script-alias",
    });
  }
  return roster;
}

export function attachLocalCharacterResources(
  roster,
  characterRoot,
  overrides = {},
) {
  const result = new Map();
  for (const [speaker, resolved] of roster) {
    const characterName = String(
      overrides[speaker] || presidentVoiceProfile(speaker)?.characterName || resolved.translationName || "",
    ).trim();
    const characterDirectory = path.join(characterRoot, characterName);
    if (!characterName || !fs.existsSync(characterDirectory)) {
      throw new Error(
        `Missing local character resources for player speaker "${speaker}" ` +
          `(${resolved.characterId}) -> ${characterName || "(empty NameCN)"}: ` +
          characterDirectory,
      );
    }
    result.set(speaker, {
      ...resolved,
      characterName,
      characterDirectory,
      resourceMatchedBy: overrides[speaker]
        ? "local-directory-override"
        : "player-name-cn-directory",
    });
  }
  return result;
}
