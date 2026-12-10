import { splitGufoTtsLines } from "./gufo-text-segments.mjs";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mergeTtsLineBreaks, normalizeTtsPauses } from './tts-text-layout.mjs';
import { assertReferenceDuration, getAudioDuration } from './reference-audio.mjs';

export function gufoSpeechUrl(baseUrl) {
  const url = new URL(String(baseUrl).replace(/\/+$/u, '') + '/');
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('GUFO URL must use HTTP or HTTPS');
  if (!url.pathname.endsWith('/v1/')) url.pathname += 'v1/';
  return new URL('audio/speech', url).href;
}

export function gufoReferenceAudio(audioPath) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-gufo-ref-'));
  try {
    const wav = path.join(temporary, 'reference.wav');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', audioPath, '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', wav]);
    assertReferenceDuration(getAudioDuration(wav));
    return fs.readFileSync(wav).toString('base64');
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

export function createGufoReferenceEncoder(encode = gufoReferenceAudio) {
  const cache = new Map();
  return audioPath => {
    const key = fs.realpathSync(audioPath);
    const stat = fs.statSync(key);
    const signature = JSON.stringify([stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino]);
    const existing = cache.get(key);
    if (existing?.signature === signature) {
      cache.delete(key);
      cache.set(key, existing);
      return existing.audio;
    }
    const audio = encode(key);
    cache.delete(key);
    cache.set(key, { signature, audio });
    // Two adjacent reference groups fit without retaining every character's WAV.
    while (cache.size > 2) cache.delete(cache.keys().next().value);
    return audio;
  };
}

const encodeCachedReference = createGufoReferenceEncoder();

async function requestGufoSpeechSegment({ baseUrl, apiKey = '', model, text, voice = 'default', referenceAudioPath, referenceText, temperature = 1.0, topP = 0.9, topK = 30, seed, timeoutMs = 600_000, fetchImpl = fetch, encodeReference = encodeCachedReference }) {
  if (!model || !String(text).trim()) throw new Error('GUFO model and text are required');
  const body = { model, input: normalizeTtsPauses(mergeTtsLineBreaks(text)), voice, response_format: 'wav', temperature, top_p: topP, top_k: topK };
  if (seed !== undefined) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('GUFO seed must be a uint32');
    body.seed = seed;
  }
  if (referenceAudioPath) {
    if (!String(referenceText || '').trim()) throw new Error('GUFO reference audio requires reference_text');
    body.reference_audio = encodeReference(referenceAudioPath);
    body.reference_text = normalizeTtsPauses(mergeTtsLineBreaks(referenceText));
    body.voice = 'voice-clone';
  }
  const response = await fetchImpl(gufoSpeechUrl(baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`GUFO HTTP ${response.status}: ${(await response.text()).slice(0, 1000)}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('GUFO returned invalid WAV audio');
  return bytes;
}


export function concatenateGufoWavs(buffers) {
  if (buffers.length === 1) return buffers[0];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ba-gufo-lines-'));
  try {
    const args = ['-v', 'error', '-y'];
    const filters = [];
    buffers.forEach((bytes, index) => {
      const file = path.join(directory, `${index}.wav`);
      fs.writeFileSync(file, bytes); args.push('-i', file);
      filters.push(`[${index}:a]aresample=44100,aformat=sample_fmts=s16:channel_layouts=mono[a${index}]`);
    });
    filters.push(`${buffers.map((_, index) => `[a${index}]`).join('')}concat=n=${buffers.length}:v=0:a=1[out]`);
    const output = path.join(directory, 'combined.wav');
    execFileSync('ffmpeg', [...args, '-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', output]);
    return fs.readFileSync(output);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

export async function requestGufoSpeech(options) {
  const segments = splitGufoTtsLines(options.text);
  if (!segments.length) throw new Error('GUFO text requires spoken content');
  const buffers = [];
  // Each of the two queue workers submits one request at a time. Splitting a
  // multiline task therefore does not exceed the existing two-request cap.
  for (let index = 0; index < segments.length; index++) {
    try { buffers.push(await requestGufoSpeechSegment({ ...options, text: segments[index] })); }
    catch (error) {
      if (segments.length === 1) throw error;
      throw new Error(`GUFO voice-script line ${index + 1}/${segments.length}: ${error.message}`, { cause: error });
    }
  }
  return concatenateGufoWavs(buffers);
}
