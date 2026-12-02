import assert from 'node:assert/strict';
import { query, transaction, disconnectDb, createId } from '../src/shared/config/db.js';
import { createOrder } from '../src/modules/orders/orders.controller.js';
import { updateSaleStatus, deleteSale, getDashboard, getMe } from '../src/modules/admin/admin.controller.js';
import { loadPaymentOrder } from '../src/modules/orders/payments.js';

const rollback = new Error('ROLLBACK_TEST');
async function call(handler, req) {
  let status = 200, body;
  await handler(req, { status(n) { status = n; return this; }, json(value) { body = value; return this; } });
  return { status, body };
}
try {
  await transaction(async () => {
    const event = (await query(`SELECT e.id,tt.id ticket_id FROM "Event" e JOIN "TicketType" tt ON tt."eventId"=e.id WHERE tt.price>0 LIMIT 1`)).rows[0];
    assert.ok(event, 'Requires an event with a priced ticket type');
    await query(`UPDATE "Event" SET date=CURRENT_DATE+30,"startTime"='18:00',"isRecurring"=false,"isPublished"=true,"listingStatus"='published' WHERE id=$1`, [event.id]);
    await query('UPDATE "TicketType" SET quantity=1000000 WHERE id=$1', [event.ticket_id]);
    const created = await call(createOrder, { body: { eventId: event.id, items: [{ ticketTypeId: event.ticket_id, quantity: 2 }], fullName: 'Rollback Test', email: 'rollback@example.invalid' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.id;
    const req = { user: { id: 0, role: 'superadmin' }, userId: 0, userRole: 'superadmin', params: { orderId: id }, body: { status: 'paid' } };
    const owner = (await query('SELECT "createdBy" FROM "Event" WHERE id=$1', [event.id])).rows[0].createdBy;
    if (owner != null && String(owner) !== '0') {
      const denied = await call(updateSaleStatus, { ...req, user: { id: owner, role: 'admin' }, userId: owner, userRole: 'admin' });
      assert.equal(denied.status, 403, 'An ordinary organizer must not gain superadmin override privileges');
    }
    // A partially paid order needs only its outstanding balance credited.
    const partial = Math.max(1, Math.floor(Number(created.body.totalAmount) * 100 / 2));
    await query(`INSERT INTO payment_attempts(id,order_id,reference,provider,amount_minor,status)
      VALUES($1,$2,$3,'manual',$4,'success')`, [createId(), id, createId(), partial]);
    await query('UPDATE "Order" SET paid_minor=$2 WHERE id=$1', [id, partial]);
    let result = await call(updateSaleStatus, req);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal((await loadPaymentOrder(id)).status, 'paid');
    assert.equal((await query('SELECT * FROM admission_entitlements WHERE order_id=$1', [id])).rows.length, 2);
    result = await call(updateSaleStatus, req);
    assert.equal(result.status, 200);
    assert.equal((await query('SELECT * FROM payment_attempts WHERE order_id=$1', [id])).rows.length, 2, 'Repeated taps must not duplicate settlement');
    req.body.status = 'pending';
    assert.equal((await call(updateSaleStatus, req)).status, 200);
    assert.equal((await loadPaymentOrder(id)).status, 'pending');
    req.body.status = 'paid';
    assert.equal((await call(updateSaleStatus, req)).status, 200);
    assert.equal((await query('SELECT * FROM admission_entitlements WHERE order_id=$1', [id])).rows.length, 2);
    assert.equal((await query('SELECT * FROM payment_attempts WHERE order_id=$1', [id])).rows.length, 2);
    assert.equal(Number((await query('SELECT SUM(amount_minor) amount FROM payment_attempts WHERE order_id=$1', [id])).rows[0].amount), Math.round(Number(created.body.totalAmount) * 100));
    await query(`INSERT INTO payment_resolutions(id,order_id,attempt_id,reason) SELECT $2,order_id,id,'test' FROM payment_attempts WHERE order_id=$1 LIMIT 1`, [id, createId()]);
    result = await call(deleteSale, req);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(await loadPaymentOrder(id), undefined);
    for (const table of ['payment_attempts','payment_resolutions','payment_review_history','admission_entitlements','ticket_delivery_jobs']) {
      assert.equal((await query(`SELECT * FROM ${table} WHERE order_id=$1`, [id])).rows.length, 0);
    }
    const dashboard = await call(getDashboard, req);
    assert.equal(dashboard.status, 200);
    assert.ok(dashboard.body.stats.totalEvents > 0, 'Dashboard must return actual database statistics');
    assert.equal((await call(getMe, { user: { id: 7, role: 'user' } })).status, 403);
    console.log('PASS: paid/pending/repaid, idempotency, entitlements, dependent deletion, dashboard and role validation');
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log('All test data rolled back.');
} finally { await disconnectDb(); }
