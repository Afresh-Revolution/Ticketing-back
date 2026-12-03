import assert from 'node:assert/strict';
import { query, transaction, disconnectDb, createId } from '../src/shared/config/db.js';
import { joinTicketWaitlist, leaveTicketWaitlist } from '../src/modules/orders/waitlist.js';

const rollback = new Error('ROLLBACK_TEST');
try {
  await transaction(async () => {
    const event = (await query(`SELECT id FROM "Event" WHERE "isPublished" = TRUE LIMIT 1`)).rows[0];
    const user = (await query(`SELECT id FROM "User" WHERE id ~ '^[1-9][0-9]{0,8}$' LIMIT 1`)).rows[0];
    assert.ok(event && user, 'integration requires a public event and test user');
    const ticketTypeId = createId();
    await query(
      `INSERT INTO "TicketType" (id, "eventId", name, price, quantity)
       VALUES ($1, $2, $3, 1000, 0)`,
      [ticketTypeId, String(event.id), `Waitlist integration ${Date.now()}`],
    );
    const req = { userId: String(user.id) };
    const first = await joinTicketWaitlist(req, ticketTypeId);
    const repeated = await joinTicketWaitlist(req, ticketTypeId);
    assert.equal(first.waitlistId, repeated.waitlistId);
    let rows = (await query(
      `SELECT status FROM "TicketWaitlist" WHERE "ticketTypeId" = $1 AND "userId" = $2`,
      [ticketTypeId, String(user.id)],
    )).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'active');
    assert.deepEqual(await leaveTicketWaitlist(req, ticketTypeId), { joined: false, removed: true });
    rows = (await query(
      `SELECT status FROM "TicketWaitlist" WHERE "ticketTypeId" = $1 AND "userId" = $2`,
      [ticketTypeId, String(user.id)],
    )).rows;
    assert.equal(rows[0].status, 'cancelled');
    throw rollback;
  }).catch((error) => {
    if (error !== rollback) throw error;
  });
  console.log('Ticket waitlist integration passed; fixtures rolled back');
} finally {
  await disconnectDb();
}
