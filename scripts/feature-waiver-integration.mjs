import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {query,transaction,disconnectDb} from '../src/shared/config/db.js';
import {eventPlatformFee,organizerWaiverStatus} from '../src/modules/promotions/waiverService.js';
const rollback=new Error('ROLLBACK_FIXTURE');
try{await transaction(async()=>{
 const schema='waiver_test_'+randomUUID().replaceAll('-','');await query(`CREATE SCHEMA "${schema}"`);await query(`SET LOCAL search_path TO "${schema}",public`);
 await query(`CREATE TABLE "User"(id TEXT PRIMARY KEY,email TEXT);CREATE TABLE "Event"(id TEXT PRIMARY KEY,"createdBy" INTEGER,"isPublished" BOOLEAN,"createdAt" TIMESTAMPTZ DEFAULT now());CREATE TABLE "Withdrawal"(id TEXT,status TEXT,"platformFee" NUMERIC,"grossAmount" NUMERIC);`);
 const sql=readFileSync(new URL('../db/migrations/035_first_event_waiver.sql',import.meta.url),'utf8').trim().replace(/^BEGIN;/,'').replace(/COMMIT;$/,'');await query(sql);
 await query(`INSERT INTO "User" VALUES('1','one@example.test'),('2','two@example.test'),('3','three@example.test');UPDATE first_event_policy SET enabled=true,starts_at=now()-interval '1 day',expires_at=now()+interval '1 day';INSERT INTO first_event_eligibility(user_id,identity_hash,approved,reason,reviewed_by) VALUES('1','identity1',true,'Verified fixture identity','99'),('2','identity2',true,'Verified fixture identity','99'),('3','identity3',true,'Verified fixture identity','99');`);
 await query(`INSERT INTO "Event"(id,"createdBy","isPublished") VALUES('first',1,false)`);assert.equal((await query('SELECT count(*) FROM first_event_redemptions')).rows[0].count,'0');
 await query(`UPDATE "Event" SET "isPublished"=true WHERE id='first'`);assert.equal((await eventPlatformFee('first',20000)).platformFee,0);
 await query(`INSERT INTO "Event"(id,"createdBy","isPublished") VALUES('second',1,true)`);assert.equal((await eventPlatformFee('second',20000)).platformFee,3000);assert.equal((await organizerWaiverStatus('1')).returnedAfterBenefit,true);
 await query(`UPDATE "Event" SET "isPublished"=false WHERE id='first';UPDATE "Event" SET "isPublished"=true WHERE id='first'`);assert.equal((await query("SELECT count(*) FROM first_event_redemptions WHERE user_id='1'")).rows[0].count,'1');
 await query(`UPDATE "Event" SET "createdBy"=2 WHERE id='first'`);assert.equal((await eventPlatformFee('first',20000)).platformFee,3000);await query(`UPDATE "Event" SET "createdBy"=1 WHERE id='first'`);
 await query(`INSERT INTO "Withdrawal"(id,status,"platformFee","grossAmount",waived_fee,waiver_event_id) VALUES('w1','completed',0,20000,3000,'first'),('w2','rejected',0,10000,1500,'first')`);assert.equal((await organizerWaiverStatus('1')).savings.realized,3000);
 await query(`DELETE FROM "Event" WHERE id='first';INSERT INTO "Event"(id,"createdBy","isPublished") VALUES('third',1,true)`);assert.equal((await eventPlatformFee('third',20000)).platformFee,3000);
 await query(`UPDATE first_event_policy SET expires_at=now()-interval '1 hour';INSERT INTO "Event"(id,"createdBy","isPublished") VALUES('expired',2,true)`);assert.equal((await eventPlatformFee('expired',20000)).platformFee,3000);
 await query(`UPDATE first_event_policy SET expires_at=now()+interval '1 day',enabled=false;INSERT INTO "Event"(id,"createdBy","isPublished") VALUES('disabled',3,true)`);assert.equal((await eventPlatformFee('disabled',20000)).platformFee,3000);
 console.log('PASS: first-publication redemption, no repeat benefit, republishing/deletion resistance, ownership changes, expiry, disabled policy, savings and repeat-organizer reporting.');throw rollback;
});}catch(e){if(e!==rollback)throw e;console.log('Isolated schema and all waiver fixtures rolled back. No payouts or messages sent.');}finally{await disconnectDb();}
