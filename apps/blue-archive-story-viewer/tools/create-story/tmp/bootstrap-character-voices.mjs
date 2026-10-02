// One-time migration. Only GET /voices; never creates/deletes voices or TTS tasks.
import fs from "node:fs";
import path from "node:path";
import "../voice-zero-tts.mjs"; // Load the same .env files as production.
import { defaultCharacterVoicesPath, saveCharacterVoice } from "../character-voices.mjs";
import { requestZeroTts } from "../zerotts-api-client.mjs";

const localRoot = path.resolve(path.dirname(defaultCharacterVoicesPath), "..");
const args = { ttsBaseUrl: "https://yiling.top/api/tts" };
if (fs.existsSync(defaultCharacterVoicesPath)) throw new Error("Config already exists; refusing to overwrite it");
const candidates = new Map();
function scan(directory) {
  if (!fs.existsSync(directory)) return;
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name);
    if (item.isDirectory()) scan(file);
    else if (item.name === "manifest.json") {
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const reference of Object.values(manifest.references || {})) {
        if (!reference.characterName || !reference.referenceId) continue;
        const entries = candidates.get(reference.characterName) || [];
        entries.push({ ...reference, source: file, mtime: fs.statSync(file).mtimeMs });
        candidates.set(reference.characterName, entries);
      }
    }
  }
}
scan(path.join(localRoot, "create-story"));
scan(path.join(localRoot, "tts"));
const data = await requestZeroTts({
  baseUrl: args.ttsBaseUrl,
  token: process.env.ZERO_TTS_API_KEY || process.env.OZX_TTS_API_KEY || process.env.YILING_TTS_API_TOKEN || "",
  endpoint: "/voices", rateLimitRetries: 0,
});
const voices = Array.isArray(data) ? data : data?.items;
if (!Array.isArray(voices)) throw new Error("Unexpected voice list response");
const migrated = [];
// Check every ambiguity before writing any configuration.
for (const [characterName, entries] of candidates) {
  const preset = entries.some(entry => entry.presetReference);
  const matches = voices.filter(voice => preset
    ? entries.some(entry => entry.referenceId === voice.referenceId)
    : voice.name === `BA ${characterName}`);
  matches.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || Number(b.voiceId || b.id || 0) - Number(a.voiceId || a.id || 0));
  if (matches.length > 1) console.log(`Selecting newest remote voice for ${characterName}: ${matches[0].referenceId} (${matches.length} candidates)`);
  const voice = matches[0];
  const matching = entries.filter(entry => entry.referenceId === voice?.referenceId).sort((a, b) => b.mtime - a.mtime);
  const fingerprint = /audio sha256 ([a-f0-9]{64})/u.exec(voice?.description || "")?.[1] || matching[0]?.uploadedFingerprint;
  migrated.push({
    characterName, referenceId: voice?.referenceId || null,
    voiceId: voice?.voiceId || voice?.id, voiceStatus: voice?.status,
    providerSyncStatus: voice?.providerSyncStatus,
    remoteName: voice?.name || `BA ${characterName}`,
    uploadedFingerprint: fingerprint || null, presetReference: preset,
    migrationSelection: matches.length > 1 ? "newest-remote-createdAt" : "unique-remote-match",
    remoteCreatedAt: voice?.createdAt,
    speakers: [...new Set(entries.map(entry => entry.speaker).filter(Boolean))],
  });
}
for (const entry of migrated) {
  for (const speaker of entry.speakers) saveCharacterVoice(args, { ...entry, speaker });
}
console.log(JSON.stringify({ file: defaultCharacterVoicesPath, characters: migrated.length, missing: migrated.filter(entry => !entry.referenceId).map(entry => entry.characterName) }, null, 2));
