import assert from 'node:assert/strict';
import {query,transaction,disconnectDb} from '../src/shared/config/db.js';
import {loadLifecycle,eventCalendar} from '../src/modules/gatewav2/lifecycleRoute.js';
import {toggleFavorite} from '../src/modules/gatewav2/community.js';
const rollback=new Error('ROLLBACK_TEST');
try{await transaction(async()=>{
 const event=(await query('SELECT id FROM "Event" LIMIT 1')).rows[0];assert.ok(event);
 const user=(await query('SELECT id FROM "User" LIMIT 1')).rows[0];assert.ok(user);
 await query(`UPDATE "Event" SET date=CURRENT_DATE+30,"endDate"=NULL,"startTime"='18:00',"endTime"='23:00',timezone='Africa/Lagos',"isPublished"=true,"listingStatus"='published',"isRecurring"=false WHERE id=$1`,[event.id]);
 const result=await loadLifecycle(event.id);assert.ok(result?.data.startsAt);assert.equal(result.data.timezone,'Africa/Lagos');
 let calendar;await eventCalendar({params:{id:event.id}},{set(){return this;},type(){return this;},send(value){calendar=value;}});assert.match(calendar,/BEGIN:VCALENDAR/);
 const req={userId:user.id};assert.equal((await toggleFavorite(req,event.id,true)).saved,true);
 assert.equal((await toggleFavorite(req,event.id,true)).saved,true);
 assert.equal(Number((await query('SELECT COUNT(*) n FROM "Favorite" WHERE "userId"=$1 AND "eventId"=$2',[user.id,event.id])).rows[0].n),1);
 assert.equal((await toggleFavorite(req,event.id,false)).saved,false);
 await query('UPDATE "Event" SET "isPublished"=false WHERE id=$1',[event.id]);
 assert.equal(await loadLifecycle(event.id),null);
 await assert.rejects(()=>toggleFavorite(req,event.id,true),e=>e.statusCode===404);
 await assert.rejects(()=>toggleFavorite({},event.id,true),e=>e.statusCode===401);
 console.log('PASS: lifecycle data, calendar export, idempotent saved events, unpublished exclusion and authentication');throw rollback;
});}catch(e){if(e!==rollback)throw e;console.log('All event-action fixtures rolled back');}finally{await disconnectDb();}
