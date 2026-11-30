import { query, transaction } from '../../shared/config/db.js';
import { sendOrderTicket } from './orders.controller.js';
import { settlePromoterForOrder } from '../gatewav2/organizer.js';

let running = false;
export async function runPaymentWorker() {
  if (running) return;
  running=true;
  try {
    await query(`WITH expired AS (
      UPDATE "Order" SET status='refund_review',hold_expires_at=NULL
      WHERE payment_plan='installments' AND status='partially_paid' AND payment_deadline<=now() RETURNING id
    ) INSERT INTO payment_resolutions(id,order_id,reason)
      SELECT gen_random_uuid()::text,id,'installment_deadline_missed' FROM expired`);
    // Commission settlement retries independently of email delivery.
    await transaction(async()=>{
      const pending=(await query(`SELECT order_id FROM ticket_delivery_jobs WHERE settlement_status='queued' AND settlement_next_at<=now() ORDER BY settlement_next_at FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
      if(!pending)return;
      const order=(await query('SELECT * FROM "Order" WHERE id=$1 FOR UPDATE',[pending.order_id])).rows[0];
      await query('SAVEPOINT settle_commission');
      try {
        if(order?.status==='paid')await settlePromoterForOrder(order);
        await query('RELEASE SAVEPOINT settle_commission');
        await query("UPDATE ticket_delivery_jobs SET settlement_status='done',settlement_error=NULL WHERE order_id=$1",[pending.order_id]);
      }catch(error){
        await query('ROLLBACK TO SAVEPOINT settle_commission');
        await query(`UPDATE ticket_delivery_jobs SET settlement_attempts=settlement_attempts+1,settlement_status=CASE WHEN settlement_attempts>=9 THEN 'failed' ELSE 'queued' END,settlement_error=$2,settlement_next_at=now()+interval '5 minutes' WHERE order_id=$1`,[pending.order_id,String(error.message).slice(0,500)]);
      }
    });
    const job=await transaction(async()=>{
      const row=(await query(`SELECT * FROM ticket_delivery_jobs WHERE status IN ('queued','retry')
        AND next_attempt_at<=now() AND (locked_until IS NULL OR locked_until<now())
        ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
      if(row) await query("UPDATE ticket_delivery_jobs SET locked_until=now()+interval '5 minutes' WHERE order_id=$1",[row.order_id]);
      return row;
    });
    if(!job)return;
    try {
      const order=(await query('SELECT * FROM "Order" WHERE id=$1',[job.order_id])).rows[0];
      if(order?.status!=='paid') {
        await query("UPDATE ticket_delivery_jobs SET status='cancelled',locked_until=NULL WHERE order_id=$1",[job.order_id]);return;
      }
      await sendOrderTicket(order,job);
      await query("UPDATE ticket_delivery_jobs SET status='sent',accepted_at=now(),locked_until=NULL,last_error=NULL WHERE order_id=$1",[job.order_id]);
    } catch(error) {
      await query(`UPDATE ticket_delivery_jobs SET attempts=attempts+1,status=CASE WHEN attempts>=9 THEN 'failed' ELSE 'retry' END,
        locked_until=NULL,last_error=$2,next_attempt_at=now()+(LEAST(3600,30*power(2,attempts)) * interval '1 second') WHERE order_id=$1`,[job.order_id,String(error.message).slice(0,500)]);
    }
  } finally {running=false;}
}
export function startPaymentWorker() {
  const tick=()=>runPaymentWorker().catch(error=>console.error('[payment-worker]',error.message));
  tick(); const timer=setInterval(tick,10000);timer.unref();return timer;
}
