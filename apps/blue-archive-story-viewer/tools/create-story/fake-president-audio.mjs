import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { presidentVoiceProfile } from './president-voice.mjs';

export const fakePresidentEffectVersion = 'fake-president-electric-v1';
export const isFakePresident = task => Boolean(presidentVoiceProfile(task.speaker)?.fake);

export function processFakePresidentPcm(samples, sampleRate, seed) {
  const output = Float32Array.from(samples);
  let state = Number.parseInt(crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, 8), 16) || 1;
  const random = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 0x100000000; };
  const duration = samples.length / sampleRate;
  if (duration < .6) return { samples: output, events: [] };
  const seconds = Math.min(.2, duration / 5);
  const length = Math.round(seconds * sampleRate);
  const candidates = [];
  let maxRms = 0;
  for (let start = .15; start + seconds < duration - .15; start += .02) {
    const offset = Math.round(start * sampleRate);
    let power = 0;
    for (let j = 0; j < length; j++) power += samples[offset + j] ** 2;
    const rms = Math.sqrt(power / length);
    maxRms = Math.max(maxRms, rms);
    candidates.push({ offset, rms });
  }
  let available = candidates.filter(item => item.rms >= Math.max(.003, maxRms * .3));
  const events = [];
  const count = duration >= 2.4 ? 2 : 1;
  while (events.length < count && available.length) {
    const { offset } = available[Math.floor(random() * available.length)];
    const edge = Math.min(Math.round(.018 * sampleRate), Math.floor(length / 2));
    for (let j = 0; j < length; j++) {
      const value = samples[offset + j];
      const delayed = samples[Math.max(0, offset + j - Math.round(.012 * sampleRate))];
      const t = j / sampleRate;
      const envelope = j < edge ? Math.sin(j / (edge - 1) * Math.PI / 2) ** 2
        : j >= length - edge ? Math.sin((length - 1 - j) / (edge - 1) * Math.PI / 2) ** 2 : 1;
      const effect = .38 * value + .48 * (Math.round(value * 48) / 48) * Math.cos(2 * Math.PI * 110 * t)
        + .22 * delayed * Math.cos(2 * Math.PI * 73 * t);
      output[offset + j] = value * (1 - envelope) + effect * envelope;
    }
    events.push({ start: offset / sampleRate, duration: seconds });
    available = available.filter(item => Math.abs(item.offset - offset) >= Math.round(.8 * sampleRate));
  }
  let peak = 0;
  for (const value of output) peak = Math.max(peak, Math.abs(value));
  if (peak > .999) for (let i = 0; i < output.length; i++) output[i] *= .999 / peak;
  return { samples: output, events: events.sort((a, b) => a.start - b.start) };
}

export function applyFakePresidentAudio(input, output, { storyId, task }) {
  const seed = `${fakePresidentEffectVersion}:${storyId}:${task.index}:${task.speaker}:${task.generatedText ?? task.text}`;
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', input, '-ac', '1', '-ar', '44100', '-f', 'f32le', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const pcm = new Float32Array(raw.length / 4);
  for (let i = 0; i < pcm.length; i++) pcm[i] = raw.readFloatLE(i * 4);
  const processed = processFakePresidentPcm(pcm, 44100, seed);
  const bytes = Buffer.alloc(processed.samples.length * 4);
  processed.samples.forEach((value, i) => bytes.writeFloatLE(value, i * 4));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'f32le', '-ar', '44100', '-ac', '1', '-i', '-', '-c:a', 'libmp3lame', output], { input: bytes, maxBuffer: 1024 * 1024 });
  return { version: fakePresidentEffectVersion, seed, parameters: { events: processed.events, duration: .2, dry: .38, ringWet: .48, ringHz: 110, quantizationSteps: 48, delayedWet: .22, delayedHz: 73, delay: .012 } };
}
