import express from 'express';
import {createHash} from 'node:crypto';
import {requireAuth,requireSuperAdmin} from '../../middleware/auth.js';
import {query,transaction,createId} from '../../shared/config/db.js';
import {organizerWaiverStatus} from './waiverService.js';
const router=express.Router();router.use(requireAuth);
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(e=>e.statusCode?res.status(e.statusCode).json({error:e.message}):next(e));
const bad=message=>Object.assign(new Error(message),{statusCode:400});
router.get('/mine',wrap(async(req,res)=>{res.set('Cache-Control','no-store').json(await organizerWaiverStatus(req.userId));}));
router.use(requireSuperAdmin);
router.get('/admin',wrap(async(_req,res)=>{
 const policy=(await query('SELECT * FROM first_event_policy WHERE id=1')).rows[0];
 const organizers=(await query(`SELECT q.user_id,q.approved,q.reason,q.reviewed_at,r.event_id,r.redeemed_at,
  (SELECT count(*)::int FROM organizer_publications p WHERE p.user_id=q.user_id) AS published_events,
  (SELECT COALESCE(sum(w.waived_fee),0) FROM "Withdrawal" w WHERE w.waiver_event_id=r.event_id AND w.status='completed') AS realized_savings
  FROM first_event_eligibility q LEFT JOIN first_event_redemptions r ON r.user_id=q.user_id ORDER BY q.reviewed_at DESC LIMIT 200`)).rows;
 res.set('Cache-Control','no-store').json({policy,organizers});
}));
router.put('/admin/policy',wrap(async(req,res)=>{
 const {enabled,startsAt,expiresAt}=req.body||{};
 if(typeof enabled!=='boolean'||!Number.isFinite(Date.parse(startsAt))||expiresAt!==null&&(!Number.isFinite(Date.parse(expiresAt))||Date.parse(expiresAt)<=Date.parse(startsAt)))throw bad('Choose valid promotional dates and enabled state');
 await transaction(async()=>{await query('UPDATE first_event_policy SET enabled=$1,starts_at=$2,expires_at=$3,version=version+1,updated_at=now() WHERE id=1',[enabled,startsAt,expiresAt]);await query('INSERT INTO first_event_audit(id,actor_id,action,details) VALUES($1,$2,$3,$4::jsonb)',[createId(),String(req.userId),'policy_updated',JSON.stringify({enabled,startsAt,expiresAt})]);});res.json({ok:true});
}));
router.put('/admin/eligibility/:userId',wrap(async(req,res)=>{
 const {approved,reason}=req.body||{};if(typeof approved!=='boolean'||typeof reason!=='string'||reason.trim().length<10||reason.length>1000)throw bad('Record the verification or rejection reason (10–1,000 characters)');
 await transaction(async()=>{
  await query("SELECT pg_advisory_xact_lock(hashtext('first-event:'||$1))",[req.params.userId]);
  const user=(await query('SELECT id,email FROM "User" WHERE id::text=$1',[req.params.userId])).rows[0];if(!user?.email)throw bad('Organizer account not found');
  if(approved&&(await query('SELECT 1 FROM organizer_publications WHERE user_id=$1 LIMIT 1',[req.params.userId])).rows.length)throw bad('This organizer has already published an event');
  const identity=createHash('sha256').update(String(user.email).trim().toLowerCase()).digest('hex');
  if((await query('SELECT 1 FROM first_event_eligibility WHERE identity_hash=$1 AND user_id<>$2',[identity,req.params.userId])).rows.length)throw bad('This identity has already been reviewed under another account');
  await query(`INSERT INTO first_event_eligibility(user_id,identity_hash,approved,reason,reviewed_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id) DO UPDATE SET approved=$3,reason=$4,reviewed_by=$5,reviewed_at=now()`,[req.params.userId,identity,approved,reason.trim(),String(req.userId)]);
  await query('INSERT INTO first_event_audit(id,actor_id,action,user_id,details) VALUES($1,$2,$3,$4,$5::jsonb)',[createId(),String(req.userId),'eligibility_reviewed',req.params.userId,JSON.stringify({approved,reason:reason.trim()})]);
 });res.json({ok:true});
}));
export default router;
