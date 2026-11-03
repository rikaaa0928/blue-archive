import { stripDrama3WordTags } from "./tts-word-tags.mjs";

const lineBreak = /\r\n?|\n|\u2028|\u2029/u;
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const cueOnly = /^(?:\[[^\[\]]+\]\s*)+$/u;
const endingPunctuation = /[。．.!?！？,，、;；:：…⋯—–-]$/u;

// This changes request formatting only; subtitles and authored scripts retain
// their original layout. Missing punctuation must not fuse reference phrases.
export function mergeTtsLineBreaks(value) {
  const text = String(value ?? "");
  if (!lineBreak.test(text)) return text;
  const lines = text.split(/\r\n?|\n|\u2028|\u2029/u).map(line => line.trim()).filter(Boolean);
  let result = lines.shift() || "";
  for (const next of lines) {
    if (cueOnly.test(result)) {
      result += next;
      continue;
    }
    const spoken = stripDrama3WordTags(result).replace(/\[[^\[\]]+\]/gu, "").trim();
    const japaneseOrChinese = cjk.test(spoken + next.replace(/\[[^\[\]]+\]/gu, ""));
    const end = spoken.replace(/[」』）)\]】》〉”’"']+$/u, "").trimEnd();
    if (!endingPunctuation.test(end)) result += japaneseOrChinese ? "。" : ".";
    result += (japaneseOrChinese ? "" : " ") + next;
  }
  return result;
}

export function zeroTtsRequestText(value) {
  return mergeTtsLineBreaks(stripDrama3WordTags(value));
}

// Short pauses and cues immediately before spoken words, without changing words.
export function normalizeTtsPauses(value) {
  return String(value ?? "")
    .replace(/…{2,}|\.{6,}/gu, "…")
    .replace(/((?:\[[^\[\]\r\n]+\]\s*)+)([…。、！？!?.,]+)\s*/gu,
      (_, cues, punctuation) => punctuation + cues.trim());
}
