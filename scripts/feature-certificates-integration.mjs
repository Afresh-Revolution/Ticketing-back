import assert from 'node:assert/strict';
import { createId, query, transaction, disconnectDb } from '../src/shared/config/db.js';
import { searchEvents } from '../src/modules/gatewav2/discover.js';
import {
  issueAttendanceCertificate,
  revokeCertificate,
  saveCertificateTemplate,
  verifyCertificate,
} from '../src/modules/gatewav2/certificates.js';

const rollback = new Error('ROLLBACK_TEST');
try {
  await transaction(async () => {
    const event = (await searchEvents({ page: 1, pageSize: 5 })).events[0];
    const attendee = (await query(
      `SELECT id, name FROM "User" WHERE id ~ '^[0-9]+$' AND id::integer > 0 AND name IS NOT NULL LIMIT 1`,
    )).rows[0];
    assert.ok(event && attendee, 'integration requires a public event and a named user');
    const manager = { userId: 0, userRole: 'superadmin' };
    const user = { userId: Number(attendee.id) };
    await saveCertificateTemplate(manager, String(event.id), {
      title: 'Event participation',
      issuer: 'GateWav integration issuer',
      description: 'Temporary rollback-only certificate template',
      enabled: true,
    });
    await assert.rejects(
      issueAttendanceCertificate(user, String(event.id)),
      (error) => error.statusCode === 403,
    );
    await query(
      `INSERT INTO "AttendanceStamp" (id, "userId", "eventId", "orderId", source)
       VALUES ($1,$2,$3,$4,'checkin')`,
      [createId(), user.userId, String(event.id), `certificate-test-${user.userId}`],
    );
    const issued = await issueAttendanceCertificate(user, String(event.id));
    const replay = await issueAttendanceCertificate(user, String(event.id));
    assert.equal(issued.certificate.verificationId, replay.certificate.verificationId);
    assert.equal((await verifyCertificate(issued.certificate.verificationId)).valid, true);
    await revokeCertificate(manager, String(event.id), issued.certificate.id, 'Incorrect attendance record');
    const revoked = await verifyCertificate(issued.certificate.verificationId);
    assert.equal(revoked.valid, false);
    assert.equal(revoked.status, 'revoked');
    assert.equal((await verifyCertificate('unknown-certificate-id')).status, 'not_found');
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Certificate integration passed; fixtures rolled back');
} finally {
  await disconnectDb();
}
