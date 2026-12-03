import {awardStampForOrder} from '../gatewav2/organizer.js';
import { query, transaction, createId } from '../../shared/config/db.js';
import { assertCheckin } from '../gatewav2/access.js';

export async function verifyAdmission(req,res){
 try{
  const code=String(req.body?.code||'').trim();if(!code||code.length>200)return res.status(400).json({valid:false,message:'Ticket code is required'});
  const order=(await query(`SELECT o.*,e.title AS "eventTitle",e."listingStatus",e."eventType" FROM "Order" o JOIN "Event" e ON e.id=o."eventId"
    WHERE o."ticketCode"=$1 OR o.id=(SELECT order_id FROM admission_entitlements WHERE token=$1) LIMIT 1`,[code])).rows[0];
  if(!order)return res.status(404).json({valid:false,reason:'not_found',message:'Ticket not found'});
  await assertCheckin(req,order.eventId);
  const result=await transaction(async()=>{
   const fresh=(await query('SELECT status FROM "Order" WHERE id=$1 FOR UPDATE',[order.id])).rows[0];
   if(fresh.status!=='paid'||order.listingStatus==='cancelled')return {valid:false,reason:'unpaid',message:'This ticket is not valid for admission'};
   if(order.eventType==='online')return {valid:false,reason:'online_only',message:'This ticket provides online access only'};
   if(req.body.expectedEventId&&String(req.body.expectedEventId)!==String(order.eventId))return {valid:false,reason:'incorrect_event',message:'This ticket is for a different event'};
   const total=Number((await query(`SELECT COALESCE(SUM(oi.quantity),0)::int total FROM "OrderItem" oi JOIN "TicketType" tt ON tt.id=oi."ticketTypeId" WHERE oi."orderId"=$1 AND COALESCE(tt."deliveryMode",'in_person')<>'online'`,[order.id])).rows[0].total);
   const count=Number((await query('SELECT COUNT(*)::int count FROM "ScanLog" WHERE "orderId"=$1',[order.id])).rows[0].count);
   const exact=(await query('SELECT * FROM admission_entitlements WHERE token=$1 FOR UPDATE',[code])).rows[0];
   if(exact && !(await query(`SELECT 1 FROM "TicketType" WHERE id=$1 AND COALESCE("deliveryMode",'in_person')<>'online'`,[exact.ticket_type_id])).rows.length)return {valid:false,reason:'online_only',message:'This ticket provides online access only'};
   if(count>=total||exact?.checked_in_at||exact&&exact.status!=='valid')return {valid:false,reason:'already_used',message:'Admission already used',scanCount:count,totalQuantity:total,remainingQuantity:Math.max(0,total-count)};
   const entitlement=exact||(await query(`SELECT * FROM admission_entitlements WHERE order_id=$1 AND status='valid' AND checked_in_at IS NULL AND ticket_type_id IN (SELECT id FROM "TicketType" WHERE COALESCE("deliveryMode",'in_person')<>'online') ORDER BY ticket_type_id,ordinal FOR UPDATE LIMIT 1`,[order.id])).rows[0];
   if(entitlement)await query("UPDATE admission_entitlements SET status='used',checked_in_at=now() WHERE id=$1",[entitlement.id]);
   await query(
    'INSERT INTO "ScanLog"(id,"orderId","eventId","scannedBy","offlineScanId") VALUES($1,$2,$3,$4,$5)',
    [createId(),order.id,order.eventId,String(req.userId??req.user?.id),req.body?.offlineScanId||null],
   );
   await awardStampForOrder(order.id);
   return {valid:true,reason:'valid',message:'Admission confirmed',eventTitle:order.eventTitle,fullName:order.fullName,scanCount:count+1,scannedQuantity:count+1,totalQuantity:total,remainingQuantity:Math.max(0,total-count-1),fullyUsed:count+1>=total};
  });res.json(result);
 }catch(e){res.status(e.statusCode||500).json({valid:false,message:e.statusCode?e.message:'Could not verify this ticket. Try again.'});}
}
