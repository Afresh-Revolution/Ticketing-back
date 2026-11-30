import { Router } from 'express';
import { optionalAuth, requireAuth, requireSuperAdmin } from '../../middleware/auth.js';
import { query, transaction, createId } from '../../shared/config/db.js';
import { loadPaymentOrder, authorizeOrder, recordSuccess, paymentSummary, lockEvent } from './payments.js';
import { minorUnits } from './paymentRules.js';
const router=Router();
const route=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){res.status(e.statusCode||400).json({error:e.message});}};
router.post('/:id/manual-evidence',optionalAuth,route(async(req,res)=>{
 const order=await loadPaymentOrder(req.params.id);authorizeOrder(req,order);
 if(!['pending','partially_paid'].includes(order.status))throw new Error('This order cannot accept payment evidence');
 const {transferReference,amount,paymentDate,payerName}=req.body||{};
 if(typeof transferReference!=='string'||transferReference.trim().length<4||transferReference.length>120||
    !Number.isFinite(Date.parse(paymentDate))||Date.parse(paymentDate)>Date.now()||typeof payerName!=='string'||!payerName.trim())throw new Error('Provide the bank transfer reference, payment date and payer name');
 if(minorUnits(amount)<=0)throw new Error('Enter the amount transferred');
 await transaction(async()=>{
  await query(`UPDATE "Order" SET manual_state='proof_submitted', manual_evidence=$2::jsonb WHERE id=$1`,[order.id,JSON.stringify({transferReference:transferReference.trim(),amountMinor:minorUnits(amount),paymentDate,payerName:payerName.slice(0,200),submittedAt:new Date().toISOString()})]);
  await query(`INSERT INTO payment_review_history(id,order_id,actor_id,decision,reason) VALUES($1,$2,$3,'proof_submitted','Buyer submitted transfer details; funds not yet verified')`,[createId(),order.id,String(req.userId??'guest')]);
 });
 res.json({status:'proof_submitted',message:'Awaiting verification against bank records. This is not a confirmed ticket.'});
}));
router.get('/finance/reviews',requireAuth,requireSuperAdmin,route(async(req,res)=>{
 const page=Math.max(1,Math.trunc(Number(req.query.page)||1));
 const result=await query(`SELECT o.id,o."eventId",e.title,o."totalAmount",o.paid_minor,o.status,o.manual_state,o.manual_evidence,o.manual_instructions,o.hold_expires_at,o."createdAt"
 FROM "Order" o JOIN "Event" e ON e.id=o."eventId" WHERE o.manual_state IS NOT NULL ORDER BY o."createdAt" DESC LIMIT 50 OFFSET $1`,[(page-1)*50]);
 res.json({orders:result.rows,page});
}));
router.post('/:id/manual-review',requireAuth,requireSuperAdmin,route(async(req,res)=>{
 const {decision,reason,settlementReference,currency,amount,bankVerified}=req.body||{};
 if(!['approve','reject','clarification_required','under_review'].includes(decision)||typeof reason!=='string'||reason.trim().length<5)throw new Error('Choose a decision and give a review reason');
 const updated=await transaction(async()=>{
  const original=await loadPaymentOrder(req.params.id);if(!original)throw new Error('Order not found');
  await lockEvent(original.eventId);const order=await loadPaymentOrder(original.id,true);
  if(order.manual_state==='approved')throw new Error('This payment has already been reviewed');
  if(!order.manual_evidence)throw new Error('No transfer evidence has been submitted');
  if(decision==='approve'){
   if(bankVerified!==true||currency!=='NGN'||typeof settlementReference!=='string'||settlementReference.trim().length<5)throw new Error('Confirm actual receipt against bank records and enter the unique settlement reference');
   const amountMinor=minorUnits(amount);const expected=minorUnits(order.totalAmount)-Number(order.paid_minor);
   if(amountMinor!==expected)throw new Error('Amount mismatch: send underpayments or overpayments to support reconciliation');
   await query(`INSERT INTO payment_review_history(id,order_id,actor_id,decision,reason,settlement_reference,amount_minor) VALUES($1,$2,$3,$4,$5,$6,$7)`,[createId(),order.id,String(req.userId),decision,reason.slice(0,2000),settlementReference.trim().toUpperCase(),amountMinor]);
   const attempt=(await query(`INSERT INTO payment_attempts(id,order_id,reference,provider,amount_minor) VALUES($1,$2,$3,'manual',$4) RETURNING *`,[createId(),order.id,`manual_${createId()}`,amountMinor])).rows[0];
   await recordSuccess(attempt,{id:settlementReference.trim().toUpperCase()});
  }else{
   await query(`INSERT INTO payment_review_history(id,order_id,actor_id,decision,reason) VALUES($1,$2,$3,$4,$5)`,[createId(),order.id,String(req.userId),decision,reason.slice(0,2000)]);
  }
  await query('UPDATE "Order" SET manual_state=$2 WHERE id=$1',[order.id,decision==='approve'?'approved':decision==='reject'?'rejected':decision]);
  return loadPaymentOrder(order.id);
 });
 res.json(paymentSummary(updated));
}));
router.get('/:id/review-history',requireAuth,requireSuperAdmin,route(async(req,res)=>{
 res.json((await query('SELECT * FROM payment_review_history WHERE order_id=$1 ORDER BY created_at',[req.params.id])).rows);
}));
router.post('/:id/resend-ticket',optionalAuth,route(async(req,res)=>{
 const order=await loadPaymentOrder(req.params.id);authorizeOrder(req,order);
 if(order.status!=='paid')throw new Error('Only confirmed tickets can be resent');
 await query(`INSERT INTO ticket_delivery_jobs(order_id) VALUES($1) ON CONFLICT(order_id) DO UPDATE SET status='queued',attempts=0,next_attempt_at=now(),locked_until=NULL,delivery_generation=ticket_delivery_jobs.delivery_generation+1,delivery_payload=NULL
 WHERE ticket_delivery_jobs.status IN ('sent','failed') AND (ticket_delivery_jobs.locked_until IS NULL OR ticket_delivery_jobs.locked_until<now()) AND (ticket_delivery_jobs.accepted_at IS NULL OR ticket_delivery_jobs.accepted_at<now()-interval '5 minutes')`,[order.id]);
 res.json({message:'Ticket delivery queued to the confirmed buyer email; ticket identity is unchanged.'});
}));
router.get('/finance/health',requireAuth,requireSuperAdmin,route(async(req,res)=>{
 const deliveries=await query('SELECT status,count(*)::int count FROM ticket_delivery_jobs GROUP BY status');
 const resolutions=await query("SELECT * FROM payment_resolutions WHERE status='open' ORDER BY created_at DESC LIMIT 100");
 res.json({deliveries:deliveries.rows,resolutions:resolutions.rows});
}));

