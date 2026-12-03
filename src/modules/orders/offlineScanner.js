import { createPrivateKey, createHash, sign } from 'node:crypto';
import { query } from '../../shared/config/db.js';
import { assertCheckin, httpError } from '../gatewav2/access.js';
import { verifyAdmission } from './admissions.js';

function signingKey() {
  const configured = process.env.OFFLINE_TICKET_SIGNING_PRIVATE_KEY;
  if (!configured) throw httpError(503, 'Offline ticket snapshots are not configured');
  return createPrivateKey(configured.replace(/\\n/g, '\n'));
}

export function signOfflineSnapshot(payload, privateKey = signingKey()) {
  const serialized = JSON.stringify(payload);
  return {
    payload,
    signature: sign(null, Buffer.from(serialized), privateKey).toString('base64'),
  };
}

export async function createOfflineSnapshot(req, eventId, now = new Date()) {
  await assertCheckin(req, eventId);
  const key = signingKey();
  const event = (await query(
    `SELECT e.id, e.title, e.date, e.timezone, e."listingStatus", e."isPublished"
     FROM "Event" e WHERE e.id::text = $1 AND e."isPublished" = TRUE
     LIMIT 1`,
    [String(eventId)],
  )).rows[0];
  if (!event || ['draft', 'unpublished', 'cancelled'].includes(String(event.listingStatus))) {
    throw httpError(404, 'Event not found');
  }
  const tickets = (await query(
    `WITH ticket_totals AS (
       SELECT o.id AS "orderId", o."ticketCode" AS code, o."fullName" AS "attendeeName",
         SUM(oi.quantity) FILTER (WHERE COALESCE(tt."deliveryMode", 'in_person') <> 'online')::int AS "totalQuantity"
       FROM "Order" o
       JOIN "OrderItem" oi ON oi."orderId" = o.id
       JOIN "TicketType" tt ON tt.id = oi."ticketTypeId"
       WHERE o."eventId"::text = $1
         AND o.status = 'paid'
         AND o."ticketCode" IS NOT NULL
       GROUP BY o.id, o."ticketCode", o."fullName"
     ), scan_totals AS (
       SELECT "orderId", COUNT(*)::int AS count
       FROM "ScanLog" GROUP BY "orderId"
     )
     SELECT t."orderId", t.code, t."attendeeName", t."totalQuantity",
       COALESCE(s.count, 0)::int AS "scannedCount",
       GREATEST(0, t."totalQuantity" - COALESCE(s.count, 0))::int AS "remainingQuantity"
     FROM ticket_totals t LEFT JOIN scan_totals s ON s."orderId" = t."orderId"
     WHERE GREATEST(0, t."totalQuantity" - COALESCE(s.count, 0)) > 0
     ORDER BY t."orderId"
     LIMIT 10001`,
    [String(eventId)],
  )).rows;
  const generatedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const truncated = tickets.length > 10000;
  return signOfflineSnapshot({
    version: 1,
    eventId: String(event.id),
    eventTitle: event.title,
    timezone: event.timezone || 'Africa/Lagos',
    generatedAt,
    expiresAt,
    truncated,
    tickets: tickets.slice(0, 10000).filter((ticket) => ticket.code && Number(ticket.remainingQuantity) > 0),
  }, key);
}

