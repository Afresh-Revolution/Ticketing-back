import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { query, transaction, disconnectDb, createId } from '../src/shared/config/db.js';
import { config } from '../src/shared/config/env.js';
import router from '../src/modules/gatewav2/growthOperations.js';
import { rememberCheckout } from '../src/modules/gatewav2/organizer.js';

const rollback = new Error('ROLLBACK_TEST');

async function invoke(path, method, req) {
  const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method])?.route;
  assert.ok(route, `Route not found: ${method} ${path}`);
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await route.stack.at(-1).handle(req, res);
  return res;
}

try {
  await transaction(async () => {
    const ticket = (await query(
      `SELECT t."eventId"
       FROM "TicketType" t
       JOIN "Event" e ON e.id::text = t."eventId"::text
       LIMIT 1`,
    )).rows[0];
    assert.ok(ticket, 'Amplify integration needs an event');
    const campaignId = createId();
    const orderId = createId();
    await query(
      `INSERT INTO managed_campaigns
        (id,event_id,owner_id,objective,city,category,placement,starts_at,ends_at,budget_minor,status)
       VALUES($1,$2,'test-owner','tickets','Lagos','music','web_discovery',now()-interval '1 minute',now()+interval '1 hour',100000,'active')`,
      [campaignId, String(ticket.eventId)],
    );
    await query(
      `INSERT INTO "Order" (id,"eventId","fullName",email,"totalAmount",status)
       VALUES($1,$2,'Amplify Test',$3,1000,'pending')`,
      [orderId, String(ticket.eventId), `${orderId}@example.invalid`],
    );
    const attributionToken = jwt.sign({
      source: 'sponsored',
      campaignId,
      eventId: String(ticket.eventId),
      acquiredAt: new Date().toISOString(),
    }, config.jwtSecret, { expiresIn: '7d', audience: 'gatewav-attribution' });
    await rememberCheckout(orderId, { attributionToken });
    await rememberCheckout(orderId, { attributionToken });

    const starts = await query(
      `SELECT count(*)::int AS count FROM campaign_metric_events
       WHERE campaign_id=$1 AND kind='checkout_start'`,
      [campaignId],
    );
    assert.equal(starts.rows[0].count, 1, 'Checkout-start attribution must be idempotent');
    const publicMetric = await invoke('/campaigns/:id/metrics', 'post', {
      params: { id: campaignId },
      body: { kind: 'checkout_start', sessionId: crypto.randomUUID() },
    });
    assert.equal(publicMetric.statusCode, 400, 'Only the server may record checkout starts');
    console.log('PASS: checkout starts are server-recorded once and cannot be client-forged.');
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log('All Amplify fixtures rolled back.');
} finally {
  await disconnectDb();
}
