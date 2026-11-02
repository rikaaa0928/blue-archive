import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { configuredPath, parseLocalJson } from './local-paths.mjs';

export function gufoNpcReference(reference, { configPath = configuredPath(process.env.GUFO_NPC_REFERENCE_CONFIG, '.local-files/tts/npc-reference.json') } = {}) {
  if (!fs.existsSync(configPath)) {
    throw new Error(`GUFO NPC requires the original ZeroTTS preset reference audio and transcript: ${configPath} (preset ${reference.referenceId || 'unknown'}); a ZeroTTS voice ID cannot be used as a GUFO voice`);
  }
  const source = parseLocalJson(fs.readFileSync(configPath, 'utf8'));
  if (!reference.referenceId || source.presetReferenceId !== reference.referenceId) {
    throw new Error('GUFO NPC reference does not match the current ZeroTTS NPC presetReferenceId');
  }
  const audioPath = path.resolve(path.dirname(configPath), String(source.audioPath || ''));
  const referenceText = String(source.referenceText || '').trim();
  if (!source.audioPath || !fs.existsSync(audioPath) || !fs.statSync(audioPath).isFile() || !referenceText) {
    throw new Error('GUFO NPC reference requires an existing audioPath and its exact referenceText');
  }
  const audioFingerprint = crypto.createHash('sha256').update(fs.readFileSync(audioPath)).update('\0').update(referenceText).digest('hex');
  return { ...reference, presetReference: false, sourcePresetReferenceId: source.presetReferenceId,
    audioPath, referenceText, audioFingerprint, clips: [], totalDuration: Number(source.duration || 0) };
}
