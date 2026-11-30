import assert from 'node:assert/strict';
import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';
const at=p=>import(pathToFileURL(resolve(p)));
const {disconnectDb,query,transaction}=await at('src/shared/config/db.js');
const {searchEvents,publicEventDetail}=await at('src/modules/gatewav2/discover.js');
const rollback=new Error('rollback');
try{
 const page=await searchEvents({page:1,pageSize:2});assert.ok(Array.isArray(page.events));assert.ok(page.total>=page.events.length);
 if(page.total>2){const next=await searchEvents({page:2,pageSize:2});assert.ok(!next.events.some(e=>page.events.some(p=>p.id===e.id)));}
 await transaction(async()=>{
  const fixture=(await query('SELECT e.id,tt.id tier FROM "Event" e JOIN "TicketType" tt ON tt."eventId"=e.id LIMIT 1')).rows[0];assert.ok(fixture);
  await query(`UPDATE "Event" SET date=CURRENT_DATE+30,"endDate"=NULL,"isPublished"=true,"listingStatus"='published',"isRecurring"=false WHERE id=$1`,[fixture.id]);
  await query('UPDATE "TicketType" SET quantity=1000000,price=5000 WHERE "eventId"=$1',[fixture.id]);
  const strict=await searchEvents({ids:fixture.id,maxPrice:5000,priceComparison:'lt'});assert.equal(strict.total,0);
  const inclusive=await searchEvents({ids:fixture.id,maxPrice:5000,priceComparison:'lte'});assert.equal(inclusive.total,1);
  await query('UPDATE "Event" SET "isPublished"=false WHERE id=$1',[fixture.id]);assert.equal(await publicEventDetail(fixture.id),null);
  console.log('PASS: discovery query, pagination, strict/inclusive budgets and unpublished access');throw rollback;
 });
}catch(e){if(e!==rollback)throw e;console.log('Discovery fixtures rolled back');}
finally{await disconnectDb();}
