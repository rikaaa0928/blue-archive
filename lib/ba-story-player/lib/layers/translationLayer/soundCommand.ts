/** Sound fade commands control the current SFX rather than naming an asset. */
export function parseSoundCommand(sound: string): { name?: string; fadeSeconds?: number } {
  const fade = /^fade(\d+(?:\.\d+)?)$/.exec(sound);
  if (fade) return { fadeSeconds: Number(fade[1]) };
  return sound ? { name: sound } : {};
}
