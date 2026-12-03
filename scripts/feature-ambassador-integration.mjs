import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, transaction, disconnectDb } from '../src/shared/config/db.js';
import { createCampaign, invitePromoter, settlePromoterForOrder } from '../src/modules/gatewav2/organizer.js';

const rollback = new Error('ROLLBACK_TEST');

try {
  await transaction(async () => {
    const ticket = (await query(
      `SELECT t.id, t."eventId"
       FROM "TicketType" t
       JOIN "Event" e ON e.id::text = t."eventId"::text
       LIMIT 1`,
    )).rows[0];
    assert.ok(ticket, 'Ambassador integration needs one event ticket type');

    const manager = { userId: 0, userRole: 'superadmin' };
    const campaign = await createCampaign(manager, String(ticket.eventId), {
      name: 'Budget cap integration',
      commissionType: 'percent',
      commissionValue: 10,
      budgetAmount: 150,
      endsAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      eligibleTicketTypeIds: [String(ticket.id)],
    });
    const promoter = await invitePromoter(manager, campaign.id, { userId: 2 });
    const orderIds = [randomUUID(), randomUUID()];
    for (const orderId of orderIds) {
      await query(
        `INSERT INTO "Order" (id, "eventId", "fullName", email, "totalAmount", status)
         VALUES ($1, $2, 'Ambassador Test', $3, 1000, 'paid')`,
        [orderId, String(ticket.eventId), `${orderId}@example.invalid`],
      );
      await query(
        `INSERT INTO "OrderItem" (id, "orderId", "ticketTypeId", quantity, price)
         VALUES ($1, $2, $3, 1, 1000)`,
        [randomUUID(), orderId, String(ticket.id)],
      );
      await query(
        `INSERT INTO "CheckoutAttribution"
          ("orderId", "shareCode", policy_version, acquired_at, acquisition_source, checkout_channel)
         VALUES ($1, $2, 'last-eligible-nondirect-v1', NOW(), 'promoter', 'web')`,
        [orderId, promoter.shareCode],
      );
    }

    for (const id of orderIds) {
      await settlePromoterForOrder({ id, eventId: String(ticket.eventId), totalAmount: 1000, status: 'paid' });
    }
    await settlePromoterForOrder({ id: orderIds[0], eventId: String(ticket.eventId), totalAmount: 1000, status: 'paid' });

    const spent = await query(
      `SELECT "budgetAmount", "budgetSpent" FROM "PromoterCampaign" WHERE id = $1`,
      [campaign.id],
    );
    const conversions = await query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM("commissionAmount"), 0)::int AS commission
       FROM "PromoterConversion" WHERE "campaignId" = $1`,
      [campaign.id],
    );
    assert.equal(Number(spent.rows[0].budgetAmount), 150);
    assert.equal(Number(spent.rows[0].budgetSpent), 150);
    assert.equal(Number(conversions.rows[0].count), 2);
    assert.equal(Number(conversions.rows[0].commission), 150);
    console.log('PASS: ticket eligibility, commission budget cap and settlement idempotency.');
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log('All Ambassador fixtures rolled back.');
} finally {
  await disconnectDb();
}
