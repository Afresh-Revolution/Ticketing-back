import { query, transaction, createId } from '../../shared/config/db.js';
import { confirmOrder, loadPaymentOrder, lockEvent } from '../orders/payments.js';
import { minorUnits } from '../orders/paymentRules.js';

// Keep the same inventory locks and fulfillment path as checkout and finance.
export async function overrideManagedSale(orderId, status, actorId) {
  return transaction(async () => {
    const original = await loadPaymentOrder(orderId);
    await lockEvent(original.eventId);
    const order = await loadPaymentOrder(orderId, true);
    if (order.status === status) return order;
    if (status === 'paid') {
      const credited = Number((await query(`SELECT COALESCE(SUM(amount_minor -
        COALESCE((to_jsonb(p)->>'processing_fee_minor')::bigint,0)),0) AS amount
        FROM payment_attempts p WHERE order_id=$1 AND status='success'`, [orderId])).rows[0].amount);
      const remainder = Math.max(0, minorUnits(order.totalAmount) - credited);
      if (remainder) {
        const id = createId();
        await query(`INSERT INTO payment_attempts(id,order_id,reference,provider,amount_minor,status,confirmed_at,metadata)
          VALUES($1,$2,$3,'manual',$4,'success',now(),$5::jsonb)`,
        [id, orderId, `admin_${id}`, remainder, JSON.stringify({ source: 'superadmin_sales', actorId: String(actorId) })]);
      }
      await query('UPDATE "Order" SET paid_minor=$2 WHERE id=$1', [orderId, minorUnits(order.totalAmount)]);
      await confirmOrder(orderId);
      await query(`UPDATE ticket_delivery_jobs SET status='queued', next_attempt_at=now(), last_error=NULL
        WHERE order_id=$1 AND status IN ('cancelled','failed')`, [orderId]);
    } else {
      await query(`UPDATE "Order" SET status=$2, hold_expires_at=NULL, "updatedAt"=now() WHERE id=$1`, [orderId, status]);
      await query(`UPDATE ticket_delivery_jobs SET status='cancelled' WHERE order_id=$1 AND status<>'sent'`, [orderId]);
      if (order.status === 'paid' && order.couponId) {
        await query('UPDATE "Coupon" SET "usedCount"=GREATEST(0,"usedCount"-1) WHERE id=$1', [order.couponId]);
      }
    }
    await query(`INSERT INTO payment_review_history(id,order_id,actor_id,decision,reason)
      VALUES($1,$2,$3,$4,$5)`, [createId(), orderId, String(actorId), status,
      `Superadmin sales status override: ${order.status} -> ${status}`]);
    return loadPaymentOrder(orderId);
  });
}

export async function deleteOnlineSale(orderId) {
  return transaction(async () => {
    const original = await loadPaymentOrder(orderId);
    if (!original) return null;
    await lockEvent(original.eventId);
    await loadPaymentOrder(orderId, true);
    // Optional modules can be absent on older installations. Savepoints ensure
    // an absent table does not abort the transaction or hide other DB errors.
    const dependents = [
      ['payment_resolutions', 'order_id'], ['payment_review_history', 'order_id'],
      ['ticket_delivery_jobs', 'order_id'], ['admission_entitlements', 'order_id'],
      ['campaign_order_attribution', 'order_id'], ['payment_attempts', 'order_id'],
      ['ScanLog', 'orderId'], ['OrderItem', 'orderId'],
    ];
    for (const [table, column] of dependents) {
      await query('SAVEPOINT delete_dependent');
      try {
        await query(`DELETE FROM "${table}" WHERE "${column}"::text=$1`, [orderId]);
      } catch (error) {
        await query('ROLLBACK TO SAVEPOINT delete_dependent');
        if (error.code !== '42P01') throw error;
      }
      await query('RELEASE SAVEPOINT delete_dependent');
    }
    return (await query('DELETE FROM "Order" WHERE id::text=$1 RETURNING id', [orderId])).rows[0];
  });
}
