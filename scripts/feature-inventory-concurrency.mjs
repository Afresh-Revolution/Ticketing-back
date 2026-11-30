import assert from 'node:assert/strict';import crypto from 'node:crypto';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';
const {getPool,disconnectDb}=await import(pathToFileURL(resolve('src/shared/config/db.js')));
const pool=getPool();const a=await pool.connect();const b=await pool.connect();
const schema=`gatewav_test_${crypto.randomBytes(8).toString('hex')}`;
assert.match(schema,/^gatewav_test_[a-f0-9]{16}$/);
try{
 await a.query(`CREATE SCHEMA "${schema}"`);
 await a.query(`SET search_path TO "${schema}"`);await b.query(`SET search_path TO "${schema}"`);
 await a.query(`CREATE TABLE "TicketType"(id text primary key,"eventId" text,name text,quantity int);
 CREATE TABLE "Order"(id text primary key,"eventId" text,status text,hold_expires_at timestamptz,access_token_hash text,"totalAmount" numeric);
 CREATE TABLE "OrderItem"(id text primary key,"orderId" text,"ticketTypeId" text,quantity int);
 CREATE TABLE "WalkInSale"(id text primary key,"eventId" text,"ticketType" text,status text,quantity int);
 CREATE TABLE payment_attempts(order_id text,status text,amount_minor bigint);
 INSERT INTO "TicketType" VALUES('tier','event','General',1);`);
 await a.query(readFileSync('db/migrations/028_inventory_guards.sql','utf8'));
 await a.query('BEGIN');await b.query('BEGIN');
 await a.query(`INSERT INTO "Order" VALUES('one','event','pending',now()+interval '30 minutes',NULL,20000)`);
 await a.query(`INSERT INTO "OrderItem" VALUES('item-one','one','tier',1)`);
 let secondFinished=false;
 const second=b.query(`INSERT INTO "Order" VALUES('two','event','pending',now()+interval '30 minutes',NULL,20000)`).then(()=>{secondFinished=true;});
 await new Promise(r=>setTimeout(r,150));assert.equal(secondFinished,false,'Second channel must wait for the first inventory transaction');
 await a.query('COMMIT');await second;
 await assert.rejects(b.query(`INSERT INTO "OrderItem" VALUES('item-two','two','tier',1)`),/Ticket capacity exceeded/);
 await b.query('ROLLBACK');
 assert.equal(Number((await a.query('SELECT SUM(quantity) n FROM "OrderItem"')).rows[0].n),1);
 console.log('PASS: simultaneous checkout channels serialize and cannot reserve the last ticket twice');
}finally{
 await a.query('ROLLBACK').catch(()=>{});await b.query('ROLLBACK').catch(()=>{});
 await a.query('RESET search_path');await b.query('RESET search_path');
 await a.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
 a.release();b.release();await disconnectDb();console.log('Isolated test schema removed');
}
