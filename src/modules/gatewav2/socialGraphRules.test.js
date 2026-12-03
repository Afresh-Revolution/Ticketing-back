import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSocialEntity } from './socialGraphRules.js';

test('social follow names normalize consistently without losing display text', () => {
  assert.deepEqual(normalizeSocialEntity(' Venue ', '  Main   Hall  '), {
    entityType: 'venue',
    entityName: 'Main Hall',
    entityKey: 'main hall',
  });
});

test('social follows reject unsupported types and unsafe or oversized names', () => {
  assert.equal(normalizeSocialEntity('organizer', 'A promoter'), null);
  assert.equal(normalizeSocialEntity('performer', '  '), null);
  assert.equal(normalizeSocialEntity('category', 'a'.repeat(121)), null);
  assert.equal(normalizeSocialEntity('venue', 'Main\u0000Hall'), null);
});
