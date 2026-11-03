const preferenceVersion = 'drama3-only-v1';
export function initialTtsProviders(storage) {
  // Adopt the new default once; later explicit user choices remain remembered.
  if (storage.getItem('story-workbench-tts-preference-version') !== preferenceVersion) return ['gufo'];
  try {
    const value = JSON.parse(storage.getItem('story-workbench-tts-providers') || 'null');
    if (Array.isArray(value) && value.length && value.every(provider => ['zerotts', 'gufo'].includes(provider))) return [...new Set(value)];
  } catch {}
  return ['gufo'];
}
export function rememberTtsProviders(storage, providers) {
  storage.setItem('story-workbench-tts-providers', JSON.stringify(providers));
  storage.setItem('story-workbench-tts-preference-version', preferenceVersion);
}
