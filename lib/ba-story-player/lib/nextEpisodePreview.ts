/** Extra time after the next-episode reveal has completed. */
export function nextEpisodeHoldMs(recordMode: boolean, hasBgm: boolean): number {
  return recordMode ? (hasBgm ? 5000 : 3000) : 0;
}

export function nextEpisodeBgmState(
  active: boolean,
  audio: { stopBgm?: boolean; bgm?: unknown }
): boolean {
  return audio.bgm ? true : audio.stopBgm ? false : active;
}
