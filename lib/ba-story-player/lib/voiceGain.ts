/** Story voice gain is in dB; missing metadata means the original volume. */
export function voiceGain(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.pow(10, value / 20) : 1;
}

// Howler caps its public volume at 1. A separate Web Audio node permits boosts
// without changing the user's channel slider or Howler's mute/volume behavior.
type VoiceSound = { _node?: GainNode };
type VoiceHowl = { _webAudio?: boolean; _sounds?: VoiceSound[] };
const howlGains = new WeakMap<GainNode, GainNode>();
export function setHowlVoiceGain(howl: object, context: AudioContext, destination: AudioNode, db: unknown) {
  const audio = howl as VoiceHowl;
  if (!audio._webAudio) return;
  for (const sound of audio._sounds || []) {
    const node = sound._node;
    if (!node) continue;
    let gain = howlGains.get(node);
    if (!gain) {
      gain = context.createGain();
      node.disconnect();
      node.connect(gain);
      gain.connect(destination);
      howlGains.set(node, gain);
    }
    gain.gain.setValueAtTime(voiceGain(db), context.currentTime);
  }
}

export function releaseHowlVoiceGain(howl: object) {
  for (const sound of (howl as VoiceHowl)._sounds || []) {
    if (!sound._node) continue;
    howlGains.get(sound._node)?.disconnect();
    howlGains.delete(sound._node);
  }
}

const mediaGains = new WeakMap<HTMLMediaElement, { context: AudioContext; gain: GainNode; source: MediaElementAudioSourceNode }>();
let previewContext: AudioContext | undefined;
/** Called from the native audio control's play event (a user gesture). */
export function setMediaVoiceGain(element: HTMLMediaElement, db: unknown) {
  let graph = mediaGains.get(element);
  if (!graph) {
    previewContext ||= new AudioContext();
    const gain = previewContext.createGain();
    const source = previewContext.createMediaElementSource(element);
    source.connect(gain);
    gain.connect(previewContext.destination);
    graph = { context: previewContext, gain, source };
    mediaGains.set(element, graph);
  }
  graph.gain.gain.setValueAtTime(voiceGain(db), graph.context.currentTime);
  void graph.context.resume();
}

export function releaseMediaVoiceGain(element: HTMLMediaElement) {
  const graph = mediaGains.get(element);
  graph?.source.disconnect();
  graph?.gain.disconnect();
  mediaGains.delete(element);
}
