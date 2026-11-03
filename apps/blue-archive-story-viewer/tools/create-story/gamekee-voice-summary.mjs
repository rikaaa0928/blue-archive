import { extractVoiceLines } from "./download-ba-character.mjs";

const validCount = value => Number.isInteger(value) && value >= 0;

// Both catalog scanning and production use this persisted cache.
export function normalizeVoiceCatalogSummary(summary) {
  if (!summary) return null;
  const count = validCount(summary.japaneseAudioCount)
    ? summary.japaneseAudioCount : summary.voiceLinesCount;
  if (!validCount(count)) return null;
  return {
    ...summary,
    voiceLineCount: validCount(summary.voiceLineCount) ? summary.voiceLineCount : count,
    japaneseAudioCount: count,
    voiceLinesCount: count,
  };
}

export function summarizeVoiceCatalog(content, metadata = {}) {
  const lines = extractVoiceLines(content);
  return normalizeVoiceCatalogSummary({
    ...metadata,
    voiceLineCount: lines.length,
    japaneseAudioCount: lines.filter(line =>
      String(line.audioJp ?? "").trim() && String(line.textJp ?? "").trim()).length,
  });
}
