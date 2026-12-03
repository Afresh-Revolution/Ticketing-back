import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, transaction, disconnectDb } from '../src/shared/config/db.js';
import router from '../src/modules/gatewav2/routes.js';

const rollback = new Error('ROLLBACK_TEST');
async function invoke(path, method, req) {
  const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method])?.route;
  assert.ok(route, `Route not found: ${method} ${path}`);
  let finish;
  const completed = new Promise((resolve) => { finish = resolve; });
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; finish(); return this; },
  };
  await route.stack.at(-1).handle(req, res, (error) => { throw error; });
  let timer;
  await Promise.race([
    completed,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Circle offer route timed out: ${method} ${path}`)), 10000);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
  return res;
}

try {
  process.env.CIRCLES_FUNDED_OFFERS_ENABLED = 'true';
  await transaction(async () => {
    const ticket = (await query(
      `SELECT t.id, t."eventId" FROM "TicketType" t JOIN "Event" e ON e.id::text=t."eventId"::text LIMIT 1`,
    )).rows[0];
    assert.ok(ticket, 'Circle offer integration needs one ticket category');
    const owner = { id: 1 };
    const member = { id: 2 };
    const otherMember = { id: 3 };
    const circleId = randomUUID();
    await query(
      `INSERT INTO "Circle" (id, "eventId", name, "ownerUserId", visibility)
       VALUES ($1,$2,'Group offer integration',$3,'invite_only')`,
      [circleId, String(ticket.eventId), owner.id],
    );
    for (const user of [owner, member, otherMember]) {
      await query(
        `INSERT INTO "CircleMembership" (id, "circleId", "userId", role, status, "adultConfirmed")
         VALUES ($1,$2,$3,$4,'active',TRUE)`,
        [randomUUID(), circleId, user.id, user.id === owner.id ? 'owner' : 'member'],
      );
    }
    const manager = { userId: owner.id, userRole: 'superadmin', params: { id: circleId } };
    process.env.CIRCLES_FUNDED_OFFERS_ENABLED = 'false';
    const disabled = await invoke('/circles/:id/group-offers', 'get', manager);
    assert.equal(disabled.statusCode, 404);
    process.env.CIRCLES_FUNDED_OFFERS_ENABLED = 'true';
    const unauthorized = await invoke('/circles/:id/group-offers', 'post', {
      userId: member.id, userRole: 'user', params: { id: circleId }, body: {},
    });
    assert.equal(unauthorized.statusCode, 403);
    const created = await invoke('/circles/:id/group-offers', 'post', {
      ...manager,
      body: {
        ticketTypeId: ticket.id,
        minimumGroupSize: 2,
        maximumGroupSize: 2,
        availableSlots: 2,
        discountType: 'percentage',
        discountValue: 10,
        fundingSource: 'organizer_funded',
        refundPolicy: 'Unpaid reservations may be cancelled before the deadline.',
        closesAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      },
    });
    assert.equal(created.statusCode, 201, JSON.stringify(created.body));
    const offerId = created.body.id;
    const ownerParams = { ...manager, params: { id: circleId, offerId } };
    const first = await invoke('/circles/:id/group-offers/:offerId/join', 'post', ownerParams);
    assert.equal(first.body.joinedCount, 1);
    await invoke('/circles/:id/group-offers/:offerId/join', 'post', ownerParams);
    const memberJoin = await invoke('/circles/:id/group-offers/:offerId/join', 'post', {
      userId: member.id, params: { id: circleId, offerId },
    });
    assert.equal(memberJoin.body.joinedCount, 2);
    assert.equal(memberJoin.body.status, 'ready_for_purchase');
    const full = await invoke('/circles/:id/group-offers/:offerId/join', 'post', {
      userId: otherMember.id, params: { id: circleId, offerId },
    });
    assert.equal(full.statusCode, 409);
    const left = await invoke('/circles/:id/group-offers/:offerId/leave', 'post', ownerParams);
    assert.equal(left.body.joinedCount, 1);
    assert.equal(left.body.status, 'open');
    const cancelled = await invoke('/circles/:id/group-offers/:offerId/cancel', 'post', ownerParams);
    assert.equal(cancelled.body.status, 'cancelled');
    const hidden = await invoke('/circles/:id/group-offers', 'get', {
      userId: owner.id, params: { id: circleId },
    });
    assert.equal(hidden.body.offers[0].status, 'cancelled');
    console.log('PASS: manager offer setup, idempotent joins, capacity, readiness, leave and cancellation.');
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log('All Circle offer fixtures rolled back; no payment was initiated.');
} finally {
  await disconnectDb();
}