router.get('/finance/refunds',requireAuth,requireSuperAdmin,route(async(req,res)=>{
 const rows=(await query(`SELECT o.id,o.email,o."fullName",e.title,o.paid_minor,o.status,
  (SELECT COALESCE(SUM(amount_minor),0) FROM payment_attempts WHERE order_id=o.id AND status='success') AS received_minor,
  (SELECT jsonb_agg(jsonb_build_object('id',r.id,'reason',r.reason,'createdAt',r.created_at)) FROM payment_resolutions r WHERE r.order_id=o.id AND r.status='open') AS cases
  FROM "Order" o JOIN "Event" e ON e.id=o."eventId" WHERE o.status='refund_review'
  ORDER BY o."createdAt" LIMIT 100`)).rows;
 res.json({orders:rows});
}));
router.post('/:id/refund-review',requireAuth,requireSuperAdmin,route(async(req,res)=>{
 const {reason,settlementReference,amount,currency,bankVerified}=req.body||{};
 if(typeof reason!=='string'||reason.trim().length<10||typeof settlementReference!=='string'||settlementReference.trim().length<5||bankVerified!==true||currency!=='NGN')throw new Error('Verify the completed refund against provider or bank records and provide its reference and review notes');
 const result=await transaction(async()=>{
  const original=await loadPaymentOrder(req.params.id);if(!original)throw new Error('Order not found');
  await lockEvent(original.eventId);const order=await loadPaymentOrder(original.id,true);
  if(order.status!=='refund_review')throw new Error('This order is not awaiting a full refund review');
  const received=Number((await query(`SELECT COALESCE(SUM(amount_minor),0) total FROM payment_attempts WHERE order_id=$1 AND status='success'`,[order.id])).rows[0].total);
  if(received<=0||minorUnits(amount)!==received)throw new Error('The verified refund must equal all funds received for this order');
  await query(`INSERT INTO payment_review_history(id,order_id,actor_id,decision,reason,settlement_reference,amount_minor) VALUES($1,$2,$3,'refund_confirmed',$4,$5,$6)`,[createId(),order.id,String(req.userId),reason.trim().slice(0,2000),'REFUND:'+settlementReference.trim().toUpperCase(),received]);
  await query(`UPDATE payment_resolutions SET status='resolved',resolved_at=now(),resolution_evidence=$2,reviewed_by=$3 WHERE order_id=$1 AND status='open'`,[order.id,JSON.stringify({reference:settlementReference.trim(),amountMinor:received,reason:reason.trim().slice(0,2000)}),String(req.userId)]);
  await query(`UPDATE "Order" SET status='refunded',hold_expires_at=NULL,"updatedAt"=now() WHERE id=$1`,[order.id]);
  return paymentSummary(await loadPaymentOrder(order.id));
 });
 res.json(result);
}));

export default router;
