import test from 'node:test';
import assert from 'node:assert/strict';
import {runWavi,validateTool,groundedAnswer} from './waviCore.js';
import {getProvider} from './waviProvider.js';
const search={q:null,city:'Lagos',when:'weekend',maxPrice:20000,quantity:1};
test('tools reject unknown writes, unauthorized IDs and forged parameters',()=>{
 for(const [name,args] of [['refund_order',{}],['get_event',{eventId:'secret'}],['search_events',{...search,userId:2}],['search_events',{...search,quantity:0}],['search_events',{...search,maxPrice:-1}]])assert.throws(()=>validateTool(name,args,new Map()));
 assert.deepEqual(validateTool('search_events',search,new Map()),search);
});
test('factual answers cannot contain invented events',()=>{
 assert.throws(()=>groundedAnswer({intent:'results',eventIds:['fake'],clarification:'none'},new Map()));
 const result=groundedAnswer({intent:'unsupported',eventIds:[],clarification:'none'},new Map());
 assert.match(result.message,/payments, refunds/);
});
test('orchestrator calls authoritative services and records real usage',async()=>{
 let calls=0;const usage=[];const event={id:'real',title:'Verified event',startingPrice:1000};
 const provider={respond:async()=>++calls===1?{calls:[{id:'call1',name:'search_events',arguments:JSON.stringify(search)}],usage:{input:20,output:4},state:['opaque']}:{calls:[],data:{intent:'results',eventIds:['real'],clarification:'none'},usage:{input:30,output:6}}};
 const result=await runWavi({provider,message:'Find a Lagos event',services:{search:async args=>{assert.equal(args.city,'Lagos');return{events:[event]};}},onUsage:async u=>usage.push(u)});
 assert.deepEqual(result.events,[event]);assert.equal(usage.length,2);
});
test('tool loops are bounded and use the complex tier only after two rounds',async()=>{
 const models=[];const provider={respond:async req=>{models.push(req.model);return{calls:[{id:'x',name:'search_events',arguments:JSON.stringify(search)}],usage:{},state:[]};}};
 await assert.rejects(runWavi({provider,message:'search',services:{search:async()=>({events:[]})},models:{routine:'small',complex:'large'}}),/planning limit/);
 assert.deepEqual(models,['small','small','large','large']);
});
test('adapter uses Responses API, strict schema, no persistence and server credentials',async()=>{
 const original=global.fetch;let request;
 global.fetch=async(url,init)=>{request={url,...init};return{ok:true,json:async()=>({status:'completed',usage:{input_tokens:12,output_tokens:5},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({intent:'clarify',eventIds:[],clarification:'city'})}]}]})};};
 try{const provider=getProvider({OPENAI_API_KEY:'test-only'});const result=await provider.respond({messages:[{role:'user',content:'hello'}],instructions:'test',tools:[],schema:{type:'object'},model:'test-model'});const body=JSON.parse(request.body);assert.equal(request.url,'https://api.openai.com/v1/responses');assert.equal(body.store,false);assert.equal(body.text.format.strict,true);assert.equal(result.data.clarification,'city');assert.equal(result.usage.input,12);}
 finally{global.fetch=original;}
});
test('adapter fails closed on unavailable providers and incomplete output',async()=>{
 assert.throws(()=>getProvider({WAVI_PROVIDER:'gemini',OPENAI_API_KEY:'test'}));
 const original=global.fetch;global.fetch=async()=>({ok:true,json:async()=>({status:'incomplete',usage:{input_tokens:1,output_tokens:2}})});
 try{await assert.rejects(getProvider({OPENAI_API_KEY:'test'}).respond({messages:[],instructions:'',tools:[],schema:{},model:'test'}),e=>e.code==='incomplete'&&e.usage.output===2);}finally{global.fetch=original;}
});
