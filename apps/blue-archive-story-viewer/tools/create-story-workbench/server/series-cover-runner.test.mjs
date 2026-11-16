import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareCharacterVersions } from './series-cover-runner.mjs';
import { CharacterNotFoundError } from '../../create-story/download-ba-character.mjs';

test('missing exact character match skips that reference and continues preparing other characters', async () => {
  const attempted = []; const warnings = [];
  await prepareCharacterVersions({ characterVersions: { president: '联邦学生会长', arona: '阿罗娜', duplicate: '联邦学生会长' } }, {
    resolve: () => ({}), warn: message => warnings.push(message),
    download: async (name, root, options) => {
      attempted.push(name);
      assert.equal(options.referencesOnly, true);
      if (name === '联邦学生会长') throw new CharacterNotFoundError(name);
    },
  });
  assert.deepEqual(attempted, ['联邦学生会长', '阿罗娜']);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /跳过「联邦学生会长」/u);
});

test('available local references need no download; operational errors still fail', async () => {
  await prepareCharacterVersions({ characterVersions: { president: '联邦学生会长' } }, {
    resolve: () => ({ primaryPath: '/existing.png' }), download: () => assert.fail('unnecessary download'),
  });
  const error = new Error('HTTP 503');
  await assert.rejects(prepareCharacterVersions({ characterVersions: { arona: '阿罗娜' } }, {
    resolve: () => ({}), download: async () => { throw error; },
  }), candidate => candidate === error);
});
