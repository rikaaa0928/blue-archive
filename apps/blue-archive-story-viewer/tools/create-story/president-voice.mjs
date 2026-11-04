import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const speakers = new Map([
  ['총학생회장', false], ['총학생회장 언노운', false],
  ['가짜 총학생회장', true], ['가짜 총학생회장 언노운', true],
]);
export function presidentVoiceProfile(speaker) {
  const key = String(speaker || '').trim();
  return speakers.has(key) ? { characterName: '联邦学生会长', fake: speakers.get(key) } : null;
}

export function presidentVoiceReference(speaker, characterRoot) {
  const profile = presidentVoiceProfile(speaker);
  if (!profile) return null;
  const directory = path.join(characterRoot, profile.characterName);
  const name = '动画开场_会长_前8秒';
  const audioPath = path.join(directory, '语音', `${name}.wav`);
  const textPath = path.join(directory, '语音', `${name}.txt`);
  if (!fs.existsSync(audioPath) || !fs.existsSync(textPath)) return null;
  const referenceText = fs.readFileSync(textPath, 'utf8').trim();
  if (!referenceText) return null;
  return { speaker, characterName: profile.characterName, characterDirectory: directory,
    audioPath, textPath, referenceText, totalDuration: 8.42, presetReference: false,
    audioFingerprint: crypto.createHash('sha256').update(fs.readFileSync(audioPath)).update('\0').update(referenceText).digest('hex'),
    clips: [{ name, duration: 8.42, audioPath, textPath }], source: 'user-anime-president-reference' };
}
