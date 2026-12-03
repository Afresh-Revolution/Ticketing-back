import test from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE_URL='postgres://test:test@127.0.0.1:1/test';
const {pool}=await import('../../shared/config/db.js');
const {reviewWithdrawal}=await import('./admin.controller.js');
test('concurrent reviews re-read the exact request after locking and only one changes it',async t=>{
 let state='pending',updates=0,held=false;const waiting=[];const statements=[];
 t.mock.method(pool,'connect',async()=>{
  let owns=false;
  return {release(){},async query(sql,params=[]){
   statements.push(sql);
   if(sql.includes('pg_advisory_xact_lock')){
    if(held)await new Promise(resolve=>waiting.push(resolve));
    held=true;owns=true;return {rows:[]};
   }
   if(sql==='COMMIT'||sql==='ROLLBACK'){
    if(owns){owns=false;held=false;waiting.shift()?.();}return {rows:[]};
   }
   if(sql.includes('SELECT w.*, u.name'))return {rows:[{id:'withdrawal-1',eventId:'event-1',userId:'7',status:state,grossAmount:1000,platformFee:0,netAmount:1000,admin_email:null}]};
   if(sql.includes('information_schema.columns'))return {rows:[{column_name:'status',data_type:'text'}]};
   if(sql.startsWith('UPDATE "Withdrawal" SET')){
    assert.match(sql,/id::text=.*AND status='pending'/);assert.equal(params.at(-1),'withdrawal-1');
    if(state!=='pending')return {rows:[]};updates++;state=params[0];return {rows:[{id:'withdrawal-1',eventId:'event-1',status:state,grossAmount:1000,platformFee:0,netAmount:1000}]};
   }
   return {rows:[],rowCount:0};
  }};
 });
 t.mock.method(global,'fetch',async()=>{throw new Error('No network is permitted in this test');});
 const response=()=>({statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}});
 const a=response(),b=response(),req={user:{id:1,role:'superadmin'},userId:1,params:{withdrawalId:'withdrawal-1'},body:{action:'disapprove'}};
 await Promise.all([reviewWithdrawal(req,a),reviewWithdrawal(req,b)]);
 assert.deepEqual([a.statusCode,b.statusCode].sort(),[200,409]);assert.equal(updates,1);assert.equal(state,'rejected');
 assert.equal(statements.filter(sql=>sql.includes('pg_advisory_xact_lock')).length,2);
});
