import { normalizeTextJpVoice } from "./shared-config.mjs";
import { mergeTtsLineBreaks, normalizeTtsPauses } from "./tts-text-layout.mjs";
import { drama3WordTags, stripDrama3WordTags, validateWordDeliveryTags } from "./tts-word-tags.mjs";

export const voiceScriptRulesVersion = "fish-script-v4-no-dashes";

export function voiceScriptProfile(value = "standard") {
  if (!["standard", "drama-3"].includes(value)) throw new Error(`Unsupported voice script profile: ${value}`);
  return value;
}

export function voiceScriptStyleGuide(profile = "standard") {
  const wordTags = voiceScriptProfile(profile) === "drama-3";
  return {
    profile, rulesVersion: voiceScriptRulesVersion,
    textJpVoice: "Preserve every spoken Japanese word, reading and its order. Never summarize, paraphrase, omit or repeat a phrase. Return one complete single-line utterance per story index; never merge different indices.",
    layout: "Remove all dash punctuation (― and —, including repeated forms such as ――) without replacing it. Keep the Japanese long vowel mark ー. Merge layout line breaks and preserve other punctuation except when shortening long ellipses. Insert 。 at an unpunctuated Japanese join. A direction on its own line attaches to the following speech without a period. Never turn a layout break into a requested pause.",
    pauseAndCues: 'Use a single … (three dots) instead of …… or six ASCII dots. Place an emotion cue after adjacent leading pause punctuation, immediately before the spoken words: [surprised]……えっ？ becomes …[surprised]えっ？. Keep the pause and all spoken words.',
    tagDensity: "Use 0-1 primary starting emotion for a continuous delivery. Several sentences can share it. Add another cue only for a real change in intent or emotion; do not tag every sentence mechanically. Multiple cues are not intrinsically wrong.",
    tagVocabulary: "Prefer concise English emotion cues from voiceTagExamples. Match the actual speaker and scene; neutral speech needs no cue. Do not add read-aloud instructions, completeness commands, reference transcripts, speaker identities or background sound effects.",
    wordDelivery: wordTags
      ? `For specific words only, optional balanced paired tags are supported: ${drama3WordTags.map(tag => `<${tag}>…</${tag}>`).join(", ")}. Use sparingly for justified local delivery, not over whole paragraphs. Keep all tagged words intact. Never use attributes, unknown HTML, structural speaker tokens or phoneme tokens. ZeroTTS removes only this markup and retains its words.`
      : "Use bracket emotion cues only. Do not output paired word-delivery tags, HTML, structural speaker tokens or phoneme tokens.",
    validation: "Check that BOTH the beginning and end of every line are present, all spoken words occur exactly once in source order, tags are placed before the words they affect, paired tags are balanced, and no layout newlines remain. Empty output is allowed only for a source containing no spoken words after removing parenthetical annotations and decoration.",
  };
}

function spokenKey(value) {
  return stripDrama3WordTags(normalizeTextJpVoice(value)).normalize("NFKC")
    .replace(/\[[^\[\]]+\]/gu, "").replace(/[\p{P}\p{S}\s]/gu, "");
}

export function normalizeGeneratedVoiceScript(value, source, profile = "standard") {
  validateWordDeliveryTags(value, voiceScriptProfile(profile) === "drama-3");
  if (/\[[^\[\]]+\]\s*$/u.test(value)) throw new Error("Voice emotion cue must precede spoken words");
  const withoutDashes = String(value ?? "").replace(/[―—]+/gu, "");
  const normalized = normalizeTtsPauses(mergeTtsLineBreaks(normalizeTextJpVoice(withoutDashes)));
  validateWordDeliveryTags(normalized, profile === "drama-3");
  if (spokenKey(normalized) !== spokenKey(source)) {
    throw new Error("Voice script must preserve all source spoken words in order; missing, repeated or rewritten words detected");
  }
  return spokenKey(source) ? normalized : "";
}
