import assert from 'node:assert/strict';
import {query,transaction,disconnectDb} from '../src/shared/config/db.js';
import router from '../src/modules/notifications/notificationRoutes.js';
import {processEventReminder} from '../src/modules/notifications/notificationService.js';
import {loadLifecycle} from '../src/modules/gatewav2/lifecycleRoute.js';
const rollback=new Error('ROLLBACK_TEST');
async function invoke(path,method,req){const route=router.stack.find(x=>x.route?.path===path&&x.route.methods[method]).route;const res={statusCode:200,status(code){this.statusCode=code;return this;},set(){return this;},json(body){this.body=body;return this;}};await route.stack.at(-1).handle(req,res,e=>{throw e;});return res;}
try{await transaction(async()=>{
 const event=(await query('SELECT id FROM "Event" LIMIT 1')).rows[0];assert.ok(event);
 const user=(await query(`SELECT id FROM "User" WHERE id~'^[1-9][0-9]{0,8}$' LIMIT 1`)).rows[0];assert.ok(user);
 await query(`UPDATE "Event" SET date=CURRENT_DATE+30,"endDate"=NULL,"startTime"='18:00',"endTime"='23:00',timezone='Africa/Lagos',"isPublished"=true,"listingStatus"='published',"isRecurring"=false WHERE id=$1`,[event.id]);
 const req={userId:user.id,params:{eventId:event.id},body:{leadMinutes:60,pushEnabled:false,notifyChanges:true,notifyPrice:true,notifyAvailability:true,notifySales:true}};
 assert.equal((await invoke('/events/:eventId','put',req)).statusCode,200);
 assert.equal((await invoke('/events/:eventId','put',req)).statusCode,200);
 const rows=(await query('SELECT * FROM event_reminders WHERE user_id=$1 AND event_id=$2',[user.id,event.id])).rows;assert.equal(rows.length,1);const reminder=rows[0];assert.equal(reminder.notify_price,true);assert.equal(reminder.notify_availability,true);assert.equal(reminder.notify_sales,true);
 await invoke('/preferences','put',{userId:user.id,body:{reminders:true,quiet_start:null,quiet_end:null,timezone:'Africa/Lagos'}});
 const initial=await loadLifecycle(event.id);const now=new Date(Date.parse(initial.data.startsAt)-30*60000);
 await processEventReminder(reminder.id,now);await processEventReminder(reminder.id,now);
 let notifications=(await query('SELECT * FROM notification_deliveries WHERE reminder_id=$1',[reminder.id])).rows;
 assert.equal(notifications.filter(x=>x.kind==='event_reminder').length,1);assert.equal(notifications[0].push_status,'not_requested');
 await query(`UPDATE "Event" SET "startTime"='19:00' WHERE id=$1`,[event.id]);await processEventReminder(reminder.id,now);
 notifications=(await query('SELECT * FROM notification_deliveries WHERE reminder_id=$1',[reminder.id])).rows;
 assert.ok(notifications.find(x=>x.kind==='event_reminder').hidden_at);assert.ok(notifications.find(x=>x.kind==='schedule_changed'));
 const changed=notifications.find(x=>x.kind==='schedule_changed');await query('UPDATE notification_deliveries SET available_at=now() WHERE id=$1',[changed.id]);
 assert.equal((await invoke('/inbox/:id/read','post',{userId:999999999,params:{id:changed.id}})).statusCode,404);
 assert.equal((await invoke('/inbox/:id/read','post',{userId:user.id,params:{id:changed.id}})).statusCode,200);
 const inbox=await invoke('/inbox','get',{userId:user.id,query:{page:'1'}});assert.equal(inbox.statusCode,200);assert.ok(!inbox.body.items.some(x=>x.id===notifications.find(x=>x.kind==='event_reminder').id));
 await invoke('/events/:eventId','delete',req);assert.equal((await query('SELECT status FROM event_reminders WHERE id=$1',[reminder.id])).rows[0].status,'cancelled');
 assert.equal((await invoke('/events/:eventId','put',{...req,body:{...req.body,leadMinutes:15}})).statusCode,400);
 await query("UPDATE notification_deliveries SET available_at=now()+interval '1 day',hidden_at=NULL WHERE id=$1",[changed.id]);
 await invoke('/preferences','put',{userId:user.id,body:{reminders:false,quiet_start:null,quiet_end:null,timezone:'Africa/Lagos'}});
 assert.ok((await query('SELECT hidden_at FROM notification_deliveries WHERE id=$1',[changed.id])).rows[0].hidden_at);
 console.log('PASS: idempotent subscriptions, deduplicated reminders, reschedule expiry, owner-only inbox/read, unsubscribe and validation; no outbound notifications.');throw rollback;
});}catch(e){if(e!==rollback)throw e;console.log('All reminder fixtures rolled back.');}finally{await disconnectDb();}
