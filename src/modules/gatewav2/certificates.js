import { randomBytes } from 'node:crypto';
import { createId, query } from '../../shared/config/db.js';
import { assertManager, httpError, userIdOf } from './access.js';
import { publicEventDetail } from './discover.js';

function bounded(value, field, max, required = false) {
  const text = String(value ?? '').trim();
  if ((required && text.length < 2) || text.length > max) throw httpError(400, `${field} is invalid`);
  return text;
}

export async function saveCertificateTemplate(req, eventId, body = {}) {
  await assertManager(req, eventId);
  const title = bounded(body.title, 'Certificate title', 160, true);
  const issuer = bounded(body.issuer, 'Issuer', 160, true);
  const description = bounded(body.description, 'Certificate description', 1000);
  const enabled = body.enabled === true;
  const result = await query(
    `INSERT INTO "EventCertificateTemplate" (id, "eventId", title, issuer, description, enabled, "createdBy")
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT ("eventId") DO UPDATE SET title=EXCLUDED.title, issuer=EXCLUDED.issuer,
       description=EXCLUDED.description, enabled=EXCLUDED.enabled, "updatedAt"=NOW()
     RETURNING id, "eventId", title, issuer, description, enabled`,
    [createId(), String(eventId), title, issuer, description, enabled, userIdOf(req)],
  );
  return { template: result.rows[0] };
}

export async function issueAttendanceCertificate(req, eventId) {
  const userId = userIdOf(req);
  if (userId == null || userId <= 0) throw httpError(401, 'Sign in to request a certificate');
  const event = await publicEventDetail(eventId);
  if (!event) throw httpError(404, 'Event not found');
  const template = (await query(
    `SELECT title, issuer, description FROM "EventCertificateTemplate"
     WHERE "eventId"=$1 AND enabled=TRUE`,
    [String(eventId)],
  )).rows[0];
  if (!template) throw httpError(404, 'Certificate issuance is not enabled for this event');
  const stamp = (await query(
    `SELECT id FROM "AttendanceStamp" WHERE "eventId"=$1 AND "userId"=$2 LIMIT 1`,
    [String(eventId), userId],
  )).rows[0];
  if (!stamp) throw httpError(403, 'Verified event attendance is required');
  const person = (await query(`SELECT name FROM "User" WHERE id::text=$1::text LIMIT 1`, [userId])).rows[0];
  if (!person?.name) throw httpError(404, 'Account name is unavailable for certificate issuance');
  const verificationId = randomBytes(24).toString('base64url');
  const result = await query(
    `INSERT INTO "EventCertificate" (id, "eventId", "userId", "verificationId", title, issuer, "recipientName")
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT ("eventId", "userId") DO NOTHING
     RETURNING id, "eventId", "verificationId", title, issuer, "recipientName", "issuedAt", "revokedAt"`,
    [createId(), String(eventId), userId, verificationId, template.title, template.issuer, person.name],
  );
  if (result.rows[0]) return { certificate: result.rows[0], eventTitle: event.title, description: template.description };
  const existing = (await query(
    `SELECT id, "eventId", "verificationId", title, issuer, "recipientName", "issuedAt", "revokedAt"
     FROM "EventCertificate" WHERE "eventId"=$1 AND "userId"=$2`,
    [String(eventId), userId],
  )).rows[0];
  return { certificate: existing, eventTitle: event.title, description: template.description, replayed: true };
}

export async function listMyCertificates(req) {
  const userId = userIdOf(req);
  if (userId == null || userId <= 0) throw httpError(401, 'Sign in to view certificates');
  const result = await query(
    `SELECT c.id, c."eventId", c."verificationId", c.title, c.issuer, c."recipientName", c."issuedAt",
       c."revokedAt", e.title AS "eventTitle"
     FROM "EventCertificate" c JOIN "Event" e ON e.id::text=c."eventId"
     WHERE c."userId"=$1 ORDER BY c."issuedAt" DESC`,
    [userId],
  );
  return { certificates: result.rows || [] };
}

export async function verifyCertificate(verificationId) {
  const result = await query(
    `SELECT c."verificationId", c.title, c.issuer, c."recipientName", c."issuedAt", c."revokedAt",
       c."revocationReason", e.title AS "eventTitle"
     FROM "EventCertificate" c JOIN "Event" e ON e.id::text=c."eventId"
     WHERE c."verificationId"=$1 LIMIT 1`,
    [String(verificationId)],
  );
  const certificate = result.rows[0];
  if (!certificate) return { valid: false, status: 'not_found' };
  return {
    valid: !certificate.revokedAt,
    status: certificate.revokedAt ? 'revoked' : 'valid',
    certificate,
  };
}

export async function revokeCertificate(req, eventId, certificateId, reason) {
  await assertManager(req, eventId);
  const revocationReason = bounded(reason, 'Revocation reason', 500, true);
  const result = await query(
    `UPDATE "EventCertificate" SET "revokedAt"=COALESCE("revokedAt",NOW()), "revocationReason"=$3
     WHERE id=$1 AND "eventId"=$2
     RETURNING id, "verificationId", "revokedAt"`,
    [String(certificateId), String(eventId), revocationReason],
  );
  if (!result.rows[0]) throw httpError(404, 'Certificate not found');
  return { certificate: result.rows[0] };
}
