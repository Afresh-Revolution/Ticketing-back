import {config} from '../../shared/config/env.js';
import {renderEventCalendar} from './eventCalendar.js';
import {query} from '../../shared/config/db.js';
import {lifecycle} from './eventLifecycle.js';
export async function loadLifecycle(eventId){
 const event=(await query('SELECT *,date::text AS date,"endDate"::text AS "endDate" FROM "Event" WHERE id::text=$1',[String(eventId)])).rows[0];
 if(!event||event.isPublished!==true||['private','invite_only','circle'].includes(event.visibility)||['draft','unpublished'].includes(event.listingStatus))return null;
 const now=new Date();
 const session=event.isRecurring?(await query(`SELECT * FROM "EventSession" WHERE "eventId"=$1 AND status NOT IN ('cancelled','postponed') AND COALESCE("endsAt","startsAt")>$2 ORDER BY "startsAt" LIMIT 1`,[event.id,now])).rows[0]:null;
 if(event.isRecurring&&!session)return {event,data:{serverNow:now.toISOString(),timezone:event.timezone||'Africa/Lagos',status:'schedule_pending',startsAt:null,endsAt:null,next:null,milestones:[]}};
 const tiers=(await query(`SELECT tt.id,tt.name,tt.price,tt.quantity,tt.sales_from,tt.sales_until,GREATEST(0,tt.quantity-
  COALESCE((SELECT SUM(i.quantity) FROM "OrderItem" i JOIN "Order" o ON o.id=i."orderId" WHERE i."ticketTypeId"=tt.id AND (o.status IN ('paid','completed','success','changed','true') OR (o.status IN ('pending','partially_paid') AND o.hold_expires_at>$2))),0)-
  COALESCE((SELECT SUM(w.quantity) FROM "WalkInSale" w WHERE w."eventId"=tt."eventId" AND w."ticketType"=tt.name AND w.status='paid'),0)) AS remaining
  FROM "TicketType" tt WHERE tt."eventId"=$1`,[event.id,now])).rows;
 return {event,data:lifecycle(event,tiers,now,session)};
}

export async function loadLifecycleBatch(eventIds){
 const ids=[...new Set((Array.isArray(eventIds)?eventIds:[]).map(id=>String(id).trim()).filter(id=>id&&id.length<=128))].slice(0,100);
 if(!ids.length)return {};
 const now=new Date();
 const events=(await query(`SELECT e.*,e.date::text AS date,e."endDate"::text AS "endDate"
  FROM "Event" e WHERE e.id::text=ANY($1::text[]) AND e."isPublished"=TRUE
   AND COALESCE(e.visibility,'public') NOT IN ('private','invite_only','circle')
   AND COALESCE(e."listingStatus",'') NOT IN ('draft','unpublished')`,[ids])).rows;
 if(!events.length)return {};
 const recurringIds=events.filter(event=>event.isRecurring).map(event=>String(event.id));
 const sessions=recurringIds.length?(await query(`SELECT DISTINCT ON ("eventId"::text) *
  FROM "EventSession" WHERE "eventId"::text=ANY($1::text[])
   AND status NOT IN ('cancelled','postponed') AND COALESCE("endsAt","startsAt")>$2
  ORDER BY "eventId"::text,"startsAt"`,[recurringIds,now])).rows:[];
 const tiers=(await query(`SELECT tt.id,tt."eventId"::text AS event_id,tt.name,tt.price,tt.quantity,tt.sales_from,tt.sales_until,
  GREATEST(0,tt.quantity-
   COALESCE((SELECT SUM(i.quantity) FROM "OrderItem" i JOIN "Order" o ON o.id=i."orderId"
    WHERE i."ticketTypeId"=tt.id AND (o.status IN ('paid','completed','success','changed','true')
     OR (o.status IN ('pending','partially_paid') AND o.hold_expires_at>$2))),0)-
   COALESCE((SELECT SUM(w.quantity) FROM "WalkInSale" w
    WHERE w."eventId"=tt."eventId" AND w."ticketType"=tt.name AND w.status='paid'),0)) AS remaining
  FROM "TicketType" tt WHERE tt."eventId"::text=ANY($1::text[])`,[events.map(event=>String(event.id)),now])).rows;
 const sessionByEvent=new Map(sessions.map(session=>[String(session.eventId),session]));
 const tiersByEvent=new Map();
 for(const tier of tiers){
  const key=String(tier.event_id),list=tiersByEvent.get(key)||[];
  list.push(tier);tiersByEvent.set(key,list);
 }
 const result={};
 for(const event of events){
  const key=String(event.id),session=sessionByEvent.get(key)||null;
  if(event.isRecurring&&!session){
   result[key]={serverNow:now.toISOString(),timezone:event.timezone||'Africa/Lagos',status:'schedule_pending',startsAt:null,endsAt:null,next:null,milestones:[]};
  }else result[key]=lifecycle(event,tiersByEvent.get(key)||[],now,session);
 }
 return result;
}

export async function eventLifecycle(req,res){
 const result=await loadLifecycle(req.params.id);
 if(!result)return res.status(404).json({error:'Event not found'});
 res.set('Cache-Control','no-store').json(result.data);
}
export async function eventCalendar(req,res){
 const result=await loadLifecycle(req.params.id);
 if(!result)return res.status(404).json({error:'Event not found'});
 if(!result.data.startsAt)return res.status(409).json({error:'The organizer has not confirmed a start time yet'});
 const calendar=renderEventCalendar(result.event,result.data,config.frontendBaseUrl);
 res.set('Cache-Control','no-store').set('Content-Disposition','attachment; filename="gatewav-event.ics"').type('text/calendar').send(calendar);
}
