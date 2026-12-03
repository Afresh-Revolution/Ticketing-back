import assert from 'node:assert/strict';
import { query, transaction, disconnectDb } from '../src/shared/config/db.js';
import { organizerEventSummary } from '../src/modules/wavi/waviRoutes.js';

try {
  await transaction(async () => {
    const event = (await query(
      `SELECT t."eventId"
       FROM "TicketType" t
       JOIN "Event" e ON e.id::text = t."eventId"::text
       LIMIT 1`,
    )).rows[0];
    assert.ok(event, 'WAVI organizer integration needs an event with ticket inventory');
    const summary = await organizerEventSummary(
      { userId: 0, userRole: 'superadmin' },
      String(event.eventId),
    );
    assert.equal(summary.event.id, String(event.eventId));
    assert.ok(summary.metrics.ticketTypes >= 1);
    for (const value of Object.values(summary.metrics)) {
      assert.equal(Number.isFinite(value), true);
      assert.ok(value >= 0);
    }
    await assert.rejects(
      organizerEventSummary({ userId: 2147483000, userRole: 'user' }, String(event.eventId)),
      (error) => error.statusCode === 403,
    );
    assert.equal(typeof summary.asOf, 'string');
    console.log('PASS: WAVI summary reads real aggregate metrics and rejects non-managers.');
  });
} finally {
  await disconnectDb();
}
