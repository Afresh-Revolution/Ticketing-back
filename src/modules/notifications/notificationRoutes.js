import express from 'express';
import {requireAuth} from '../../middleware/auth.js';
import {query,transaction,createId} from '../../shared/config/db.js';
import {loadLifecycle} from '../gatewav2/lifecycleRoute.js';
import {validateReminder} from './reminderRules.js';
const router=express.Router();router.use(requireAuth);
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(e=>e.statusCode?res.status(e.statusCode).json({error:e.message}):next(e));
const fail=(code,message)=>Object.assign(new Error(message),{statusCode:code});
const user=req=>{const id=Number(req.userId);if(!Number.isSafeInteger(id)||id<1)throw fail(401,'Sign in to manage reminders');return id;};
router.get('/preferences',wrap(async(req,res)=>{res.json((await query('SELECT reminders,quiet_start,quiet_end,timezone FROM "NotificationPreference" WHERE "userId"=$1',[user(req)])).rows[0]||{reminders:true,quiet_start:null,quiet_end:null,timezone:'Africa/Lagos'});}));
router.put('/preferences',wrap(async(req,res)=>{
 const id=user(req),{reminders,quiet_start,quiet_end,timezone}=req.body||{};
 if(typeof reminders!=='boolean'||![quiet_start,quiet_end].every(x=>x===null||Number.isInteger(x)&&x>=0&&x<24)||(quiet_start===null)!==(quiet_end===null)||typeof timezone!=='string'||timezone.length>80)throw fail(400,'Choose valid notification preferences');
 try{new Intl.DateTimeFormat('en',{timeZone:timezone}).format();}catch{throw fail(400,'Choose a valid timezone');}
 await transaction(async()=>{
  await query(`INSERT INTO "NotificationPreference"("userId",reminders,quiet_start,quiet_end,timezone) VALUES($1,$2,$3,$4,$5) ON CONFLICT("userId") DO UPDATE SET reminders=$2,quiet_start=$3,quiet_end=$4,timezone=$5`,[id,reminders,quiet_start,quiet_end,timezone]);
  if(!reminders)await query("UPDATE notification_deliveries SET push_status=CASE WHEN push_status IN ('queued','retry') THEN 'suppressed' ELSE push_status END,hidden_at=CASE WHEN available_at>now() THEN now() ELSE hidden_at END WHERE user_id=$1",[String(id)]);
 });res.json({ok:true});
}));
router.get('/events/:eventId',wrap(async(req,res)=>{const row=(await query('SELECT id,lead_minutes,push_enabled,notify_changes,notify_price,notify_availability,notify_sales,status FROM event_reminders WHERE user_id=$1 AND event_id=$2',[String(user(req)),req.params.eventId])).rows[0];res.json({reminder:row||null});}));
router.put('/events/:eventId',wrap(async(req,res)=>{
 const id=String(user(req));let preferences;try{preferences=validateReminder(req.body||{});}catch(e){throw fail(400,e.message);}
 const result=await loadLifecycle(req.params.eventId);if(!result)throw fail(404,'Event not found');
 if(!result.data.startsAt||new Date(result.data.startsAt)<=new Date()||['cancelled','postponed','completed'].includes(result.data.status))throw fail(409,'Reminders require a confirmed upcoming event');
 await query(`INSERT INTO event_reminders(id,user_id,event_id,lead_minutes,push_enabled,notify_changes,snapshot,notify_price,notify_availability,notify_sales) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10) ON CONFLICT(user_id,event_id) DO UPDATE SET lead_minutes=$4,push_enabled=$5,notify_changes=$6,notify_price=$8,notify_availability=$9,notify_sales=$10,status='active',snapshot=$7::jsonb,next_check_at=now(),updated_at=now()`,[createId(),id,req.params.eventId,preferences.leadMinutes,preferences.pushEnabled,preferences.notifyChanges,JSON.stringify({startsAt:result.data.startsAt,status:result.data.status,minPrice:result.data.minPrice,purchasable:result.data.purchasable}),preferences.notifyPrice,preferences.notifyAvailability,preferences.notifySales]);
 res.json({ok:true});
}));
router.delete('/events/:eventId',wrap(async(req,res)=>{
 const id=String(user(req));await transaction(async()=>{
  await query("UPDATE event_reminders SET status='cancelled',push_enabled=false,updated_at=now() WHERE user_id=$1 AND event_id=$2",[id,req.params.eventId]);
  await query("UPDATE notification_deliveries SET push_status='suppressed',hidden_at=CASE WHEN available_at>now() THEN now() ELSE hidden_at END WHERE user_id=$1 AND event_id=$2 AND push_status IN ('queued','retry','not_requested')",[id,req.params.eventId]);
 });res.json({ok:true});
}));
router.get('/inbox',wrap(async(req,res)=>{
 const id=String(user(req)),page=Number(req.query.page||1);if(!Number.isSafeInteger(page)||page<1||page>10000)throw fail(400,'Invalid page');
 const rows=(await query(`SELECT id,event_id,kind,title,body,created_at,read_at FROM notification_deliveries WHERE user_id=$1 AND available_at<=now() AND hidden_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 31 OFFSET $2`,[id,(page-1)*30])).rows;
 const unread=Number((await query('SELECT count(*) FROM notification_deliveries WHERE user_id=$1 AND available_at<=now() AND hidden_at IS NULL AND read_at IS NULL',[id])).rows[0].count);
 res.set('Cache-Control','no-store').json({items:rows.slice(0,30),hasMore:rows.length>30,page,unread});
}));
router.post('/inbox/:id/read',wrap(async(req,res)=>{
 const result=await query('UPDATE notification_deliveries SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 AND available_at<=now() AND hidden_at IS NULL RETURNING id',[req.params.id,String(user(req))]);if(!result.rowCount)throw fail(404,'Notification not found');res.json({ok:true});
}));
export default router;
