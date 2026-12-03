import express from 'express';
import {createHash} from 'node:crypto';
import {requireAuth,requireSuperAdmin} from '../../middleware/auth.js';
import {query,transaction,createId} from '../../shared/config/db.js';
import {createRateLimit} from '../../shared/middleware/security.js';
import {searchEvents} from '../gatewav2/discover.js';
import {assertManager} from '../gatewav2/access.js';
import {getProvider} from './waviProvider.js';
import {checkWaviAvailability} from './waviAvailability.js';
import {generateQuizDraft,runWavi} from './waviCore.js';
import {validateQuiz} from '../play/playRules.js';
const router=express.Router();
router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
const fail=(statusCode,message)=>Object.assign(new Error(message),{statusCode});
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(e=>e.statusCode?res.status(e.statusCode).json({error:e.message}):next(e));
const enabled=()=>process.env.WAVI_ENABLED==='true'&&Boolean(process.env.OPENAI_API_KEY)&&(process.env.WAVI_PROVIDER||'openai')==='openai';
const playDraftsEnabled=()=>enabled()&&process.env.WAVI_PLAY_DRAFTS_ENABLED==='true';
const limit=(name,fallback)=>{const n=Number(process.env[name]);return Number.isSafeInteger(n)&&n>0?n:fallback;};
const uid=req=>{const id=String(req.userId??'');if(!id||id.length>128)throw fail(401,'Sign in to use WAVI');return id;};
function card(e){return{id:String(e.id),title:String(e.title).slice(0,200),city:String(e.city||e.location||'').slice(0,200),date:e.date,startingPrice:e.purchasable?e.startingPrice:null,currency:'NGN',availability:e.availability,priceBasis:e.priceBasis};}
export const waviServices={
 async search(args){const result=await searchEvents({...args,page:1,pageSize:25});return{events:result.events.map(card),total:result.total};},
 async event(id){const result=await searchEvents({ids:id,page:1,pageSize:1});return result.events[0]?card(result.events[0]):null;}
};
router.get('/status',wrap(async(_req,res)=>{const creditsAvailable=await checkWaviAvailability();res.json({enabled:enabled()&&creditsAvailable,creditsAvailable,playDraftGenerationEnabled:playDraftsEnabled()&&creditsAvailable,capabilities:creditsAvailable?['event_discovery','watchlist_controls','organizer_event_summary',...(playDraftsEnabled()?['organizer_quiz_drafts']:[])]:[],retentionDays:7});}));
router.use(requireAuth,createRateLimit({windowMs:60000,max:12,message:'Please wait a moment before sending another WAVI message.'}));
export async function organizerEventSummary(req,eventId){
 const {event}=await assertManager(req,eventId);
 const eventKey=String(event.id);
 const [inventory,sales,promoters]=await Promise.all([
  query(`SELECT count(*)::int AS ticket_types,COALESCE(sum(quantity),0)::bigint AS capacity
         FROM "TicketType" WHERE "eventId"::text=$1`,[eventKey]),
  query(`SELECT
    (SELECT count(*)::int FROM "Order" WHERE "eventId"::text=$1 AND lower(status) IN ('paid','completed','success')) AS "paidOrders",
    (SELECT COALESCE(sum("totalAmount"),0)::bigint FROM "Order" WHERE "eventId"::text=$1 AND lower(status) IN ('paid','completed','success')) AS "grossSales",
    (SELECT COALESCE(sum(i.quantity),0)::bigint FROM "OrderItem" i
     JOIN "Order" o ON o.id::text=i."orderId"::text
     WHERE o."eventId"::text=$1 AND lower(o.status) IN ('paid','completed','success')) AS "ticketsSold"`,[eventKey]),
  query(`SELECT
    (SELECT count(*)::int FROM "PromoterMember" m JOIN "PromoterCampaign" c ON c.id=m."campaignId"
     WHERE c."eventId"::text=$1 AND m.status='active' AND c.status='active') AS "activePromoters",
    (SELECT count(*)::int FROM "PromoterClick" k JOIN "PromoterMember" m ON m."shareCode"=k."shareCode"
     JOIN "PromoterCampaign" c ON c.id=m."campaignId" WHERE c."eventId"::text=$1) AS "referralClicks",
    (SELECT count(*)::int FROM "PromoterConversion" v JOIN "PromoterCampaign" c ON c.id=v."campaignId"
     WHERE c."eventId"::text=$1 AND v.status<>'reversed') AS conversions,
    (SELECT count(*)::int FROM "PromoterPayout" p WHERE p."eventId"::text=$1 AND p.status='pending') AS "pendingPayouts"`,[eventKey])
 ]);
 const metrics={
  ticketTypes:Number(inventory.rows[0]?.ticket_types)||0,
  ticketCapacity:Number(inventory.rows[0]?.capacity)||0,
  paidOrders:Number(sales.rows[0]?.paidOrders)||0,
  ticketsSold:Number(sales.rows[0]?.ticketsSold)||0,
  grossSales:Number(sales.rows[0]?.grossSales)||0,
  activePromoters:Number(promoters.rows[0]?.activePromoters)||0,
  referralClicks:Number(promoters.rows[0]?.referralClicks)||0,
  attributedConversions:Number(promoters.rows[0]?.conversions)||0,
  pendingPayouts:Number(promoters.rows[0]?.pendingPayouts)||0
 };
 const suggestedActions=[];
 if(!metrics.ticketTypes)suggestedActions.push('Add ticket types before promoting this event.');
 else if(!metrics.paidOrders)suggestedActions.push('Review the event listing and share its available ticket options.');
 if(metrics.pendingPayouts)suggestedActions.push('Review pending promoter payout requests.');
 return{event:{id:eventKey,title:String(event.title||'Event'),status:String(event.status||'')},metrics,suggestedActions,asOf:new Date().toISOString()};
}
router.get('/organizer/events/:eventId/summary',wrap(async(req,res)=>res.json(await organizerEventSummary(req,req.params.eventId))));
router.post('/play-drafts/events/:eventId',wrap(async(req,res)=>{
 const userId=uid(req);
 if(!playDraftsEnabled())throw fail(503,'WAVI quiz drafting is disabled. Save and review activities manually.');
 const {requestId,conversationId,brief='',kind,config}=req.body||{};
 if(![requestId,conversationId].every(value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{16,80}$/.test(value)))throw fail(400,'Invalid request identifier');
 if(typeof brief!=='string'||brief.length>600)throw fail(400,'Quiz guidance must be 600 characters or fewer');
 if(!config||typeof config!=='object'||Array.isArray(config))throw fail(400,'Quiz settings are required');
 if(['personality','prediction'].includes(kind))throw fail(400,'WAVI drafting is available only for scored quiz types');
 const {event}=await assertManager(req,req.params.eventId);
 const validationConfig={...config,questions:[{id:'validation',prompt:'Draft question',options:['Option one','Option two'],correctIndex:0,points:1}]};
 const settings=validateQuiz({title:'Organizer quiz draft',kind,config:validationConfig});
 const provider=getProvider();
 const message=`Generate an organizer-review quiz draft for event ${String(event.id)}. Guidance: ${brief.trim()}`;
 const hash=createHash('sha256').update(JSON.stringify({conversationId,event:{id:String(event.id),title:String(event.title||''),description:String(event.description||'')},kind,brief:brief.trim(),config:settings.config})).digest('hex');
 const reservation=await transaction(async()=>{
  await query("SELECT pg_advisory_xact_lock(hashtext('wavi:budget'))");
  const existing=(await query('SELECT * FROM wavi_requests WHERE user_id=$1 AND request_key=$2',[userId,requestId])).rows[0];
  if(existing){
   if(existing.message_hash!==hash)throw fail(409,'This request identifier was already used');
   if(existing.status==='completed'&&existing.response&&new Date(existing.created_at)>new Date(Date.now()-7*86400000))return{cached:existing.response};
   throw fail(409,'This request is already processing or could not be completed. Send a new request after a moment.');
  }
  await query("UPDATE wavi_requests SET status='failed',error_code='expired',finished_at=now() WHERE status='running' AND created_at<now()-interval '3 minutes'");
  if((await query("SELECT 1 FROM wavi_requests WHERE user_id=$1 AND status='running' LIMIT 1",[userId])).rows.length)throw fail(429,'Please wait for your current WAVI request');
  const usage=(await query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE user_id=$1)::int AS mine,COALESCE(sum(CASE WHEN status='running' THEN 180000 ELSE input_tokens+output_tokens END),0)::bigint AS tokens FROM wavi_requests WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,[userId])).rows[0];
  if(usage.total>=limit('WAVI_GLOBAL_DAILY_REQUESTS',500)||usage.mine>=limit('WAVI_USER_DAILY_REQUESTS',30)||Number(usage.tokens)+180000>limit('WAVI_GLOBAL_DAILY_TOKENS',1000000))throw fail(429,'WAVI has reached its daily usage limit');
  const id=createId();
  await query('INSERT INTO wavi_requests(id,user_id,request_key,conversation_key,message_hash,message,provider) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,userId,requestId,conversationId,hash,message,provider.name]);
  return{id};
 });
 if(reservation.cached)return res.json(reservation.cached);
 try{
  const generated=await generateQuizDraft({provider,event,kind,brief,model:process.env.WAVI_MODEL_ROUTINE||'gpt-5-mini',signal:AbortSignal.timeout(90000),onUsage:async(usage,model)=>{
   await query(`UPDATE wavi_requests SET input_tokens=input_tokens+$2,output_tokens=output_tokens+$3,models=CASE WHEN models ? $4 THEN models ELSE models||to_jsonb($4::text) END WHERE id=$1`,[reservation.id,Math.max(0,Math.trunc(usage?.input||0)),Math.max(0,Math.trunc(usage?.output||0)),model]);
  }});
  const validated=validateQuiz({title:generated.title,kind,config:{...config,questions:generated.questions}});
  const id=createId();
  const response={draft:{id,title:validated.title,kind,status:'draft',config:validated.config},reviewRequired:true};
  await transaction(async()=>{
   await query('INSERT INTO play_quizzes(id,event_id,owner_id,title,kind,config) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[id,String(event.id),userId,validated.title,kind,JSON.stringify(validated.config)]);
   await query('INSERT INTO play_audit(id,actor_id,quiz_id,action,details) VALUES($1,$2,$3,$4,$5::jsonb)',[createId(),userId,id,'wavi_draft_created',JSON.stringify({eventId:String(event.id)})]);
   await query("UPDATE wavi_requests SET status='completed',response=$2::jsonb,finished_at=now() WHERE id=$1",[reservation.id,JSON.stringify(response)]);
  });
  res.status(201).json(response);
 }catch(error){
  await query("UPDATE wavi_requests SET status='failed',error_code=$2,finished_at=now() WHERE id=$1",[reservation.id,String(error.code||'quiz_draft_failed').slice(0,80)]);
  if(error.statusCode)throw error;
  console.error('[wavi] Quiz draft generation failed:',error.message);
  throw fail(503,'WAVI could not generate a quiz draft. Review the activity manually or try again later.');
 }
}));
router.get('/usage',wrap(async(req,res)=>{
 const result=await query(`SELECT count(*)::int AS requests,COALESCE(sum(input_tokens),0)::bigint AS "inputTokens",COALESCE(sum(output_tokens),0)::bigint AS "outputTokens" FROM wavi_requests WHERE user_id=$1 AND created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,[uid(req)]);
 res.json({...result.rows[0],dailyRequestLimit:limit('WAVI_USER_DAILY_REQUESTS',30)});
}));
router.get('/admin/usage',requireSuperAdmin,wrap(async(_req,res)=>{
 const rows=(await query(`SELECT date_trunc('day',created_at) AS day,provider,models,status,count(*)::int AS requests,sum(input_tokens)::bigint AS "inputTokens",sum(output_tokens)::bigint AS "outputTokens",sum(tool_count)::int AS "toolCalls" FROM wavi_requests WHERE created_at>now()-interval '30 days' GROUP BY 1,2,3,4 ORDER BY 1 DESC`)).rows;
 res.json({rows});
}));
router.delete('/history',wrap(async(req,res)=>{
 await query('UPDATE wavi_requests SET message=NULL,response=NULL WHERE user_id=$1',[uid(req)]);res.json({ok:true});
}));
router.post('/chat',wrap(async(req,res)=>{
 const userId=uid(req);
 if(!enabled())throw fail(503,'WAVI is not available yet. You can still use event search.');
 const {message,requestId,conversationId}=req.body||{};
 if(typeof message!=='string'||!message.trim()||message.length>1500)throw fail(400,'Enter a message of 1 to 1,500 characters');
 if(![requestId,conversationId].every(x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{16,80}$/.test(x)))throw fail(400,'Invalid conversation or request identifier');
 const provider=getProvider(),hash=createHash('sha256').update(conversationId+'\n'+message.trim()).digest('hex');
 const reservation=await transaction(async()=>{
  // Global reservation lock enforces limits across processes, not just this server.
  await query("SELECT pg_advisory_xact_lock(hashtext('wavi:budget'))");
  const existing=(await query('SELECT * FROM wavi_requests WHERE user_id=$1 AND request_key=$2',[userId,requestId])).rows[0];
  if(existing){if(existing.message_hash!==hash)throw fail(409,'This request identifier was already used');if(existing.status==='completed'&&existing.response&&new Date(existing.created_at)>new Date(Date.now()-7*86400000))return{cached:existing.response};throw fail(409,'This request is already processing or could not be completed. Send a new request after a moment.');}
  await query("UPDATE wavi_requests SET status='failed',error_code='expired',finished_at=now() WHERE status='running' AND created_at<now()-interval '3 minutes'");
  const active=(await query("SELECT 1 FROM wavi_requests WHERE user_id=$1 AND status='running' LIMIT 1",[userId])).rows.length;
  if(active)throw fail(429,'Please wait for your current WAVI response');
  const usage=(await query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE user_id=$1)::int AS mine,COALESCE(sum(CASE WHEN status='running' THEN 180000 ELSE input_tokens+output_tokens END),0)::bigint AS tokens FROM wavi_requests WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,[userId])).rows[0];
  if(usage.total>=limit('WAVI_GLOBAL_DAILY_REQUESTS',500)||usage.mine>=limit('WAVI_USER_DAILY_REQUESTS',30)||Number(usage.tokens)+180000>limit('WAVI_GLOBAL_DAILY_TOKENS',1000000))throw fail(429,'WAVI has reached its daily usage limit. Please use event search.');
  const id=createId();await query(`INSERT INTO wavi_requests(id,user_id,request_key,conversation_key,message_hash,message,provider) VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,userId,requestId,conversationId,hash,message.trim(),provider.name]);
  return{id};
 });
 if(reservation.cached){
  reservation.cached.events=(await Promise.all(reservation.cached.events.map(e=>waviServices.event(e.id)))).filter(Boolean);
  if(reservation.cached.kind==='results'&&!reservation.cached.events.length)reservation.cached.message='No matching events are currently available. Try another date, city or budget.';
  reservation.cached.asOf=new Date().toISOString();return res.json(reservation.cached);
 }
 const signal=AbortSignal.timeout(90000);
 try{
  // Stored history is user-scoped, bounded and expires. No credentials/order data.
  await query("UPDATE wavi_requests SET message=NULL,response=NULL WHERE created_at<now()-interval '7 days' AND (message IS NOT NULL OR response IS NOT NULL)");
  const history=(await query(`SELECT message FROM wavi_requests WHERE user_id=$1 AND conversation_key=$2 AND status='completed' AND message IS NOT NULL AND created_at>now()-interval '7 days' ORDER BY created_at DESC LIMIT 6`,[userId,conversationId])).rows.reverse().map(r=>r.message);
  const answer=await runWavi({provider,message:message.trim(),history,services:{...waviServices,watchlist:async(page)=>{
   const rows=(await query(`SELECT event_id FROM (
    SELECT event_id,created_at FROM event_reminders WHERE user_id=$1 AND status='active'
    UNION ALL SELECT "eventId"::text,"createdAt" FROM "Favorite" WHERE "userId"::text=$1
   ) watched GROUP BY event_id ORDER BY max(created_at) DESC,event_id LIMIT 7 OFFSET $2`,[userId,(page-1)*6])).rows;
   return {events:(await Promise.all(rows.slice(0,6).map(row=>waviServices.event(row.event_id)))).filter(Boolean),page,hasMore:rows.length>6};
  }},signal,models:{routine:process.env.WAVI_MODEL_ROUTINE,complex:process.env.WAVI_MODEL_COMPLEX},onUsage:async(usage,model,toolCount)=>{
   await query(`UPDATE wavi_requests SET input_tokens=input_tokens+$2,output_tokens=output_tokens+$3,models=CASE WHEN models ? $4 THEN models ELSE models||to_jsonb($4::text) END,tool_count=$5 WHERE id=$1`,[reservation.id,Math.max(0,Math.trunc(usage.input||0)),Math.max(0,Math.trunc(usage.output||0)),model,toolCount]);
  }});
  // Recheck visibility and price after model work; stale/private records are removed.
  answer.events=(await Promise.all(answer.events.map(e=>waviServices.event(e.id)))).filter(Boolean);
  if(answer.kind==='results'&&!answer.events.length)answer.message='No matching events are currently available. Try another date, city or budget.';
  await query("UPDATE wavi_requests SET status='completed',response=CASE WHEN message IS NULL THEN NULL ELSE $2::jsonb END,finished_at=now() WHERE id=$1",[reservation.id,JSON.stringify(answer)]);
  res.set('Cache-Control','no-store').json(answer);
 }catch(e){
  console.error('[wavi] Chat failed:',e.code||'request_failed',e.message);
  await query("UPDATE wavi_requests SET status='failed',error_code=$2,finished_at=now() WHERE id=$1",[reservation.id,String(e.code||'request_failed').slice(0,80)]);
  res.status(503).json({error:'WAVI could not complete that search. Please try a more specific request or use event search.'});
 }
}));
export default router;
export async function purgeWaviHistory(){
 await query("UPDATE wavi_requests SET message=NULL,response=NULL WHERE created_at<now()-interval '7 days' AND (message IS NOT NULL OR response IS NOT NULL)");
}
export function startWaviMaintenance(){
 const timer=setInterval(()=>purgeWaviHistory().catch(()=>console.error('[wavi] History cleanup failed')),3600000);timer.unref();return timer;
}
