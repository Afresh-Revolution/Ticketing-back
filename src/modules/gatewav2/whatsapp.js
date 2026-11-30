import crypto from 'node:crypto';
import { query, transaction } from '../../shared/config/db.js';
import { config } from '../../shared/config/env.js';
import { validSignature } from '../orders/paymentRules.js';
import { interpretDiscovery } from './discoveryRules.js';
import { searchEvents, publicEventDetail } from './discover.js';

const env=()=>({phone:process.env.WHATSAPP_PHONE_NUMBER_ID,token:process.env.WHATSAPP_ACCESS_TOKEN,secret:process.env.WHATSAPP_APP_SECRET,verify:process.env.WHATSAPP_VERIFY_TOKEN,version:process.env.WHATSAPP_GRAPH_VERSION});
export function isWhatsAppConfigured(){const c=env();return process.env.WHATSAPP_ENABLED==='true'&&Boolean(c.phone&&c.token&&c.secret&&c.verify&&/^v\d+\.\d+$/.test(c.version||''));}
const help='Gatewav helps you find events and book tickets. Try “Events in Jos this Friday after 6pm under ₦5,000”, “Only music”, “Show more”, or “Details of number 3”. Use YYYY-MM-DD for exact dates. Reply RESET, BACK, HELP, SUPPORT or STOP. Never send card details, PINs or payment OTPs here.';
export function verifyWebhook(req,res){const c=env();if(c.verify&&req.query['hub.mode']==='subscribe'&&req.query['hub.verify_token']===c.verify)return res.type('text/plain').send(String(req.query['hub.challenge']||''));res.sendStatus(403);}
export async function receiveWebhook(req,res){
 if(!validSignature(req.body,String(req.headers['x-hub-signature-256']||'').replace(/^sha256=/,''),env().secret,'sha256'))return res.sendStatus(401);
 try{
  const payload=JSON.parse(req.body.toString('utf8'));
  await transaction(async()=>{
   for(const entry of payload.entry||[])for(const change of entry.changes||[]){
    const value=change.value||{};
    if(value.metadata?.phone_number_id!==env().phone)continue;
    for(const m of value.messages||[]){
     if(!isWhatsAppConfigured())continue;
     const recipient=m.from_user_id||m.from;const contact=crypto.createHash('sha256').update(String(recipient)).digest('hex');
     const sent=new Date(Number(m.timestamp)*1000);
     if(!recipient||!m.id||!Number.isFinite(sent.getTime())||sent.getTime()>Date.now()+300000)continue;
     // Only text and ordinary selection titles are interpreted; arbitrary Flow tokens are never executed.
     const body=String(m.text?.body||m.interactive?.list_reply?.title||m.interactive?.button_reply?.title||'help').slice(0,2000);
     await query(`INSERT INTO whatsapp_inbox(id,contact_id,recipient,body,sent_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[m.id,contact,recipient,body,sent]);
    }
    for(const s of value.statuses||[]){const at=new Date(Number(s.timestamp)*1000);if(s.id&&['sent','delivered','read','failed'].includes(s.status)&&Number.isFinite(at.getTime()))await query('INSERT INTO whatsapp_delivery_events(provider_id,status,event_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[s.id,s.status,at]);}
   }
  });res.json({received:true});
 }catch(e){console.error('[whatsapp] webhook failed',e.message);res.sendStatus(503);}
}
async function compose(session,message){
 const entry=/^event:([a-zA-Z0-9-]{1,100})$/.exec(message.body);
 if(entry&&!session.handoff){
  const detail=await publicEventDetail(entry[1]);
  return detail?`${detail.title}\n${detail.venue||detail.location||''}\nReview tickets, fees and guest checkout: ${config.frontendBaseUrl}/#/event/${encodeURIComponent(entry[1])}\nReply HELP to search other events.`:'That event is not currently available. Reply HELP to search public events.';
 }
 let input;
 try{input=interpretDiscovery(message.body,session.filters||{});}catch{return 'Please check the date and time. Use a valid YYYY-MM-DD date and a time such as 6pm or 18:00. Reply HELP for examples.';}
 if(input.intent==='stop'){
  await query(`INSERT INTO whatsapp_consent(contact_id,purpose,granted,source) VALUES($1,'marketing',false,'inbound_stop') ON CONFLICT(contact_id,purpose) DO UPDATE SET granted=false,source='inbound_stop',changed_at=now()`,[message.contact_id]);
  return 'You are unsubscribed from marketing messages. Transactional support remains available. Reply HELP to find events.';
 }
 if(input.intent==='handoff'){
  await query('UPDATE whatsapp_sessions SET handoff=true,resolved_at=NULL WHERE contact_id=$1',[message.contact_id]);
  return 'Your conversation has been added to the Gatewav support queue. Automated replies are paused while a person handles your request.';
 }
 if(session.handoff)return null;
 if(input.intent==='help')return help;
 if(input.intent==='clarify')return input.message;
 if(input.intent==='details'){
  const selected=session.results?.[input.selection-1];if(!selected)return 'That selection is no longer available. Reply RESET to search again.';
  const detail=await publicEventDetail(selected.id);
  if(!detail||detail.availability==='cancelled'||detail.availability==='unpublished')return 'This event is no longer available. Reply RESET to search again.';
  return `${detail.title}\n${detail.venue||detail.location||''}\nReview current tickets, fees and availability, then confirm your booking securely here: ${config.frontendBaseUrl}/#/event/${encodeURIComponent(selected.id)}\nGuest checkout is available with Paystack or enabled bank transfer. A chat message cannot confirm a payment.`;
 }
 const filters={...input.filters,pageSize:8};
 const result=await searchEvents(filters);
 await query('UPDATE whatsapp_sessions SET filters=$2::jsonb,results=$3::jsonb WHERE contact_id=$1',[message.contact_id,JSON.stringify(filters),JSON.stringify(result.events.map(e=>({id:e.id,sessionId:e.sessionId})))]);
 const active=Object.entries(filters).filter(([k])=>!['pageSize','page'].includes(k)).map(([k,v])=>`${k}: ${v}`).join(', ')||'All upcoming public events';
 const lines=result.events.map((e,i)=>`${i+1}. ${String(e.title).slice(0,100)}\n${new Date(e.date).toLocaleString('en-GB',{timeZone:'Africa/Lagos'})} · ${String(e.venue||e.location||'').slice(0,80)}\n${String(e.category||'').slice(0,40)} · ${e.availability==='sold_out'?'Sold out':`From NGN ${e.startingPrice}`} · ${e.availability}`);
 const params=new URLSearchParams(Object.entries(filters).map(([k,v])=>[k,String(v)]));
 return `Filters: ${active}\nTimes: Africa/Lagos. Prices: ticket prices; final total confirmed at checkout.\n${result.total} matches · Page ${result.page} of ${Math.max(1,Math.ceil(result.total/8))}\n\n${lines.join('\n\n')||'No matching events. Change a filter or RESET to broaden your search.'}\n\nReply “Details of number 3”, NEXT, BACK or RESET.\nView all: ${config.frontendBaseUrl}/#/discover?${params}`;
}
let busy=false;
export async function runWhatsAppWorker(){
 const cfg=env();if(busy||!isWhatsAppConfigured())return;busy=true;
 try{
  await transaction(async()=>{
   const message=(await query(`SELECT * FROM whatsapp_inbox WHERE state='queued' AND next_attempt_at<=now() ORDER BY sent_at,id FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];if(!message)return;
   await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`whatsapp:${message.contact_id}`]);
   await query(`INSERT INTO whatsapp_sessions(contact_id,recipient,last_message_at,expires_at) VALUES($1,$2,$3,$3::timestamptz+interval '24 hours') ON CONFLICT(contact_id) DO NOTHING`,[message.contact_id,message.recipient,message.sent_at]);
   let session=(await query('SELECT * FROM whatsapp_sessions WHERE contact_id=$1 FOR UPDATE',[message.contact_id])).rows[0];
   if(session.last_processed_at&&new Date(message.sent_at)<new Date(session.last_processed_at)){await query("UPDATE whatsapp_inbox SET state='stale' WHERE id=$1",[message.id]);return;}
   if(new Date(session.expires_at)<new Date()){
    session={...session,filters:{},results:[]};
    await query("UPDATE whatsapp_sessions SET filters='{}',results='[]' WHERE contact_id=$1",[message.contact_id]);
   }
   let response;
   await query('SAVEPOINT whatsapp_compose');
   try{response=await compose(session,message);await query('RELEASE SAVEPOINT whatsapp_compose');}catch(e){
    await query('ROLLBACK TO SAVEPOINT whatsapp_compose');
    await query(`UPDATE whatsapp_inbox SET attempts=attempts+1,state=CASE WHEN attempts>=4 THEN 'failed' ELSE 'queued' END,last_error=$2,next_attempt_at=now()+interval '1 minute' WHERE id=$1`,[message.id,String(e.message).slice(0,500)]);
    return;
   }
   await query(`UPDATE whatsapp_sessions SET last_message_at=GREATEST(last_message_at,$2),last_processed_at=$2,expires_at=$2::timestamptz+interval '24 hours' WHERE contact_id=$1`,[message.contact_id,message.sent_at]);
   if(response)await query('INSERT INTO whatsapp_outbox(id,contact_id,recipient,body) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[message.id,message.contact_id,message.recipient,response.slice(0,4096)]);
   await query("UPDATE whatsapp_inbox SET state='processed',body='' WHERE id=$1",[message.id]);
  });
  const job=await transaction(async()=>{
   await query("SELECT pg_advisory_xact_lock(hashtextextended('whatsapp-outbound-budget',0))");
   const cap=Math.max(1,Math.min(100000,Number(process.env.WHATSAPP_DAILY_MESSAGE_LIMIT)||1000));
   const used=Number((await query("SELECT attempts FROM whatsapp_daily_usage WHERE day=(now() AT TIME ZONE 'UTC')::date")).rows[0]?.attempts||0);
   if(used>=cap)return null;
   const row=(await query(`SELECT o.*,s.last_message_at,s.handoff FROM whatsapp_outbox o JOIN whatsapp_sessions s USING(contact_id)
    WHERE o.status IN ('queued','retry') AND o.next_attempt_at<=now() AND (o.locked_until IS NULL OR o.locked_until<now()) ORDER BY o.created_at FOR UPDATE OF o SKIP LOCKED LIMIT 1`)).rows[0];
   if(row)await query("INSERT INTO whatsapp_daily_usage(day,attempts) VALUES((now() AT TIME ZONE 'UTC')::date,1) ON CONFLICT(day) DO UPDATE SET attempts=whatsapp_daily_usage.attempts+1");
   if(row)await query("UPDATE whatsapp_outbox SET locked_until=now()+interval '2 minutes',attempts=attempts+1 WHERE id=$1",[row.id]);return row;
  });
  if(!job)return;
  if(job.handoff&&!job.body.startsWith('Your conversation has been added')&&!job.body.startsWith('You are unsubscribed')){await query("UPDATE whatsapp_outbox SET status='handoff_paused',locked_until=NULL WHERE id=$1",[job.id]);return;}
  if(Date.now()-new Date(job.last_message_at).getTime()>=86400000){await query("UPDATE whatsapp_outbox SET status='window_expired',locked_until=NULL WHERE id=$1",[job.id]);return;}
  try{
   const response=await fetch(`https://graph.facebook.com/${cfg.version}/${cfg.phone}/messages`,{method:'POST',headers:{Authorization:`Bearer ${cfg.token}`,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',to:job.recipient,type:'text',text:{body:job.body}}),signal:AbortSignal.timeout(15000)});
   const data=await response.json();if(!response.ok)throw new Error(`WhatsApp provider error ${response.status}`);
   await query("UPDATE whatsapp_outbox SET status='sent',provider_id=$2,locked_until=NULL,body='' WHERE id=$1",[job.id,data.messages?.[0]?.id||null]);
  }catch(e){await query(`UPDATE whatsapp_outbox SET status=CASE WHEN attempts>=5 THEN 'failed' ELSE 'retry' END,locked_until=NULL,last_error=$2,next_attempt_at=now()+interval '1 minute' WHERE id=$1`,[job.id,e.message]);}
 }finally{busy=false;}
}
async function pruneWhatsAppMetadata(){
 const days=Math.max(7,Math.min(365,Number(process.env.WHATSAPP_RETENTION_DAYS)||30));
 await query("DELETE FROM whatsapp_delivery_events WHERE event_at<now()-($1*interval '1 day')",[days]);
 await query("DELETE FROM whatsapp_inbox WHERE state IN ('processed','stale') AND sent_at<now()-($1*interval '1 day')",[days]);
 await query("DELETE FROM whatsapp_outbox WHERE status IN ('sent','window_expired','handoff_paused') AND created_at<now()-($1*interval '1 day')",[days]);
 await query("DELETE FROM whatsapp_sessions WHERE handoff=false AND last_message_at<now()-($1*interval '1 day')",[days]);
}
export function startWhatsAppWorker(){const retention=setInterval(()=>pruneWhatsAppMetadata().catch(e=>console.error('[whatsapp-retention]',e.message)),86400000);retention.unref();const timer=setInterval(()=>runWhatsAppWorker().catch(e=>console.error('[whatsapp-worker]',e.message)),2000);timer.unref();}
export function publicConfig(_req,res){const phone=String(process.env.WHATSAPP_PUBLIC_NUMBER||'').replace(/\D/g,'');res.json({enabled:Boolean(phone&&isWhatsAppConfigured()),number:phone});}
