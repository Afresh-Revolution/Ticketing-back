import test from 'node:test';
import assert from 'node:assert/strict';
import {runWavi,validateTool,groundedAnswer,generateQuizDraft} from './waviCore.js';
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
test('WAVI quiz generation returns a bounded organizer-review draft and records usage',async()=>{
 let request,recorded;
 const generated={title:'Local music quiz',questions:[
  {prompt:'Which instrument is named in the event details?',options:['Drums','Violin'],correctIndex:0,points:2},
  {prompt:'Which event activity is described?',options:['Live music','Swimming'],correctIndex:0,points:1},
  {prompt:'What kind of artists are mentioned?',options:['Local artists','Astronauts'],correctIndex:0,points:1}
 ]};
 const provider={respond:async value=>{request=value;return{data:generated,usage:{input:80,output:40},calls:[]};}};
 const result=await generateQuizDraft({provider,event:{title:'Music night',description:'Live drums and local artists.'},kind:'quiz',brief:'Focus on the music',onUsage:async usage=>{recorded=usage;}});
 assert.equal(result.title,generated.title);
 assert.equal(result.questions[0].id,'wavi_q_1');
 assert.equal(request.tools.length,0);
 assert.match(request.instructions,/draft only/i);
 assert.deepEqual(recorded,{input:80,output:40});
});
test('WAVI quiz generation rejects malformed answers and unscored activity types',async()=>{
 const provider={respond:async()=>({data:{title:'Bad',questions:[]},usage:{},calls:[]})};
 await assert.rejects(generateQuizDraft({provider,event:{title:'Event'},kind:'quiz',brief:''}),/3–20 questions/);
 await assert.rejects(generateQuizDraft({provider,event:{title:'Event'},kind:'prediction',brief:''}),/scored quiz types/);
});
test('WAVI quiz generation records usage when the provider fails after billing',async()=>{
 let recorded;
 const error=Object.assign(new Error('provider failed'),{usage:{input:7,output:3}});
 await assert.rejects(generateQuizDraft({provider:{respond:async()=>{throw error;}},event:{title:'Event'},kind:'quiz',onUsage:async usage=>{recorded=usage;}}),/provider failed/);
 assert.deepEqual(recorded,{input:7,output:3});
});
