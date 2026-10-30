import path from "node:path";
import { jsonDigest, readJson, writeJsonAtomic } from "./utils.mjs";

const number = value => typeof value === "number" && Number.isFinite(value) ? value : 0;
const own = (object, key) => Object.hasOwn(object || {}, key) ? object[key] : undefined;

export function voiceVolumeSpeaker(task) {
  if (task?.kind === "collective") {
    const keys = [...(task.memberOrder || Object.keys(task.members || {}))].sort();
    return {
      key: `collective:${keys.join("|")}`,
      name: `合声：${keys.map(key => task.members?.[key]?.characterName || key).join("、")}`,
    };
  }
  const key = String(task?.speaker || "");
  return { key, name: key === "__anonymous_npc__" ? "匿名 NPC" : task?.characterName || key };
}

export function readVoiceVolumes(paths, manifest = {}) {
  const localPath = path.join(paths.root, "voice-volume.json");
  const local = readJson(localPath, { speakers: {}, lines: {} });
  const speakers = new Map();
  for (const task of Object.values(manifest.tasks || {})) {
    const speaker = voiceVolumeSpeaker(task);
    if (speaker.key) speakers.set(speaker.key, speaker);
  }
  const relevant = Object.fromEntries([...speakers.keys()].sort().flatMap(key => {
    const gain = number(own(local.speakers, key)?.gainDb);
    return gain ? [[key, gain]] : [];
  }));
  const lines = Object.fromEntries(Object.entries(local.lines || {}).filter(([index, gain]) =>
    own(manifest.tasks, index) && number(gain) !== 0));
  return {
    local, localPath,
    digest: Object.keys(relevant).length || Object.keys(lines).length
      ? jsonDigest({ speakers: relevant, lines }) : null,
    gain(task, fallback = 0) {
      const speaker = voiceVolumeSpeaker(task);
      const automaticGainDb = number(task?.playbackGainDb ?? fallback);
      const bakedGainDb = task?.playbackGainDb === undefined ? number(task?.speakerNormalization?.gainDb) : 0;
      const speakerGainDb = number(own(local.speakers, speaker.key)?.gainDb);
      const lineGainDb = number(own(local.lines, String(task?.index)));
      return { automaticGainDb, bakedGainDb, speakerGainDb, lineGainDb, gainDb: automaticGainDb + speakerGainDb + lineGainDb, speakerKey: speaker.key, characterName: speaker.name };
    },
    speakers: [...speakers.values()].map(speaker => {
      const matches = Object.values(manifest.tasks || {}).filter(task => voiceVolumeSpeaker(task).key === speaker.key);
      const measured = matches.find(task => Number.isFinite(task.playbackGainDb) || Number.isFinite(task.speakerNormalization?.gainDb));
      const baked = measured?.playbackGainDb === undefined && Number.isFinite(measured?.speakerNormalization?.gainDb);
      return {
        ...speaker, gainDb: number(own(local.speakers, speaker.key)?.gainDb),
        automaticGainDb: number(baked ? measured?.speakerNormalization?.gainDb : measured?.playbackGainDb),
        calculated: Boolean(measured), baked,
      };
    }),
  };
}

export function saveVoiceVolume(paths, manifest, patch) {
  if (typeof patch.gainDb !== "number" || !Number.isFinite(patch.gainDb) || Math.abs(patch.gainDb) > 24) {
    throw new Error("音量微调必须是 -24 到 +24 dB 之间的数字");
  }
  const state = readVoiceVolumes(paths, manifest);
  if (patch.scope === "speaker") {
    const speaker = state.speakers.find(item => item.key === patch.speakerKey);
    if (!speaker) throw new Error("当前配音中没有这个角色");
    const speakers = { ...state.local.speakers };
    if (patch.gainDb === 0) delete speakers[speaker.key];
    else Object.defineProperty(speakers, speaker.key, { value: { gainDb: patch.gainDb, name: speaker.name }, enumerable: true, configurable: true, writable: true });
    writeJsonAtomic(state.localPath, { ...state.local, schemaVersion: 1, speakers });
  } else if (patch.scope === "line") {
    if (!Number.isSafeInteger(patch.index) || !own(manifest.tasks, String(patch.index))) throw new Error("当前配音中没有这条音频");
    const lines = { ...state.local.lines };
    if (patch.gainDb === 0) delete lines[patch.index];
    else lines[patch.index] = patch.gainDb;
    writeJsonAtomic(state.localPath, { ...state.local, schemaVersion: 1, lines });
  } else throw new Error("未知的音量调整范围");
}
