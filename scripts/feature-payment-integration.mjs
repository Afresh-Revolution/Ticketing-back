import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const moduleAt=p=>import(pathToFileURL(resolve(p)));
const {query,transaction,disconnectDb,createId}=await moduleAt('src/shared/config/db.js');
const {createOrder,sendOrderTicket}=await moduleAt('src/modules/orders/orders.controller.js');
const {recordSuccess,loadPaymentOrder}=await moduleAt('src/modules/orders/payments.js');
const {verifyAdmission}=await moduleAt('src/modules/orders/admissions.js');
const {default:manualRouter}=await moduleAt('src/modules/orders/manualPayments.js');
const rollback=new Error('TEST_ROLLBACK');
try{
 await transaction(async()=>{
  const event=(await query(`SELECT e.id,tt.id ticket_id FROM "Event" e JOIN "TicketType" tt ON tt."eventId"=e.id WHERE tt.price>0 AND tt.quantity>2 LIMIT 1`)).rows[0];
  assert.ok(event,'An existing event with ticket inventory is required for this rollback-only test');
  await query(`UPDATE "Event" SET date=CURRENT_DATE+30,"startTime"='18:00',"isRecurring"=false,"isPublished"=true,"listingStatus"='published' WHERE id=$1`,[event.id]);
  await query('UPDATE "TicketType" SET quantity=1000000 WHERE id=$1',[event.ticket_id]);
  let status=200,body;
  await createOrder({body:{eventId:event.id,items:[{ticketTypeId:event.ticket_id,quantity:1}],fullName:'Rollback Test',email:'rollback@example.invalid',paymentPlan:'installments'}},{status(n){status=n;return this;},json(value){body=value;return this;}});
  assert.equal(status,201,JSON.stringify(body));assert.ok(body.orderAccessToken);
  const total=Math.round(Number(body.totalAmount)*100);
  const first=Math.max(1,Math.ceil(total/10));
  const attempt=(await query(`INSERT INTO payment_attempts(id,order_id,reference,provider,amount_minor) VALUES($1,$2,$3,'paystack',$4) RETURNING *`,[createId(),body.id,createId(),first])).rows[0];
  await recordSuccess(attempt,{id:createId()});
  assert.equal(Number((await loadPaymentOrder(body.id)).paid_minor),first);
  await recordSuccess(attempt,{id:createId()});
  assert.equal(Number((await loadPaymentOrder(body.id)).paid_minor),first,'Replay must not double-credit');
  if(first<total){
   assert.equal((await loadPaymentOrder(body.id)).status,'partially_paid');
   assert.equal((await query('SELECT * FROM ticket_delivery_jobs WHERE order_id=$1',[body.id])).rows.length,0);
   const final=(await query(`INSERT INTO payment_attempts(id,order_id,reference,provider,amount_minor) VALUES($1,$2,$3,'paystack',$4) RETURNING *`,[createId(),body.id,createId(),total-first])).rows[0];
   await recordSuccess(final,{id:createId()});
  }
  assert.equal((await loadPaymentOrder(body.id)).status,'paid');
  assert.equal((await query('SELECT * FROM ticket_delivery_jobs WHERE order_id=$1',[body.id])).rows.length,1);
  assert.equal((await query('SELECT * FROM admission_entitlements WHERE order_id=$1',[body.id])).rows.length,1);
  
  const {config}=await moduleAt('src/shared/config/env.js');
  const savedKey=config.resend.apiKey, savedFetch=globalThis.fetch, requests=[];
  try{
   config.resend.apiKey='test-only-not-a-provider-key';
   globalThis.fetch=async(url,options)=>{assert.equal(url,'https://api.resend.com/emails');requests.push(options);return {ok:true,json:async()=>({id:'test-provider-acceptance'})};};
   const job=(await query('SELECT * FROM ticket_delivery_jobs WHERE order_id=$1',[body.id])).rows[0];
   await sendOrderTicket(await loadPaymentOrder(body.id),job);
   await query(`UPDATE "Event" SET title='Changed after first email attempt' WHERE id=$1`,[event.id]);
   await sendOrderTicket(await loadPaymentOrder(body.id),job);
   assert.equal(requests.length,2);
   assert.equal(requests[0].headers['Idempotency-Key'],requests[1].headers['Idempotency-Key']);
   assert.equal(requests[0].body,requests[1].body,'Retries must freeze the provider payload');
   console.log('PASS: delivery retries preserve provider idempotency key and payload (provider mocked)');
  }finally{config.resend.apiKey=savedKey;globalThis.fetch=savedFetch;}
  const admission=(await query('SELECT token FROM admission_entitlements WHERE order_id=$1',[body.id])).rows[0];
  const scan=async()=>{let result;await verifyAdmission({body:{code:admission.token},userId:0,userRole:'superadmin'},{status(){return this;},json(value){result=value;}});return result;};
  await query(`UPDATE "Event" SET "eventType"='hybrid' WHERE id=$1`,[event.id]);
  await query(`UPDATE "TicketType" SET "deliveryMode"='online' WHERE id=$1`,[event.ticket_id]);
  assert.equal((await scan()).reason,'online_only');
  await query(`UPDATE "TicketType" SET "deliveryMode"='in_person' WHERE id=$1`,[event.ticket_id]);
  // Passport check-in evidence and benefit redemption use the same transaction.
  const owner=(await query(`SELECT id FROM "User" WHERE id~'^[1-9][0-9]{0,8}$' LIMIT 1`)).rows[0];assert.ok(owner);
  await query('UPDATE "Order" SET "userId"=$2 WHERE id=$1',[body.id,owner.id]);
  const {awardStampForOrder}=await moduleAt('src/modules/gatewav2/organizer.js');
  assert.equal(await awardStampForOrder(body.id),null,'Paid orders without check-in must not earn a stamp');
  assert.equal((await scan()).valid,true);
  assert.equal(Number((await query('SELECT count(*) FROM "AttendanceStamp" WHERE "orderId"=$1',[body.id])).rows[0].count),1);
  await awardStampForOrder(body.id);
  assert.equal(Number((await query('SELECT count(*) FROM "AttendanceStamp" WHERE "orderId"=$1',[body.id])).rows[0].count),1);
  const perkId=createId();
  await query(`INSERT INTO "Perk"(id,"eventId","organizerUserId",title,quota,status) VALUES($1,$2,$3,'Rollback test benefit',1,'approved')`,[perkId,event.id,Number(owner.id)]);
  const {redeemPerk}=await moduleAt('src/modules/gatewav2/community.js');
  assert.equal((await redeemPerk({userId:Number(owner.id)},perkId)).redeemed,true);
  await assert.rejects(redeemPerk({userId:Number(owner.id)},perkId),e=>e.statusCode===400);
  assert.equal(Number((await query('SELECT "redeemedCount" FROM "Perk" WHERE id=$1',[perkId])).rows[0].redeemedCount),1);
  assert.equal((await scan()).reason,'already_used');
  await query(`UPDATE "Order" SET status='refund_review' WHERE id=$1`,[body.id]);
  await query(`INSERT INTO payment_resolutions(id,order_id,reason) VALUES($1,$2,'test_review')`,[createId(),body.id]);
  const refundHandler=manualRouter.stack.find(layer=>layer.route?.path==='/:id/refund-review').route.stack.at(-1).handle;
  const refund=async(amount)=>{let result,status=200;await refundHandler({params:{id:body.id},userId:0,body:{reason:'Verified rollback-only test refund',settlementReference:createId(),amount,currency:'NGN',bankVerified:true}},{status(value){status=value;return this;},json(value){result=value;}});return {status,result};};
  assert.equal((await refund(total/100+1)).status,400);
  assert.equal((await loadPaymentOrder(body.id)).status,'refund_review');
  assert.equal((await refund(total/100)).status,200);
  assert.equal((await loadPaymentOrder(body.id)).status,'refunded');
  assert.equal((await query('SELECT status FROM admission_entitlements WHERE order_id=$1',[body.id])).rows[0].status,'revoked');
  assert.equal((await refund(total/100)).status,400);
  console.log('PASS: online admission rejection, scan replay protection, refund amount validation, reviewed refund and revocation');
  console.log('PASS: partial payment, replay protection, full fulfillment, one entitlement and durable email job');
  throw rollback;
 });
}catch(e){if(e!==rollback)throw e;console.log('All test changes rolled back');}
finally{await disconnectDb();}
