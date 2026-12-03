import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { query, transaction, disconnectDb } from '../src/shared/config/db.js';
import { createOfflineSnapshot, synchronizeOfflineScans } from '../src/modules/orders/offlineScanner.js';

const rollback = new Error('ROLLBACK_TEST');
const previousKey = process.env.OFFLINE_TICKET_SIGNING_PRIVATE_KEY;
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
process.env.OFFLINE_TICKET_SIGNING_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });
try {
  await transaction(async () => {
    const event = (await query(
      `SELECT e.id FROM "Event" e
       WHERE e."isPublished" = TRUE
         AND COALESCE(to_jsonb(e)->>'visibility', 'public') NOT IN ('private', 'invite_only', 'circle')
       LIMIT 1`,
    )).rows[0];
    assert.ok(event, 'integration requires a public event');
    const req = { userId: 0, userRole: 'superadmin' };
    const snapshot = await createOfflineSnapshot(req, String(event.id));
    assert.equal(snapshot.payload.eventId, String(event.id));
    assert.equal(snapshot.payload.truncated, false);
    assert.equal(verify(
      null,
      Buffer.from(JSON.stringify(snapshot.payload)),
      publicKey,
      Buffer.from(snapshot.signature, 'base64'),
    ), true);

    const scan = {
      scanId: 'offline-integration-scan-0001',
      code: 'INVALID_OFFLINE_TEST_CODE',
      scannedAt: new Date().toISOString(),
    };
    const first = await synchronizeOfflineScans(req, String(event.id), { deviceId: 'integration-device', scans: [scan] });
    assert.equal(first.results[0].status, 'conflict');
    const replay = await synchronizeOfflineScans(req, String(event.id), { deviceId: 'integration-device', scans: [scan] });
    assert.equal(replay.results[0].status, 'conflict');
    await assert.rejects(
      synchronizeOfflineScans(req, String(event.id), {
        deviceId: 'integration-device',
        scans: [{ ...scan, code: 'A_DIFFERENT_INVALID_CODE' }],
      }),
      (error) => error.statusCode === 409,
    );
    await assert.rejects(
      synchronizeOfflineScans(req, String(event.id), {
        deviceId: 'integration-device',
        scans: [{ ...scan, scannedAt: new Date(Date.parse(scan.scannedAt) + 1000).toISOString() }],
      }),
      (error) => error.statusCode === 409,
    );
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Offline scanner integration passed; scan fixtures rolled back');
} finally {
  if (previousKey == null) delete process.env.OFFLINE_TICKET_SIGNING_PRIVATE_KEY;
  else process.env.OFFLINE_TICKET_SIGNING_PRIVATE_KEY = previousKey;
  await disconnectDb();
}
