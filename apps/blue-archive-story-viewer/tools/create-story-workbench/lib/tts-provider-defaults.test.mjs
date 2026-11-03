import assert from 'node:assert/strict';
import test from 'node:test';
import { initialTtsProviders, rememberTtsProviders } from './tts-provider-defaults.mjs';

test('new Drama 3 default replaces old defaults once, then remembers explicit selections', () => {
  const values = new Map([['story-workbench-tts-providers', '["zerotts","gufo"]']]);
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  assert.deepEqual(initialTtsProviders(storage), ['gufo']);
  rememberTtsProviders(storage, ['zerotts', 'gufo']);
  assert.deepEqual(initialTtsProviders(storage), ['zerotts', 'gufo']);
  rememberTtsProviders(storage, ['zerotts']);
  assert.deepEqual(initialTtsProviders(storage), ['zerotts']);
});
