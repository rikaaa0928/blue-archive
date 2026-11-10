import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const defaultReferenceGap = 0.8;

export function concatenateAudio(clips, outputPath, gapSeconds) {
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
    "128k",
    outputPath
  );
  execFileSync("ffmpeg", args, { stdio: "ignore" });
}

export function previewReferenceAudio(clips) {
  if (!clips.length) throw new Error("Select at least one reference clip");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ba-reference-preview-"));
  try {
    const output = path.join(directory, "reference.mp3");
    concatenateAudio(clips, output, defaultReferenceGap);
    return fs.readFileSync(output);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
