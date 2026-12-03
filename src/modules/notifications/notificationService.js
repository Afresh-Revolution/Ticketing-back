import {query,transaction,createId} from '../../shared/config/db.js';
import {loadLifecycle} from '../gatewav2/lifecycleRoute.js';
import {allowedDeliveryTime,reminderDecision} from './reminderRules.js';

export async function processEventReminder(id,now=new Date()){
 return transaction(async()=>{
  const reminder=(await query("SELECT * FROM event_reminders WHERE id=$1 AND status='active' FOR UPDATE",[id])).rows[0];
  if(!reminder)return;
  const result=await loadLifecycle(reminder.event_id);
  if(!result){await query("UPDATE event_reminders SET status='cancelled',updated_at=now() WHERE id=$1",[id]);return;}
  const prefs=(await query('SELECT * FROM "NotificationPreference" WHERE "userId"=$1',[reminder.user_id])).rows[0]||{};
  const decision=reminderDecision(reminder,result.data,now);
  await query(`UPDATE notification_deliveries SET hidden_at=now(),push_status='expired' WHERE reminder_id=$1 AND kind='event_reminder' AND (source_start IS DISTINCT FROM $2 OR $3 IN ('cancelled','postponed','completed')) AND read_at IS NULL`,[id,result.data.startsAt,result.data.status]);
  if(prefs.reminders!==false){
   const deliverAt=allowedDeliveryTime(now,prefs);
   for(const action of decision.actions){
    if(action.expiresAt&&deliverAt>=new Date(action.expiresAt))continue;
    if(action.kind==='event_reminder'&&deliverAt>=new Date(result.data.startsAt))continue;
    await query(`INSERT INTO notification_deliveries(id,user_id,event_id,reminder_id,dedupe_key,kind,title,body,available_at,push_next_at,push_status,source_start)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11) ON CONFLICT(dedupe_key) DO NOTHING`,
     [createId(),reminder.user_id,reminder.event_id,id,`${id}:${action.kind}:${action.version}`,action.kind,String(result.event.title).slice(0,200),action.text,deliverAt,reminder.push_enabled?'queued':'not_requested',result.data.startsAt]);
   }
  }
  await query(`UPDATE event_reminders SET snapshot=$2::jsonb,status=$3,next_check_at=$4::timestamptz+interval '5 minutes',updated_at=now() WHERE id=$1`,[id,JSON.stringify({startsAt:result.data.startsAt,status:result.data.status,minPrice:result.data.minPrice,purchasable:result.data.purchasable}),decision.complete?'completed':'active',now]);
 });
}

export async function sendNotificationPush(job){
 const tokens=(await query('SELECT token FROM push_tokens WHERE user_id=$1',[String(job.user_id)])).rows;
 if(!tokens.length)return 'no_device';
 for(let index=0;index<tokens.length;index+=100){
  const batch=tokens.slice(index,index+100);
  const response=await fetch('https://exp.host/--/api/v2/push/send',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(batch.map(row=>({to:row.token,title:job.title,body:job.body,data:{eventId:job.event_id,notificationId:job.id},sound:'default'}))),signal:AbortSignal.timeout(15000)});
  const body=await response.json();
  if(!response.ok||!Array.isArray(body.data)||body.data.length!==batch.length)throw new Error('Push provider did not acknowledge this batch');
  for(let n=0;n<body.data.length;n++){
   const ticket=body.data[n];
   if(ticket.status==='error'&&ticket.details?.error==='DeviceNotRegistered')await query('DELETE FROM push_tokens WHERE token=$1',[batch[n].token]);
   else if(ticket.status!=='ok')throw new Error('Push provider rejected a notification');
  }
 }
 return 'accepted';
}

let running=false;
export async function runNotificationWorker(){
 if(running||process.env.EVENT_REMINDERS_ENABLED==='false')return;running=true;
 try{
  const reminders=(await query("SELECT id FROM event_reminders WHERE status='active' AND next_check_at<=now() ORDER BY next_check_at LIMIT 20")).rows;
  for(const row of reminders){try{await processEventReminder(row.id);}catch(e){console.error('[event-reminder]',e.message);await query("UPDATE event_reminders SET next_check_at=now()+interval '5 minutes' WHERE id=$1",[row.id]);}}
  const job=await transaction(async()=>{
   const row=(await query(`SELECT * FROM notification_deliveries WHERE push_status IN ('queued','retry') AND push_next_at<=now() AND (locked_until IS NULL OR locked_until<now()) ORDER BY push_next_at FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
   if(row)await query("UPDATE notification_deliveries SET locked_until=now()+interval '2 minutes' WHERE id=$1",[row.id]);return row;
  });
  if(!job)return;
  const prefs=(await query('SELECT * FROM "NotificationPreference" WHERE "userId"=$1',[job.user_id])).rows[0]||{};
  const subscription=(await query('SELECT * FROM event_reminders WHERE id=$1',[job.reminder_id])).rows[0];
  if(prefs.reminders===false||!subscription?.push_enabled||subscription.status==='cancelled'){
   await query("UPDATE notification_deliveries SET push_status='suppressed',locked_until=NULL WHERE id=$1",[job.id]);return;
  }
  const allowed=allowedDeliveryTime(new Date(),prefs);
  if(allowed>Date.now()+1000){await query('UPDATE notification_deliveries SET push_next_at=$2,locked_until=NULL WHERE id=$1',[job.id,allowed]);return;}
  try{
   const result=await loadLifecycle(job.event_id);
   const stale=!result||job.source_start!==result.data.startsAt||(['cancelled','postponed'].includes(job.kind)&&job.kind!==result.data.status)||job.kind==='event_reminder'&&(!result.data.startsAt||new Date(result.data.startsAt)<=new Date()||['cancelled','postponed'].includes(result.data.status));
   if(stale){await query("UPDATE notification_deliveries SET push_status='expired',hidden_at=now(),locked_until=NULL WHERE id=$1",[job.id]);return;}
   const status=await sendNotificationPush(job);
   await query('UPDATE notification_deliveries SET push_status=$2,locked_until=NULL,last_error=NULL WHERE id=$1',[job.id,status]);
  }catch(e){await query(`UPDATE notification_deliveries SET push_attempts=push_attempts+1,push_status=CASE WHEN push_attempts>=4 THEN 'failed' ELSE 'retry' END,push_next_at=now()+interval '5 minutes',locked_until=NULL,last_error=$2 WHERE id=$1`,[job.id,String(e.message).slice(0,300)]);}
 }finally{running=false;}
}
export function startNotificationWorker(){const timer=setInterval(()=>runNotificationWorker().catch(e=>console.error('[notification-worker]',e.message)),60000);timer.unref();return timer;}
