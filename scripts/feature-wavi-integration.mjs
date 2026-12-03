import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {query,transaction,disconnectDb} from '../src/shared/config/db.js';
import router from '../src/modules/wavi/waviRoutes.js';
const rollback=new Error('ROLLBACK_TEST');
const originalFetch=global.fetch;
const saved=Object.fromEntries(['WAVI_ENABLED','WAVI_PLAY_DRAFTS_ENABLED','OPENAI_API_KEY','WAVI_USER_DAILY_REQUESTS'].map(k=>[k,process.env[k]]));
async function invoke(path,method,req){
 const route=router.stack.find(x=>x.route?.path===path&&x.route.methods[method]).route;
 const res={statusCode:200,status(code){this.statusCode=code;return this;},set(){return this;},json(body){this.body=body;return this;}};
 await route.stack.at(-1).handle(req,res,e=>{throw e;});return res;
}
try{await transaction(async()=>{
 const user=(await query('SELECT id FROM "User" LIMIT 1')).rows[0];assert.ok(user);
 const event=(await query('SELECT id FROM "Event" LIMIT 1')).rows[0];assert.ok(event);
 const fixtureTitle='WAVI QA '+randomUUID();
 await query(`UPDATE "Event" SET title=$2,date=CURRENT_DATE+30,"endDate"=NULL,"startTime"='18:00',"endTime"='23:00',timezone='Africa/Lagos',"isPublished"=true,"listingStatus"='published',"isRecurring"=false WHERE id=$1`,[event.id,fixtureTitle]);
 process.env.WAVI_ENABLED='true';process.env.OPENAI_API_KEY='mock-only';process.env.WAVI_USER_DAILY_REQUESTS='1000';
 let calls=0;
 global.fetch=async(url,init)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');calls++;
  const request=JSON.parse(init.body);
  const hasResult=request.input.some(x=>x.type==='function_call_output');
  const output=hasResult?[{type:'message',content:[{type:'output_text',text:JSON.stringify({intent:'results',eventIds:[String(event.id)],clarification:'none'})}]}]:[{type:'function_call',call_id:'mock-search',name:'search_events',arguments:JSON.stringify({q:fixtureTitle,city:null,when:null,maxPrice:null,quantity:1})}];
  return{ok:true,json:async()=>({status:'completed',output,usage:{input_tokens:20,output_tokens:10}})};
 };
 const body={message:'Find an event',requestId:randomUUID(),conversationId:randomUUID()};
 let response=await invoke('/chat','post',{userId:user.id,body});assert.equal(response.statusCode,200,JSON.stringify(response.body));assert.equal(response.body.events[0].id,String(event.id));assert.equal(calls,2);
 response=await invoke('/chat','post',{userId:user.id,body});assert.equal(response.statusCode,200);assert.equal(calls,2);
 await query('UPDATE "Event" SET "isPublished"=false WHERE id=$1',[event.id]);
 response=await invoke('/chat','post',{userId:user.id,body});assert.equal(response.body.events.length,0);assert.equal(calls,2);
 response=await invoke('/chat','post',{userId:user.id,body:{...body,message:'Different request'}});assert.equal(response.statusCode,409);
 response=await invoke('/chat','post',{body});assert.equal(response.statusCode,401);
 const row=(await query('SELECT * FROM wavi_requests WHERE user_id=$1 AND request_key=$2',[user.id,body.requestId])).rows[0];assert.equal(row.input_tokens,40);assert.equal(row.output_tokens,20);assert.equal(row.tool_count,1);
 await invoke('/history','delete',{userId:user.id});
 const cleared=(await query('SELECT message,response FROM wavi_requests WHERE id=$1',[row.id])).rows[0];assert.equal(cleared.message,null);assert.equal(cleared.response,null);
 // watchlist controls integration: authenticated SQL retrieval, no subscription writes by the model.
 await query(`UPDATE "Event" SET "isPublished"=true WHERE id=$1`,[event.id]);
 await query(`INSERT INTO event_reminders(id,user_id,event_id,lead_minutes,created_at) VALUES($1,$2,$3,60,now()+interval '1 day') ON CONFLICT(user_id,event_id) DO UPDATE SET status='active',created_at=now()+interval '1 day'`,[randomUUID(),String(user.id),String(event.id)]);
 global.fetch=async(url,init)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');const request=JSON.parse(init.body);
  const hasResult=request.input.some(x=>x.type==='function_call_output');
  const output=hasResult?[{type:'message',content:[{type:'output_text',text:JSON.stringify({intent:'results',eventIds:[String(event.id)],clarification:'none'})}]}]:[{type:'function_call',call_id:'mock-list',name:'list_watchlist',arguments:'{"page":1}'}];
  return {ok:true,json:async()=>({status:'completed',output,usage:{input_tokens:20,output_tokens:10}})};
 };
 const watched=await invoke('/chat','post',{userId:user.id,body:{message:'Manage my watchlist',requestId:randomUUID(),conversationId:randomUUID()}});
 assert.equal(watched.statusCode,200,JSON.stringify(watched.body));assert.equal(watched.body.watchlistManagement,true);assert.equal(watched.body.events[0].id,String(event.id));
 // Organizer quiz generation remains opt-in, unpublished, review-required and idempotent.
 process.env.WAVI_PLAY_DRAFTS_ENABLED='true';
 let draftCalls=0;
 global.fetch=async(url,init)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');draftCalls++;
  return{ok:true,json:async()=>({status:'completed',usage:{input_tokens:80,output_tokens:40},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({title:'Event facts quiz',questions:[
   {prompt:'What is the event called?',options:[fixtureTitle,'Unrelated event'],correctIndex:0,points:1},
   {prompt:'Which city hosts it?',options:[String(event.city||'Lagos'),'Another city'],correctIndex:0,points:1},
   {prompt:'Which activity is listed?',options:['Live event','Unlisted activity'],correctIndex:0,points:1}
  ]})}]}]})};
 };
 const draftBody={requestId:randomUUID(),conversationId:randomUUID(),brief:'Use only event facts',kind:'quiz',config:{
  questions:[],timeLimitSeconds:300,maxAttempts:1,passPercent:70,eligibility:'registered',visibility:'public',leaderboard:false,
  rules:'Participation is free. One entry per person.',opensAt:new Date().toISOString(),closesAt:new Date(Date.now()+7*86400000).toISOString(),sponsor:null
 }};
 const organizer={userId:user.id,userRole:'superadmin',body:draftBody};
 const generated=await invoke('/play-drafts/events/:eventId','post',{...organizer,params:{eventId:String(event.id)}});
 assert.equal(generated.statusCode,201,JSON.stringify(generated.body));assert.equal(generated.body.reviewRequired,true);
 assert.equal(generated.body.draft.status,'draft');assert.equal(generated.body.draft.config.questions.length,3);assert.equal(draftCalls,1);
 const replay=await invoke('/play-drafts/events/:eventId','post',{...organizer,params:{eventId:String(event.id)}});
 assert.equal(replay.statusCode,200);assert.equal(replay.body.draft.id,generated.body.draft.id);assert.equal(draftCalls,1);
 const changed=await invoke('/play-drafts/events/:eventId','post',{...organizer,body:{...draftBody,config:{...draftBody.config,maxAttempts:2}},params:{eventId:String(event.id)}});
 assert.equal(changed.statusCode,409);assert.equal(draftCalls,1);
 const persisted=(await query('SELECT status,input_tokens,output_tokens FROM wavi_requests WHERE user_id=$1 AND request_key=$2',[user.id,draftBody.requestId])).rows[0];
 assert.equal(persisted.status,'completed');assert.equal(persisted.input_tokens,80);assert.equal(persisted.output_tokens,40);
 const quiz=(await query('SELECT status FROM play_quizzes WHERE id=$1',[generated.body.draft.id])).rows[0];assert.equal(quiz.status,'draft');
 console.log('PASS: discovery, watchlist read, idempotent unpublished Play draft, WAVI request/usage audit; provider mocked.');throw rollback;
});}catch(e){if(e!==rollback)throw e;console.log('All WAVI fixtures rolled back.');}finally{global.fetch=originalFetch;for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await disconnectDb();}
