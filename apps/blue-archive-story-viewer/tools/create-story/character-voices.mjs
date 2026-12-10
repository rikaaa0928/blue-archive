import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const defaultCharacterVoicesPath = fileURLToPath(new URL("../../.local-files/tts/character-voices.json", import.meta.url));
export const voiceServiceKey = args => String(args.ttsBaseUrl || "https://yiling.top/api/tts").replace(/\/+$/, "");
export const characterVoicesPath = args => args.characterVoices || defaultCharacterVoicesPath;
export const characterVoiceKey = reference => reference.voiceVariant
  ? JSON.stringify([reference.characterName, reference.voiceVariant])
  : reference.characterName;

export function readCharacterVoices(args = {}) {
  const file = characterVoicesPath(args);
  if (!fs.existsSync(file)) return { schemaVersion: 1, services: {} };
  const registry = JSON.parse(fs.readFileSync(file, "utf8"));
  if (registry.schemaVersion !== 1 || !registry.services) throw new Error(`Invalid character voices config: ${file}`);
  return registry;
}

export function getCharacterVoice(args, reference) {
  const characters = readCharacterVoices(args).services[voiceServiceKey(args)]?.characters || {};
  if (reference.voiceVariant) return characters[characterVoiceKey(reference)];
  return characters[reference.characterName] || Object.values(characters).find(item => item.speakers?.includes(reference.speaker));
}

export function requireCharacterVoice(args, reference) {
  const current = getCharacterVoice(args, reference);
  if (!current?.referenceId) throw new Error(`No current ZeroTTS voice for ${reference.characterName || reference.speaker}; upload its reference first (${characterVoicesPath(args)})`);
  return { ...reference, ...current, speaker: reference.speaker };
}

export async function withCharacterVoiceLock(args, characterName, operation) {
  const file = characterVoicesPath(args);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const key = crypto.createHash("sha256").update(`${voiceServiceKey(args)}\0${characterName}`).digest("hex");
  const lock = `${file}.${key}.lock`;
  try { fs.mkdirSync(lock); } catch (error) {
    if (error.code === "EEXIST") throw new Error(`Voice for ${characterName} is being updated; retry after the other job finishes (${lock})`);
    throw error;
  }
  try { return await operation(); } finally { fs.rmdirSync(lock); }
}

export function saveCharacterVoice(args, reference) {
  const file = characterVoicesPath(args);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.write-lock`;
  try { fs.mkdirSync(lock); } catch (error) {
    if (error.code === "EEXIST") throw new Error(`Character voices config is being written; retry (${lock})`);
    throw error;
  }
  try { return writeCharacterVoice(args, reference); } finally { fs.rmdirSync(lock); }
}

function writeCharacterVoice(args, reference) {
  const registry = readCharacterVoices(args);
  const service = registry.services[voiceServiceKey(args)] ||= { characters: {} };
  const key = characterVoiceKey(reference);
  const previous = service.characters[key];
  const entry = {};
  for (const key of ["characterName", "voiceVariant", "referenceId", "voiceId", "voiceStatus", "providerSyncStatus", "uploadedFingerprint", "remoteName", "presetReference", "migrationSelection", "remoteCreatedAt"]) {
    if (reference[key] !== undefined) entry[key] = reference[key];
  }
  entry.speakers = [...new Set([...(previous?.speakers || []), reference.speaker].filter(Boolean))];
  entry.updatedAt = new Date().toISOString();
  service.characters[key] = entry;
  const file = characterVoicesPath(args);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(registry, null, 2) + "\n");
  fs.renameSync(temporary, file);
  return reference;
}
