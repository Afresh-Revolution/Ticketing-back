import { paymentFee } from './paymentFees.js';
import { eventInterval } from '../gatewav2/discoveryRules.js';
import crypto from 'node:crypto';
import { query, transaction, createId } from '../../shared/config/db.js';
import { config, getManualPaymentDetails } from '../../shared/config/env.js';
import { initializeTransaction, verifyTransaction } from '../../shared/services/paystack.service.js';
import { minorUnits, installmentAmount, validSignature, assertTransaction } from './paymentRules.js';
import { generateTicketCode } from '../../shared/utils/generateTicket.js';

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
export async function loadPaymentOrder(id, lock = false) {
  return (await query(`SELECT * FROM "Order" WHERE id::text = $1 ${lock ? 'FOR UPDATE' : ''}`, [String(id || '')])).rows[0];
}
export function authorizeOrder(req, order) {
  if (!order) throw fail('Order not found', 404);
  const uid = req.userId ?? req.user?.id;
  if (uid != null && order.userId != null && String(uid) === String(order.userId)) return;
  const token = req.body?.orderAccessToken || req.headers['x-order-access-token'];
  if (token && order.access_token_hash && hash(token) === order.access_token_hash) return;
  throw fail('Use the original checkout session or sign in to the account that placed this order', 403);
}
export async function prepareOrder(orderId, input) {
  const accessToken = crypto.randomBytes(32).toString('base64url');
  const plan = input.paymentPlan === 'installments' ? 'installments' : 'full';
  const event = (await query('SELECT *,date::text AS date FROM "Event" WHERE id::text = $1', [String(input.eventId)])).rows[0];
  // Event dates are Nigerian local dates. A missing/invalid start time uses midnight, never a later unsafe deadline.
  const deadline = eventInterval(event).start;
  if (plan === 'installments' && (!Number.isFinite(deadline.getTime()) || deadline <= new Date() || event.isRecurring)) {
    throw fail('Installments require a future, single event occurrence');
  }
  await query(`UPDATE "Order" SET payment_plan=$2, access_token_hash=$3,
    hold_expires_at=now()+interval '30 minutes', payment_deadline=$4, manual_instructions=$5::jsonb WHERE id=$1`,
  [orderId, plan, hash(accessToken), Number.isFinite(deadline.getTime()) ? deadline : null, JSON.stringify(getManualPaymentDetails())]);
  return accessToken;
}

export async function lockEvent(eventId) {
  await query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`inventory:${eventId}`]);
}
export async function assertCapacity(order) {
  const { rows } = await query(`SELECT oi."ticketTypeId", SUM(oi.quantity)::int requested, tt.quantity capacity,
    COALESCE((SELECT SUM(x.quantity) FROM "OrderItem" x JOIN "Order" o ON o.id=x."orderId"
      WHERE x."ticketTypeId"=oi."ticketTypeId" AND o.id<>$1 AND
      (o.status IN ('paid','completed','success','changed','true') OR
       (o.status IN ('pending','partially_paid') AND o.hold_expires_at>now()))),0)::int used
    FROM "OrderItem" oi JOIN "TicketType" tt ON tt.id=oi."ticketTypeId"
    WHERE oi."orderId"=$1 GROUP BY oi."ticketTypeId", tt.quantity`, [order.id]);
  const walkins=(await query(`SELECT "ticketType",SUM(quantity)::int quantity FROM "WalkInSale" WHERE "eventId"=(SELECT "eventId" FROM "Order" WHERE id=$1) AND status='paid' GROUP BY "ticketType"`,[order.id])).rows;
  const names=(await query('SELECT id,name FROM "TicketType" WHERE id::text=ANY($1::text[])',[rows.map(r=>String(r.ticketTypeId))])).rows;
  for(const row of rows){const name=names.find(n=>String(n.id)===String(row.ticketTypeId))?.name;row.used+=walkins.filter(w=>w.ticketType===name).reduce((n,w)=>n+Number(w.quantity),0);}
  if (!rows.length || rows.some(r => r.requested > r.capacity - r.used)) throw fail('Ticket capacity is no longer available', 409);
}
export async function confirmOrder(orderId, reference) {
  const original = await loadPaymentOrder(orderId);
  await lockEvent(original.eventId);
  const order = await loadPaymentOrder(orderId, true);
  if (order.status === 'paid') return order;
  await assertCapacity(order);
  if(Number(order.totalAmount)>0 && Number(order.paid_minor)<minorUnits(order.totalAmount)) {
    // Only legacy confirmations without the new access token may use the legacy verification path.
    if(order.access_token_hash)throw fail('Full verified payment is required before ticket issuance',409);
  }
  const code = generateTicketCode();
  const updated = (await query(`UPDATE "Order" SET status='paid', "ticketCode"=COALESCE("ticketCode",$2),
    paid_minor=round("totalAmount"::numeric*100)::bigint, "updatedAt"=now() WHERE id=$1 RETURNING *`, [orderId, code])).rows[0];
  const items = (await query('SELECT * FROM "OrderItem" WHERE "orderId"=$1', [orderId])).rows;
  for (const item of items) for (let i=0; i<item.quantity; i++) {
    await query(`INSERT INTO admission_entitlements(id,order_id,ticket_type_id,ordinal,token)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(order_id,ticket_type_id,ordinal) DO NOTHING`,
    [createId(), orderId, item.ticketTypeId, i, crypto.randomBytes(32).toString('base64url')]);
  }
  if (order.couponId) await query('UPDATE "Coupon" SET "usedCount"="usedCount"+1 WHERE id=$1', [order.couponId]);
  await query('INSERT INTO ticket_delivery_jobs(order_id) VALUES($1) ON CONFLICT DO NOTHING', [orderId]);
  return updated;
}

