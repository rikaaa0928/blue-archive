import fs from "node:fs";
import path from "node:path";

function rowsFrom(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.content)) return payload.content;
  if (Array.isArray(payload?.DataList)) return payload.DataList;
  throw new Error("ScenarioMode source must contain an array of rows");
}

function positiveIds(values) {
  return (Array.isArray(values) ? values : [])
    .map(Number)
    .filter(value => Number.isSafeInteger(value) && value > 0);
}

function unique(values) {
  return [...new Set(values)];
}

function episodeCandidateFromRow(rawRow) {
  const row = rawRow?.Bytes ?? rawRow;
  if (!row || !new Set(["Main", "Prologue", "SpecialOperation"]).has(row.ModeType)) return null;
  if (row.Open === false) return null;
  const frontGroupIds = positiveIds(row.FrontScenarioGroupId);
  const backGroupIds = positiveIds(row.BackScenarioGroupId);
  if (!frontGroupIds.length) return null;
  const storyId = frontGroupIds[0];
  const subType = String(row.SubType || "Series1");
  const displayVolumeId = String(row.DisplayVolumeId ?? "").trim();
  return {
    storyId: String(storyId),
    hidden: row.Hide === true,
    modeId: Number(row.ModeId) || storyId,
    modeType: row.ModeType,
    subType,
    displayVolumeId,
    volumeId: Number(row.VolumeId) || 0,
    chapterId: Number(row.ChapterId) || 0,
    episodeId: Number(row.EpisodeId) || 0,
    frontGroupIds: unique(frontGroupIds).map(String),
    backGroupIds: unique(backGroupIds).map(String),
    groupIds: unique([...frontGroupIds, ...backGroupIds]).map(String),
  };
}

function seriesRank(subType) {
  if (subType === "Series2") return 2;
  return 1;
}

function modeTypeRank(modeType) {
  if (modeType === "Prologue") return 0;
  if (modeType === "Main") return 1;
  if (modeType === "SpecialOperation") return 2;
  return 3;
}

function compareEpisodes(left, right) {
  return seriesRank(left.subType) - seriesRank(right.subType) ||
    modeTypeRank(left.modeType) - modeTypeRank(right.modeType) ||
    left.volumeId - right.volumeId ||
    left.chapterId - right.chapterId ||
    left.episodeId - right.episodeId ||
    left.modeId - right.modeId;
}

export function parseMainStoryEpisodes(payload) {
  const candidates = rowsFrom(payload)
    .map(episodeCandidateFromRow)
    .filter(Boolean);
  const byStoryId = new Map();
  for (const episode of candidates.filter(item => !item.hidden)) {
    const existing = byStoryId.get(episode.storyId);
    if (existing && JSON.stringify(existing.groupIds) !== JSON.stringify(episode.groupIds)) {
      throw new Error(`Conflicting ScenarioMode rows for main story ${episode.storyId}`);
    }
    byStoryId.set(episode.storyId, episode);
  }
  const episodes = [...byStoryId.values()].map(episode => {
    // The prologue has visible rows that flatten the before/after battle
    // groups into FrontScenarioGroupId. Hidden legacy Main rows retain the
    // real battle partition. Reuse only an exact group-set match so unrelated
    // hidden content can never change the assembled episode.
    const structuralMatches = candidates.filter(candidate =>
      candidate.hidden &&
      candidate.storyId === episode.storyId &&
      candidate.backGroupIds.length > 0 &&
      JSON.stringify(candidate.groupIds) === JSON.stringify(episode.groupIds),
    );
    const partitions = new Set(structuralMatches.map(candidate =>
      JSON.stringify([candidate.frontGroupIds, candidate.backGroupIds]),
    ));
    if (partitions.size > 1) {
      throw new Error(`Conflicting hidden battle partitions for main story ${episode.storyId}`);
    }
    const structural = structuralMatches[0];
    const { hidden: _hidden, ...result } = episode;
    return structural
      ? {
        ...result,
        frontGroupIds: structural.frontGroupIds,
        backGroupIds: structural.backGroupIds,
      }
      : result;
  });
  return episodes.sort(compareEpisodes);
}

export function findMainStoryEpisode(episodes, storyId) {
  const normalized = String(storyId);
  const canonical = episodes.find(episode => episode.storyId === normalized);
  if (canonical) return canonical;
  const owner = episodes.find(episode => episode.groupIds.includes(normalized));
  if (owner) {
    throw new Error(
      `Scenario GroupId ${normalized} belongs to main story ${owner.storyId}; ` +
      `import ${owner.storyId} instead`,
    );
  }
  return null;
}

export function scenarioModeSchemaPath(scenarioScriptSchemaPath, explicitPath = "") {
  return explicitPath
    ? path.resolve(explicitPath)
    : path.join(path.dirname(path.resolve(scenarioScriptSchemaPath)), "ScenarioModeDBSchema.json");
}

export function loadMainStoryEpisodes(scenarioScriptSchemaPath, explicitPath = "") {
  const modePath = scenarioModeSchemaPath(scenarioScriptSchemaPath, explicitPath);
  if (!fs.existsSync(modePath)) return { path: modePath, episodes: [] };
  const payload = JSON.parse(fs.readFileSync(modePath, "utf8"));
  return { path: modePath, episodes: parseMainStoryEpisodes(payload) };
}

export function mainStorySeriesKey(episode) {
  const isSeries2 = episode.subType === "Series2";
  if (episode.modeType === "Prologue") {
    return isSeries2 ? "200:0" : "prologue";
  }
  if (episode.modeType === "SpecialOperation") {
    return `${isSeries2 ? 901 : 900}:${episode.chapterId}`;
  }
  if (isSeries2) {
    return `${200 + episode.volumeId}:${episode.chapterId}`;
  }
  return `${episode.volumeId}:${episode.chapterId}`;
}
