import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const moduleAt=p=>import(pathToFileURL(resolve(p)));
const {query,transaction,disconnectDb,createId}=await moduleAt('src/shared/config/db.js');
const {createOrder,sendOrderTicket}=await moduleAt('src/modules/orders/orders.controller.js');
const {recordSuccess,loadPaymentOrder,initialize}=await moduleAt('src/modules/orders/payments.js');
const {verifyAdmission}=await moduleAt('src/modules/orders/admissions.js');
const {default:manualRouter}=await moduleAt('src/modules/orders/manualPayments.js');
const {paymentFee}=await moduleAt('src/modules/orders/paymentFees.js');
const {assertTransaction}=await moduleAt('src/modules/orders/paymentRules.js');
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
  const quote=paymentFee(first);let totalFees=quote.feeMinor;
  const {config:paymentConfig}=await moduleAt('src/shared/config/env.js');
  const originalSecret=paymentConfig.paystackSecretKey,originalFetch=globalThis.fetch;
  let initialized,providerCalls=0;
  try{
   paymentConfig.paystackSecretKey='sk_test_mock';
   globalThis.fetch=async(url,options)=>{assert.equal(url,'https://api.paystack.co/transaction/initialize');const payload=JSON.parse(options.body);assert.equal(payload.amount,quote.chargeMinor);providerCalls++;return {ok:true,json:async()=>({status:true,data:{authorization_url:'https://checkout.paystack.com/test-only'}})};};
   const init=async(expectedChargeMinor)=>{let result,status=200;await initialize({headers:{},body:{orderId:body.id,orderAccessToken:body.orderAccessToken,percent:10,expectedChargeMinor}},{status(value){status=value;return this;},json(value){result=value;}});return{status,result};};
   assert.equal((await init(quote.chargeMinor-1)).status,409,'A stale or forged quote must not charge');
   initialized=await init(quote.chargeMinor);assert.equal(initialized.status,200,JSON.stringify(initialized.result));
   assert.equal((await init(quote.chargeMinor)).result.reference,initialized.result.reference);
   assert.equal(providerCalls,1,'Repeated initialization must reuse the provider session');
  }finally{paymentConfig.paystackSecretKey=originalSecret;globalThis.fetch=originalFetch;}
  const attempt=(await query('SELECT * FROM payment_attempts WHERE reference=$1',[initialized.result.reference])).rows[0];
  assert.equal(Number(attempt.amount_minor),quote.chargeMinor);
  assertTransaction({status:'success',reference:attempt.reference,currency:'NGN',domain:'test',amount:quote.chargeMinor},attempt,'sk_test_mock');
  assert.throws(()=>assertTransaction({status:'success',reference:attempt.reference,currency:'NGN',domain:'test',amount:first},attempt,'sk_test_mock'));

  await recordSuccess(attempt,{id:createId()});
  assert.equal(Number((await loadPaymentOrder(body.id)).paid_minor),first);
  await recordSuccess(attempt,{id:createId()});
  assert.equal(Number((await loadPaymentOrder(body.id)).paid_minor),first,'Replay must not double-credit');
  if(first<total){
   assert.equal((await loadPaymentOrder(body.id)).status,'partially_paid');
   assert.equal((await query('SELECT * FROM ticket_delivery_jobs WHERE order_id=$1',[body.id])).rows.length,0);
   const lastQuote=paymentFee(total-first);totalFees+=lastQuote.feeMinor;
   const final=(await query(`INSERT INTO payment_attempts(id,order_id,reference,provider,amount_minor,processing_fee_minor) VALUES($1,$2,$3,'paystack',$4,$5) RETURNING *`,[createId(),body.id,createId(),lastQuote.chargeMinor,lastQuote.feeMinor])).rows[0];
   await recordSuccess(final,{id:createId()});
  }
  assert.equal((await loadPaymentOrder(body.id)).status,'paid');
  assert.equal(Number((await loadPaymentOrder(body.id)).processing_fee_paid_minor),totalFees);
  assert.equal(Number((await loadPaymentOrder(body.id)).paid_minor),total,'Fees must never count towards ticket balance');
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
  assert.equal((await scan()).valid,true);
  assert.equal((await scan()).reason,'already_used');
  await query(`UPDATE "Order" SET status='refund_review' WHERE id=$1`,[body.id]);
  await query(`INSERT INTO payment_resolutions(id,order_id,reason) VALUES($1,$2,'test_review')`,[createId(),body.id]);
  const refundHandler=manualRouter.stack.find(layer=>layer.route?.path==='/:id/refund-review').route.stack.at(-1).handle;
  const refund=async(amount)=>{let result,status=200;await refundHandler({params:{id:body.id},userId:0,body:{reason:'Verified rollback-only test refund',settlementReference:createId(),amount,currency:'NGN',bankVerified:true}},{status(value){status=value;return this;},json(value){result=value;}});return {status,result};};
  assert.equal((await refund((total+totalFees)/100+1)).status,400);
  assert.equal((await loadPaymentOrder(body.id)).status,'refund_review');
  assert.equal((await refund((total+totalFees)/100)).status,200);
  assert.equal((await loadPaymentOrder(body.id)).status,'refunded');
  assert.equal((await query('SELECT status FROM admission_entitlements WHERE order_id=$1',[body.id])).rows[0].status,'revoked');
  assert.equal((await refund((total+totalFees)/100)).status,400);
  console.log('PASS: online admission rejection, scan replay protection, refund amount validation, reviewed refund and revocation');
  console.log('PASS: gross charge verified, processor fees separated, exact principal fulfilled and gross refund reviewed');
  console.log('PASS: partial payment, replay protection, full fulfillment, one entitlement and durable email job');
  throw rollback;
 });
}catch(e){if(e!==rollback)throw e;console.log('All test changes rolled back');}
finally{await disconnectDb();}
