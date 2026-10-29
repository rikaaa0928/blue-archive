import eventBus from "@/eventBus";
import { voiceGain } from "@/voiceGain";
import { usePlayerStore } from "@/stores";
import { useUiState } from "@/stores/state";
import type { PlayAudio } from "@/types/events";

type Channel = "bgm" | "sfx" | "voice" | "emotion" | "other";
export type OfflineAudioSink = {
  play: (url: string, channel: Channel, volume: number, loop?: { start: number; end: number }) => void;
  stop: (channel?: Channel) => void;
  fade: (channel: Channel, seconds: number) => void;
};

// Opt-in exporter adapter. Normal playback never installs this global.
export function initOfflineSound(): boolean {
  const sink = (globalThis as typeof globalThis & { __OFFLINE_AUDIO__?: OfflineAudioSink }).__OFFLINE_AUDIO__;
  if (!sink) return false;
  const volume = (channel: Channel) => {
    const state = useUiState();
    if (state.runtimeMuted.value) return 0;
    const key = channel === "bgm" ? "bgmVolume" : channel === "voice" ? "voiceVolume" : "sfxVolume";
    return (state.volume.value.masterVolume ?? 1) * state.volume.value[key] * (channel === "bgm" ? 0.6 : 1);
  };
  let bgmUrl = "";
  function play(info: PlayAudio | undefined) {
    if (!info) return;
    if (info.stopBgm) { sink!.stop("bgm"); bgmUrl = ""; }
    if (info.bgm && info.bgm.url !== bgmUrl) {
      bgmUrl = info.bgm.url;
      const first = (value: number | number[] | undefined) => Array.isArray(value) ? value[0] : value;
      sink!.play(bgmUrl, "bgm", volume("bgm"), {
        start: first(info.bgm.bgmArgs.LoopStartTime) || 0,
        end: first(info.bgm.bgmArgs.LoopEndTime) || 0,
      });
    }
    if (info.fadeSfxSeconds !== undefined) sink!.fade("sfx", info.fadeSfxSeconds);
    if (info.soundUrl) sink!.play(info.soundUrl, "sfx", volume("sfx"));
    if (info.voiceJPUrl) sink!.play(info.voiceJPUrl, "voice", volume("voice") * voiceGain(info.voiceGainDb));
  }
  eventBus.on("playAudio", play);
  eventBus.on("playEmotionAudio", name => sink.play(usePlayerStore().emotionSoundUrl(name), "emotion", volume("emotion")));
  eventBus.on("playOtherSounds", name => play({ soundUrl: usePlayerStore().otherSoundUrl(name) }));
  eventBus.on("playBgEffectSound", name => play({ soundUrl: usePlayerStore().bgEffectSoundUrl(name) }));
  eventBus.on("playAudioWithConfig", ({ url, config: { config: { volume: gain } } }) => sink.play(url, "other", gain > 1 ? gain / 100 : gain));
  eventBus.on("stop", () => sink.stop());
  eventBus.on("end", () => sink.stop());
  eventBus.on("dispose", () => sink.stop());
  (globalThis as typeof globalThis & { __OFFLINE_AUDIO_DONE__?: (channel: Channel, url: string) => void }).__OFFLINE_AUDIO_DONE__ = (channel, url) => {
    if (channel === "voice") eventBus.emit("playVoiceJPDone", url);
    if (channel === "sfx") eventBus.emit("playSFXDone", url);
  };
  return true;
}
