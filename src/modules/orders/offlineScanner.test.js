import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { signOfflineSnapshot } from './offlineScanner.js';

test('offline snapshots carry an Ed25519 signature over the exact payload', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const payload = { version: 1, eventId: 'event-1', expiresAt: '2030-01-01T00:00:00.000Z', tickets: [] };
  const signed = signOfflineSnapshot(payload, privateKey);
  assert.equal(verify(
    null,
    Buffer.from(JSON.stringify(payload)),
    publicKey,
    Buffer.from(signed.signature, 'base64'),
  ), true);
});