export async function recordSuccess(attempt, tx) {
  return transaction(async () => {
    const original = await loadPaymentOrder(attempt.order_id);
    await lockEvent(original.eventId);
    const order = await loadPaymentOrder(attempt.order_id, true);
    const current = (await query('SELECT * FROM payment_attempts WHERE id=$1 FOR UPDATE', [attempt.id])).rows[0];
    if (current.status === 'success') return order;
    const credited = Number(order.paid_minor) + Number(current.amount_minor) - Number(current.processing_fee_minor||0);
    if(!Number.isSafeInteger(credited))throw fail('Payment amount exceeds supported limits');
    await query(`UPDATE payment_attempts SET status='success', provider_transaction_id=$2, confirmed_at=now() WHERE id=$1`,
      [attempt.id, `${attempt.provider}:${tx.id}`]);
    await query('UPDATE "Order" SET processing_fee_paid_minor=processing_fee_paid_minor+$2 WHERE id=$1',[order.id,Number(current.processing_fee_minor||0)]);
    const event=(await query('SELECT "isPublished","listingStatus" FROM "Event" WHERE id=$1',[order.eventId])).rows[0];
    let reason = order.status === 'paid' || credited > minorUnits(order.totalAmount) ? 'excess_payment' : null;
    if(!event?.isPublished||['cancelled','postponed'].includes(event.listingStatus))reason='event_unavailable';
    if (['cancelled','refunded','refund_review','disputed'].includes(order.status)) reason = 'payment_after_closure';
    if (order.payment_plan === 'installments' && order.payment_deadline && new Date(order.payment_deadline) <= new Date()) reason = 'installment_deadline_missed';
    if (!reason) {
      try { await assertCapacity(order); } catch (error) { if (error.statusCode !== 409) throw error; reason = 'capacity_unavailable'; }
    }
    if (reason) {
      await query(`INSERT INTO payment_resolutions(id,order_id,attempt_id,reason) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [createId(),order.id,attempt.id,reason]);
      if (order.status !== 'paid') await query(`UPDATE "Order" SET status='refund_review', paid_minor=$2 WHERE id=$1`, [order.id,credited]);
      return loadPaymentOrder(order.id);
    }
    await query(`UPDATE "Order" SET paid_minor=$2, status='partially_paid',
      hold_expires_at=CASE WHEN payment_plan='installments' THEN payment_deadline ELSE hold_expires_at END WHERE id=$1`, [order.id,credited]);
    if (credited === minorUnits(order.totalAmount)) return confirmOrder(order.id, attempt.reference);
    return loadPaymentOrder(order.id);
  });
}

export function paymentSummary(order) {
  return { id: order.id, status: order.status, paymentPlan: order.payment_plan, totalAmount: Number(order.totalAmount),
    paidAmount: Number(order.paid_minor)/100, remainingAmount: Math.max(0,minorUnits(order.totalAmount)-Number(order.paid_minor))/100,
    deadline: order.payment_deadline, holdExpiresAt: order.hold_expires_at, manualState: order.manual_state, processingFeesPaid:Number(order.processing_fee_paid_minor||0)/100 };
}
export async function initialize(req,res) {
  try {
    const order = await loadPaymentOrder(req.body?.orderId); authorizeOrder(req,order);
    const attempt = await transaction(async () => {
      await lockEvent(order.eventId);
      const fresh = await loadPaymentOrder(order.id,true);
      if (!['pending','partially_paid'].includes(fresh.status)) throw fail('This order cannot accept payments');
      if (fresh.payment_plan === 'installments' && new Date(fresh.payment_deadline) <= new Date()) throw fail('The payment deadline has passed');
      const event=(await query('SELECT "isPublished","listingStatus" FROM "Event" WHERE id=$1',[fresh.eventId])).rows[0];
      if(!event?.isPublished||['cancelled','draft','postponed'].includes(event.listingStatus))throw fail('This event is not on sale');
      await assertCapacity(fresh);
      if(fresh.status==='pending')await query(`UPDATE "Order" SET hold_expires_at=now()+interval '30 minutes' WHERE id=$1`,[fresh.id]);
      const amount = installmentAmount(minorUnits(fresh.totalAmount),Number(fresh.paid_minor),fresh.payment_plan === 'installments' ? Number(req.body.percent || 10) : 100);
      // Reuse an unfinished attempt to make repeated taps safe. Later payments use a new reference.
      const existing = (await query(`SELECT * FROM payment_attempts WHERE order_id=$1 AND provider='paystack' AND status='pending' AND amount_minor-processing_fee_minor=$2 AND fee_policy='ng-percentage-v2' ORDER BY created_at DESC LIMIT 1`,[order.id,amount])).rows[0];
      const quote=existing?{chargeMinor:Number(existing.amount_minor),feeMinor:Number(existing.processing_fee_minor)}:paymentFee(amount);
      if(quote.feeMinor>0&&!Number.isSafeInteger(req.body.expectedChargeMinor))throw fail('Review the processing fee in the latest checkout before paying.',409);
      if(req.body.expectedChargeMinor!=null && Number(req.body.expectedChargeMinor)!==quote.chargeMinor)throw fail('The payment total changed. Refresh the fee breakdown before continuing.',409);
      if (existing) return existing;
      const reference = `gw_${crypto.randomBytes(18).toString('hex')}`;
      return (await query(`INSERT INTO payment_attempts(id,order_id,reference,provider,amount_minor,processing_fee_minor,fee_policy) VALUES($1,$2,$3,'paystack',$4,$5,'ng-percentage-v2') RETURNING *`,[createId(),order.id,reference,quote.chargeMinor,quote.feeMinor])).rows[0];
    });
    let url = attempt.authorization_url;
    if (!url) {
      const callbackUrl = req.body.callbackUrl;
      if (callbackUrl) {
        const u = new URL(callbackUrl);
        const allowed = u.origin === new URL(config.frontendBaseUrl).origin || ['gatewav:','exp:','exps:'].includes(u.protocol);
        if (!allowed) throw fail('Invalid payment return URL');
      }
      const result = await initializeTransaction({email:order.email,amountKobo:Number(attempt.amount_minor),reference:attempt.reference,callbackUrl,metadata:{orderId:order.id,attemptId:attempt.id}});
      url = result.authorization_url;
      if (!url || new URL(url).protocol !== 'https:') throw fail('Payment provider returned an invalid checkout URL',502);
      await query('UPDATE payment_attempts SET authorization_url=$2 WHERE id=$1',[attempt.id,url]);
    }
    res.json({authorizationUrl:url,reference:attempt.reference,amount:Number(attempt.amount_minor)/100,processingFee:Number(attempt.processing_fee_minor||0)/100,principalAmount:(Number(attempt.amount_minor)-Number(attempt.processing_fee_minor||0))/100});
  } catch(e) { res.status(e.statusCode || 500).json({error:e.message}); }
}
export async function verify(req,res) {
  try {
    const reference = String(req.body?.reference || '');
    const attempt = (await query('SELECT * FROM payment_attempts WHERE reference=$1',[reference])).rows[0];
    if (!attempt) throw fail('Payment attempt not found',404);
    if (req.body.orderId && String(req.body.orderId)!==attempt.order_id) throw fail('Payment reference belongs to a different order',409);
    const tx = await verifyTransaction(reference);
    assertTransaction(tx,attempt,config.paystackSecretKey);
    const order = await recordSuccess(attempt,tx);
    res.json({...paymentSummary(order),orderId:order.id,reference});
  } catch(e) { res.status(e.statusCode || 400).json({error:e.message}); }
}
export async function webhook(req,res) {
  if (!validSignature(req.body,req.headers['x-paystack-signature'],config.paystackSecretKey)) return res.status(401).json({error:'Invalid signature'});
  try {
    const body = JSON.parse(req.body.toString('utf8'));
    if (body.event !== 'charge.success') return res.json({received:true});
    const attempt = (await query('SELECT * FROM payment_attempts WHERE reference=$1',[String(body.data?.reference || '')])).rows[0];
    if (!attempt) {
      const { paystackWebhook } = await import('./orders.controller.js');
      return paystackWebhook(req,res);
    }
    const tx = await verifyTransaction(attempt.reference);
    assertTransaction(tx,attempt,config.paystackSecretKey);
    await recordSuccess(attempt,tx);
    res.json({received:true});
  } catch(e) { console.error('[payments] webhook',e.message); res.status(503).json({error:'Payment reconciliation will be retried'}); }
}
export async function summary(req,res) {
  try { const order=await loadPaymentOrder(req.params.id);authorizeOrder(req,order);res.json(paymentSummary(order)); }
  catch(e) {res.status(e.statusCode||500).json({error:e.message});}
}
export async function myPlans(req,res) {
  try {
    const rows=(await query(`SELECT o.*,e.title FROM "Order" o JOIN "Event" e ON e.id=o."eventId" WHERE o."userId"::text=$1 AND o.payment_plan='installments' ORDER BY o."createdAt" DESC`,[String(req.userId)])).rows;
    res.json(rows.map(o=>({...paymentSummary(o),eventTitle:o.title})));
  } catch(e) {res.status(500).json({error:'Could not load payment plans'});}
}
