import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const defaultReferenceGap = 0.8;
export const maxReferenceDuration = 30;

export function getAudioDuration(audioPath) {
  const output = execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", audioPath,
  ], { encoding: "utf8" });
  const duration = Number(output.trim());
  return Number.isFinite(duration) ? duration : 0;
}

export function referenceDuration(clips, gapSeconds = defaultReferenceGap) {
  const duration = clips.reduce((sum, clip) => sum + (clip.duration ?? getAudioDuration(clip.audioPath)), 0)
    + Math.max(0, clips.length - 1) * gapSeconds;
  return Number(duration.toFixed(6));
}

export function assertReferenceDuration(duration, maximum = maxReferenceDuration) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("无法读取参考音时长");
  if (duration > maximum) {
    throw new Error(`参考音总时长 ${duration.toFixed(3)} 秒，超过 ${maximum} 秒上限（含片段间隔）。请减少片段。`);
  }
  return duration;
}

export function concatenateAudio(clips, outputPath, gapSeconds = defaultReferenceGap, maximum = maxReferenceDuration) {
  if (!clips.length) throw new Error("Select at least one reference clip");
  assertReferenceDuration(referenceDuration(clips, gapSeconds), maximum);
  const args = ["-y"];
  clips.forEach(clip => {
    args.push("-i", clip.audioPath);
  });
  const silenceInputIndex = clips.length;
  if (clips.length > 1 && gapSeconds > 0) {
    args.push("-f", "lavfi", "-t", String(gapSeconds), "-i", "anullsrc=r=44100:cl=mono");
  }

  const parts = [];
  clips.forEach((_, index) => {
    parts.push(
      `[${index}:a]aresample=44100,aformat=sample_fmts=s16:channel_layouts=mono[a${index}]`
    );
  });

  if (clips.length > 1 && gapSeconds > 0) {
    parts.push(
      `[${silenceInputIndex}:a]aresample=44100,` +
        "aformat=sample_fmts=s16:channel_layouts=mono," +
        `asplit=${clips.length - 1}${clips.slice(1).map((_, index) => `[silence${index}]`).join("")}`
    );
  }

  const concatLabels = [];
  clips.forEach((_, index) => {
    concatLabels.push(`[a${index}]`);
    if (index < clips.length - 1 && gapSeconds > 0) {
      concatLabels.push(`[silence${index}]`);
    }
  });
  parts.push(`${concatLabels.join("")}concat=n=${concatLabels.length}:v=0:a=1[out]`);

  args.push(
    "-filter_complex",
    parts.join(";"),
    "-map",
    "[out]",
    "-ar",
    "44100",
    "-ac",
    "1",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "128k"
  );
  const directory = fs.mkdtempSync(path.join(path.dirname(outputPath), ".reference-"));
  try {
    const encoded = path.join(directory, "reference.mp3");
    execFileSync("ffmpeg", [...args, encoded], { stdio: "ignore" });
    const duration = assertReferenceDuration(getAudioDuration(encoded), maximum);
    fs.renameSync(encoded, outputPath);
    return duration;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

export function previewReferenceAudio(clips) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-reference-preview-"));
  try {
    const output = path.join(directory, "reference.mp3");
    concatenateAudio(clips, output, defaultReferenceGap);
    return fs.readFileSync(output);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