export async function synchronizeOfflineScans(req, eventId, body = {}) {
  await assertCheckin(req, eventId);
  const deviceId = String(body.deviceId || '').trim();
  const scans = body.scans;
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(deviceId) || !Array.isArray(scans) || scans.length > 100) {
    throw httpError(400, 'A valid device ID and at most 100 scan records are required');
  }
  const results = [];
  for (const scan of scans) {
    const scanId = String(scan?.scanId || '');
    const code = String(scan?.code || '').trim();
    const scannedAtValue = scan?.scannedAt;
    const scannedAt = new Date(scannedAtValue);
    const codeHash = createHash('sha256').update(code).digest('hex');
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(scanId) || !code || code.length > 200
      || typeof scannedAtValue !== 'string' || !Number.isFinite(scannedAt.getTime())
      || scannedAt.getTime() > Date.now() + 10 * 60 * 1000) {
      results.push({ scanId, status: 'conflict', message: 'Invalid offline scan record' });
      continue;
    }

    const inserted = (await query(
      `INSERT INTO offline_scan_syncs (scan_id, event_id, device_id, code_hash, scanned_at, status)
       VALUES ($1, $2, $3, $4, $5, 'processing')
       ON CONFLICT (scan_id) DO NOTHING
       RETURNING scan_id`,
      [scanId, String(eventId), deviceId, codeHash, scannedAt.toISOString()],
    )).rows[0];
    if (!inserted) {
      const prior = (await query(
        `SELECT event_id, device_id, code_hash, scanned_at, status, result, created_at FROM offline_scan_syncs WHERE scan_id = $1`,
        [scanId],
      )).rows[0];
      if (prior.event_id !== String(eventId) || prior.device_id !== deviceId || prior.code_hash !== codeHash
        || new Date(prior.scanned_at).getTime() !== scannedAt.getTime()) {
        throw httpError(409, 'Offline scan identifier was reused with different data');
      }
      if (prior.status === 'processing') {
        const logged = (await query(
          `SELECT sl."orderId" FROM "ScanLog" sl WHERE sl."offlineScanId" = $1`,
          [scanId],
        )).rows[0];
        if (logged) {
          const recovered = { valid: true, reason: 'valid', message: 'Admission confirmed during an earlier synchronization attempt' };
          await query(
            `UPDATE offline_scan_syncs SET status = 'accepted', result = $2::jsonb, synced_at = NOW()
             WHERE scan_id = $1 AND status = 'processing'`,
            [scanId, JSON.stringify(recovered)],
          );
          results.push({ scanId, status: 'accepted', result: recovered });
          continue;
        }
        if (Date.now() - new Date(prior.created_at).getTime() < 2 * 60 * 1000) {
          results.push({ scanId, status: 'processing', message: 'Scan synchronization is still processing' });
          continue;
        }
        const reclaimed = (await query(
          `UPDATE offline_scan_syncs SET created_at = NOW()
           WHERE scan_id = $1 AND status = 'processing'
             AND created_at < NOW() - INTERVAL '2 minutes'
           RETURNING scan_id`,
          [scanId],
        )).rows[0];
        if (!reclaimed) {
          results.push({ scanId, status: 'processing', message: 'Scan synchronization is still processing' });
          continue;
        }
        let recoveredResult;
        const recoveredResponse = {
          status(codeValue) { this.statusCode = codeValue; return this; },
          json(value) { recoveredResult = value; return this; },
        };
        await verifyAdmission(
          { ...req, body: { code, expectedEventId: String(eventId), offlineScanId: scanId } },
          recoveredResponse,
        );
        const recoveredStatus = recoveredResult?.valid ? 'accepted' : 'conflict';
        await query(
          `UPDATE offline_scan_syncs SET status = $2, result = $3::jsonb, synced_at = NOW()
           WHERE scan_id = $1`,
          [scanId, recoveredStatus, JSON.stringify(recoveredResult || { valid: false, message: 'No scan result was returned' })],
        );
        results.push({ scanId, status: recoveredStatus, result: recoveredResult });
        continue;
      }
      results.push(prior.status === 'processing'
        ? { scanId, status: 'processing', message: 'Scan synchronization is still processing' }
        : { scanId, status: prior.status, result: prior.result });
      continue;
    }

    let result;
    let status = 'conflict';
    const response = {
      statusCode: 200,
      status(codeValue) { this.statusCode = codeValue; return this; },
      json(value) { result = value; return this; },
    };
    await verifyAdmission(
      { ...req, body: { code, expectedEventId: String(eventId), offlineScanId: scanId } },
      response,
    );
    if (result?.valid) status = 'accepted';
    await query(
      `UPDATE offline_scan_syncs SET status = $2, result = $3::jsonb, synced_at = NOW()
       WHERE scan_id = $1`,
      [scanId, status, JSON.stringify(result || { valid: false, message: 'No scan result was returned' })],
    );
    results.push({ scanId, status, result });
  }
  return { results };
}
