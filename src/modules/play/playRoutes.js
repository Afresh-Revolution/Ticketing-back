import express from 'express';
import { randomBytes } from 'node:crypto';
import {query,transaction,createId} from '../../shared/config/db.js';
import {requireAuth} from '../../middleware/auth.js';
import {assertManager,isSuper} from '../gatewav2/access.js';
import {loadLifecycle} from '../gatewav2/lifecycleRoute.js';
import {validateQuiz,publicQuiz,publicAttempt,scoreAttempt,validateReward} from './playRules.js';
import {createRateLimit} from '../../shared/middleware/security.js';
const router=express.Router();
const fail=(code,message)=>Object.assign(new Error(message),{statusCode:code});
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(e=>e.statusCode?res.status(e.statusCode).json({error:e.message}):next(e));
const uid=req=>String(req.userId);
const isCouponReward=kind=>['percentage_discount','fixed_discount'].includes(kind);
const couponRewardsEnabled=()=>process.env.PLAY_REWARD_COUPONS_ENABLED==='true';
const audit=(req,id,action,details={})=>query('INSERT INTO play_audit(id,actor_id,quiz_id,action,details) VALUES($1,$2,$3,$4,$5::jsonb)',[createId(),uid(req),id,action,JSON.stringify(details)]);
async function quiz(id,lock=false){const row=(await query('SELECT * FROM play_quizzes WHERE id=$1'+(lock?' FOR UPDATE':''),[id])).rows[0];if(!row)throw fail(404,'Quiz not found');return row;}
async function manage(req,row){if(row.event_id)await assertManager(req,row.event_id);else if(!isSuper(req))throw fail(403,'Only platform administrators manage general challenges');}
async function available(row){
 if(row.status!=='published'||Date.parse(row.config.opensAt)>Date.now()||Date.parse(row.config.closesAt)<=Date.now())throw fail(409,'This activity is not currently open');
 if(row.event_id){const event=await loadLifecycle(row.event_id);if(!event||['cancelled','postponed'].includes(event.data.status))throw fail(404,'Event activity is unavailable');}
}
async function eligible(req,row){
 const rule=row.config.eligibility;if(rule==='registered')return;
 if(!row.event_id)throw fail(403,'This activity requires an event');
 const sql=rule==='checked_in'?`SELECT 1 FROM "ScanLog" s JOIN "Order" o ON o.id::text=s."orderId"::text WHERE o."userId"::text=$1 AND o."eventId"::text=$2 LIMIT 1`:`SELECT 1 FROM "Order" WHERE "userId"::text=$1 AND "eventId"::text=$2 AND status='paid' LIMIT 1`;
 if(!(await query(sql,[uid(req),row.event_id])).rows.length)throw fail(403,rule==='checked_in'?'Verified check-in is required':'A paid or confirmed free ticket is required');
}
router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
router.get('/events/:eventId',wrap(async(req,res)=>{
 if(!await loadLifecycle(req.params.eventId))throw fail(404,'Event not found');
 const rows=(await query("SELECT * FROM play_quizzes WHERE event_id=$1 AND status='published' AND config->>'visibility'='public' ORDER BY created_at DESC LIMIT 50",[req.params.eventId])).rows;
 res.json({quizzes:rows.map(publicQuiz)});
}));
router.get('/general',wrap(async(_req,res)=>res.json({quizzes:(await query("SELECT * FROM play_quizzes WHERE event_id IS NULL AND status='published' AND config->>'visibility'='public' ORDER BY created_at DESC LIMIT 50")).rows.map(publicQuiz)})));
router.use(requireAuth,createRateLimit({windowMs:60000,max:60,message:'Please wait before trying another Play action.'}));
router.get('/capabilities',wrap(async(_req,res)=>res.json({couponRewardsEnabled:couponRewardsEnabled()})));
router.get('/manage/events/:eventId',wrap(async(req,res)=>{await assertManager(req,req.params.eventId);res.json({quizzes:(await query('SELECT * FROM play_quizzes WHERE event_id=$1 ORDER BY created_at DESC LIMIT 100',[req.params.eventId])).rows});}));
router.post('/quizzes',wrap(async(req,res)=>{
 const eventId=req.body?.eventId!=null&&req.body.eventId!==''?String(req.body.eventId):null;await manage(req,{event_id:eventId});const body=validateQuiz(req.body);if(!eventId&&body.config.eligibility!=='registered')throw fail(400,'General activities require registered-user eligibility');
 const id=createId();await transaction(async()=>{await query('INSERT INTO play_quizzes(id,event_id,owner_id,title,kind,config) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[id,eventId,uid(req),body.title,body.kind,JSON.stringify(body.config)]);await audit(req,id,'draft_created');});res.status(201).json({id});
}));
router.put('/quizzes/:id',wrap(async(req,res)=>{
 const body=validateQuiz(req.body);await transaction(async()=>{const row=await quiz(req.params.id,true);await manage(req,row);if((await query('SELECT 1 FROM play_attempts WHERE quiz_id=$1 LIMIT 1',[row.id])).rows.length)throw fail(409,'This activity has attempts. Create a new version as a separate draft to preserve scoring rules.');await query("UPDATE play_quizzes SET title=$2,kind=$3,config=$4::jsonb,status='draft',revision=revision+1,updated_at=now() WHERE id=$1",[row.id,body.title,body.kind,JSON.stringify(body.config)]);await audit(req,row.id,'draft_updated');});res.json({ok:true});
}));
router.post('/quizzes/:id/publication',wrap(async(req,res)=>{
 const status=req.body?.status;if(!['published','closed','draft'].includes(status))throw fail(400,'Invalid publication status');
 await transaction(async()=>{const row=await quiz(req.params.id,true);await manage(req,row);validateQuiz(row);await query('UPDATE play_quizzes SET status=$2,updated_at=now() WHERE id=$1',[row.id,status]);await audit(req,row.id,'publication_changed',{status});});res.json({ok:true});
}));
router.get('/quizzes/:id',wrap(async(req,res)=>{const row=await quiz(req.params.id);await available(row);await eligible(req,row);res.json(publicQuiz(row));}));
router.post('/quizzes/:id/attempts',wrap(async(req,res)=>{
 const requestKey=req.body?.requestKey;if(typeof requestKey!=='string'||!/^[a-zA-Z0-9_-]{16,100}$/.test(requestKey))throw fail(400,'A valid attempt request key is required');
 const attempt=await transaction(async()=>{
  const row=await quiz(req.params.id,true);await available(row);await eligible(req,row);
  await query("SELECT pg_advisory_xact_lock(hashtext('play:'||$1||':'||$2))",[row.id,uid(req)]);
  const previous=(await query('SELECT * FROM play_attempts WHERE quiz_id=$1 AND user_id=$2 ORDER BY started_at DESC',[row.id,uid(req)])).rows;
  const replay=previous.find(a=>a.request_key===requestKey);if(replay)return replay;
  const active=previous.find(a=>!a.submitted_at&&new Date(a.expires_at)>new Date());if(active)return active;
  if(previous.length>=row.config.maxAttempts)throw fail(409,'Maximum attempts reached');
  const expiry=new Date(Math.min(Date.now()+row.config.timeLimitSeconds*1000,Date.parse(row.config.closesAt)));
  const saved=(await query('INSERT INTO play_attempts(id,quiz_id,user_id,request_key,revision,snapshot,expires_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING *',[createId(),row.id,uid(req),requestKey,row.revision,JSON.stringify({...row.config,kind:row.kind}),expiry])).rows[0];await audit(req,row.id,'attempt_started',{attemptId:saved.id});return saved;
 });res.json(publicAttempt(attempt));
}));
router.post('/attempts/:id/submit',wrap(async(req,res)=>{
 const result=await transaction(async()=>{
  const a=(await query('SELECT * FROM play_attempts WHERE id=$1 AND user_id=$2 FOR UPDATE',[req.params.id,uid(req)])).rows[0];if(!a)throw fail(404,'Attempt not found');
  if(a.submitted_at){if(JSON.stringify(Object.entries(a.answers||{}).sort())!==JSON.stringify(Object.entries(req.body?.answers||{}).sort()))throw fail(409,'This attempt was already submitted');return a.result;}
  const row=await quiz(a.quiz_id);await available(row);await eligible(req,row);
  if(new Date(a.expires_at)<=new Date())throw fail(409,'The attempt time limit has expired');
  const result=scoreAttempt(a.snapshot,req.body?.answers,a.snapshot.kind);
  await query('UPDATE play_attempts SET submitted_at=now(),answers=$2::jsonb,score=$3,max_score=$4,passed=$5,result=$6::jsonb WHERE id=$1',[a.id,JSON.stringify(req.body.answers),result.score,result.maxScore,result.passed,JSON.stringify(result)]);await audit(req,a.quiz_id,'attempt_submitted',{attemptId:a.id,score:result.score});return result;
 });res.json(result);
}));
router.get('/quizzes/:id/leaderboard',wrap(async(req,res)=>{const row=await quiz(req.params.id);await available(row);await eligible(req,row);if(!row.config.leaderboard||['personality','prediction'].includes(row.kind))return res.json({entries:[]});const rows=(await query('SELECT user_id,max(score) AS score FROM play_attempts WHERE quiz_id=$1 AND submitted_at IS NOT NULL GROUP BY user_id ORDER BY score DESC,user_id LIMIT 50',[row.id])).rows;res.json({entries:rows.map((r,i)=>({rank:i+1,score:r.score,isYou:r.user_id===uid(req),label:r.user_id===uid(req)?'You':`Participant ${i+1}`}))});}));
router.get('/quizzes/:id/rewards',wrap(async(req,res)=>{const row=await quiz(req.params.id);await available(row);await eligible(req,row);const rewards=(await query('SELECT id,kind,title,quantity-claimed AS remaining,expires_at,terms,fulfillment_data FROM play_rewards WHERE quiz_id=$1 AND active=true AND expires_at>now() ORDER BY created_at',[row.id])).rows;res.json({rewards:rewards.filter(reward=>!isCouponReward(reward.kind)||couponRewardsEnabled())});}));
router.post('/quizzes/:id/rewards',wrap(async(req,res)=>{const row=await quiz(req.params.id);await manage(req,row);const body=validateReward(req.body);if(['personality','prediction'].includes(row.kind))throw fail(400,'Unscored activities cannot award competition prizes');if(isCouponReward(body.kind)&&!row.event_id)throw fail(400,'Discount rewards require an event-specific activity');if(isCouponReward(body.kind)&&body.active&&!couponRewardsEnabled())throw fail(503,'Discount reward issuing is disabled until PLAY_REWARD_COUPONS_ENABLED is enabled');const id=createId();await transaction(async()=>{await query('INSERT INTO play_rewards(id,quiz_id,kind,title,quantity,unit_cost_minor,budget_minor,expires_at,terms,active,fulfillment_data) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)',[id,row.id,body.kind,body.title,body.quantity,body.unitCostMinor,body.budgetMinor,body.expiresAt,body.terms,body.active,JSON.stringify(body.fulfillmentData)]);await audit(req,row.id,'reward_configured',{rewardId:id});});res.status(201).json({id});}));
router.put('/rewards/:id/activation',wrap(async(req,res)=>{if(typeof req.body?.active!=='boolean')throw fail(400,'Choose whether reward claims are enabled');await transaction(async()=>{const reward=(await query('SELECT * FROM play_rewards WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];if(!reward)throw fail(404,'Reward not found');const row=await quiz(reward.quiz_id);await manage(req,row);if(req.body.active&&isCouponReward(reward.kind)&&!couponRewardsEnabled())throw fail(503,'Discount reward issuing is disabled until PLAY_REWARD_COUPONS_ENABLED is enabled');if(req.body.active&&new Date(reward.expires_at)<=new Date())throw fail(409,'Expired rewards cannot be enabled');await query('UPDATE play_rewards SET active=$2 WHERE id=$1',[reward.id,req.body.active]);await audit(req,row.id,'reward_activation_changed',{rewardId:reward.id,active:req.body.active});});res.json({ok:true});}));
router.post('/rewards/:id/claim',wrap(async(req,res)=>{
 const issued=await transaction(async()=>{
  const r=(await query('SELECT * FROM play_rewards WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];if(!r)throw fail(404,'Reward not found');
  const existing=(await query('SELECT * FROM play_reward_claims WHERE reward_id=$1 AND user_id=$2',[r.id,uid(req)])).rows[0];if(existing){const coupon=isCouponReward(r.kind)?(await query('SELECT code FROM "Coupon" WHERE "playRewardClaimId"=$1',[existing.id])).rows[0]:null;return {claim:existing,couponCode:coupon?.code||null};}
  const row=await quiz(r.quiz_id);await available(row);await eligible(req,row);
  if(!r.active||new Date(r.expires_at)<=new Date()||r.claimed>=r.quantity||Number(r.spent_minor)+Number(r.unit_cost_minor)>Number(r.budget_minor))throw fail(409,'This reward is unavailable');
  const a=(await query('SELECT id FROM play_attempts WHERE quiz_id=$1 AND user_id=$2 AND passed=true AND submitted_at IS NOT NULL ORDER BY submitted_at LIMIT 1',[r.quiz_id,uid(req)])).rows[0];if(!a)throw fail(403,'Complete a qualifying attempt first');
  await query('UPDATE play_rewards SET claimed=claimed+1,spent_minor=spent_minor+unit_cost_minor WHERE id=$1',[r.id]);
  const saved=(await query('INSERT INTO play_reward_claims(id,reward_id,user_id,attempt_id) VALUES($1,$2,$3,$4) RETURNING *',[createId(),r.id,uid(req),a.id])).rows[0];
  if(isCouponReward(r.kind)){
   if(!couponRewardsEnabled()||!row.event_id)throw fail(503,'Discount reward issuing is unavailable for this activity');
   const code=`GW${randomBytes(8).toString('hex').toUpperCase()}`;
   await query(`INSERT INTO "Coupon"("id","eventId","createdBy","code","name","discountType","discountValue","maxUses","usedCount","isActive","expiresAt","eligibleUserId","playRewardClaimId")
    VALUES($1,$2,$3,$4,$5,$6,$7,1,0,TRUE,$8,$9,$10)`,[createId(),String(row.event_id),String(row.owner_id),code,r.title,r.fulfillment_data.discountType,r.fulfillment_data.discountValue,r.expires_at,uid(req),saved.id]);
   const fulfilled=(await query("UPDATE play_reward_claims SET status='fulfilled',fulfillment_reference=$2,fulfilled_at=now() WHERE id=$1 RETURNING *",[saved.id,code])).rows[0];
   await audit(req,row.id,'discount_reward_issued',{claimId:saved.id,rewardId:r.id});
   return {claim:fulfilled,couponCode:code};
  }
  await audit(req,row.id,'reward_allocated',{claimId:saved.id});return {claim:saved,couponCode:null};
 });
 res.json({claim:issued.claim,...(issued.couponCode?{couponCode:issued.couponCode}:{}),message:issued.couponCode?'Discount reward issued. It is bound to your account and can be used once at event checkout.':'Reward reserved. The organizer must fulfill it according to the published terms; this is not a ticket or payment confirmation.'});
}));
router.get('/quizzes/:id/report',wrap(async(req,res)=>{
 const row=await quiz(req.params.id);await manage(req,row);
 const stats=(await query('SELECT count(*)::int AS attempts,count(DISTINCT user_id)::int AS participants,count(*) FILTER(WHERE submitted_at IS NOT NULL)::int AS submitted,count(DISTINCT user_id) FILTER(WHERE submitted_at IS NOT NULL)::int AS "submittedParticipants",count(*) FILTER(WHERE passed=true)::int AS passed FROM play_attempts WHERE quiz_id=$1',[row.id])).rows[0];
 const conversion=(await query(`WITH participants AS (
  SELECT user_id,min(submitted_at) AS first_submitted_at FROM play_attempts
  WHERE quiz_id=$1 AND submitted_at IS NOT NULL GROUP BY user_id
 ), converted AS (
  SELECT p.user_id FROM participants p
  JOIN "Order" o ON o."userId"::text=p.user_id
   AND o."eventId"::text=$2 AND o.status IN ('paid','completed','success','changed','true')
   AND o."updatedAt">=p.first_submitted_at
  WHERE $2::text IS NOT NULL GROUP BY p.user_id
 )
 SELECT (SELECT count(*)::int FROM participants) AS participants,
  (SELECT count(*)::int FROM converted) AS "ticketPurchasers"`,[row.id,row.event_id==null?null:String(row.event_id)])).rows[0];
 const submittedParticipants=Number(conversion.participants)||0;
 const ticketPurchasers=Number(conversion.ticketPurchasers)||0;
 const conversions={ticketPurchasers,ratePercent:submittedParticipants?Math.round(ticketPurchasers*10000/submittedParticipants)/100:0,attribution:'Distinct participants with a paid or completed event order updated after their first submitted attempt; no fixed attribution window.'};
 const rewards=(await query('SELECT * FROM play_rewards WHERE quiz_id=$1',[row.id])).rows;
 const claims=(await query('SELECT c.id,c.reward_id,c.status,c.fulfillment_reference,c.created_at FROM play_reward_claims c JOIN play_rewards r ON r.id=c.reward_id WHERE r.quiz_id=$1 ORDER BY c.created_at DESC LIMIT 100',[row.id])).rows;
 res.json({stats,rewards,claims,conversions});
}));
router.post('/claims/:id/fulfill',wrap(async(req,res)=>{
 const reference=req.body?.reference;if(typeof reference!=='string'||reference.trim().length<5||reference.length>300)throw fail(400,'Record a fulfillment reference');
 await transaction(async()=>{const c=(await query('SELECT c.*,r.quiz_id FROM play_reward_claims c JOIN play_rewards r ON r.id=c.reward_id WHERE c.id=$1 FOR UPDATE OF c',[req.params.id])).rows[0];if(!c)throw fail(404,'Claim not found');await manage(req,await quiz(c.quiz_id));if(c.status==='fulfilled'){if(c.fulfillment_reference!==reference.trim())throw fail(409,'This reward was already fulfilled');return;}if(c.status!=='allocated')throw fail(409,'Claim cannot be fulfilled');await query("UPDATE play_reward_claims SET status='fulfilled',fulfillment_reference=$2,fulfilled_by=$3,fulfilled_at=now() WHERE id=$1",[c.id,reference.trim(),uid(req)]);await audit(req,c.quiz_id,'reward_fulfilled',{claimId:c.id});});res.json({ok:true});
}));
router.get('/events/:eventId/mine',wrap(async(req,res)=>{
 const page=Number(req.query.page||1);if(!Number.isSafeInteger(page)||page<1||page>10000)throw fail(400,'Invalid history page');
 const attempts=(await query(`SELECT a.id,a.quiz_id,a.started_at,a.expires_at,a.submitted_at,a.result,q.title
  FROM play_attempts a JOIN play_quizzes q ON q.id=a.quiz_id
  WHERE a.user_id=$1 AND q.event_id=$2 ORDER BY a.started_at DESC,a.id DESC LIMIT 21 OFFSET $3`,[uid(req),req.params.eventId,(page-1)*20])).rows;
 const claims=(await query(`SELECT c.id,c.status,c.created_at,c.fulfillment_reference,r.title,r.terms,r.expires_at,
  p.code AS coupon_code,p."isActive" AS coupon_active,p."usedCount" AS coupon_used,
  EXISTS(SELECT 1 FROM "Order" o WHERE o."couponId"=p.id) AS coupon_reserved
  FROM play_reward_claims c JOIN play_rewards r ON r.id=c.reward_id JOIN play_quizzes q ON q.id=r.quiz_id
  LEFT JOIN "Coupon" p ON p."playRewardClaimId"=c.id AND p."eligibleUserId"=$1
  WHERE c.user_id=$1 AND q.event_id=$2 ORDER BY c.created_at DESC,c.id DESC LIMIT 21 OFFSET $3`,[uid(req),req.params.eventId,(page-1)*20])).rows;
 res.json({attempts:attempts.slice(0,20),claims:claims.slice(0,20),page,hasMore:attempts.length>20||claims.length>20});
}));
router.get('/attempts/:id',wrap(async(req,res)=>{
 const row=(await query('SELECT * FROM play_attempts WHERE id=$1 AND user_id=$2',[req.params.id,uid(req)])).rows[0];
 if(!row)throw fail(404,'Attempt not found');
 res.json({...publicAttempt(row),answers:row.answers||{}});
}));

export default router;
