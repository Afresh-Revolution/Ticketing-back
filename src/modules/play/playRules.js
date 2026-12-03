const kinds=['quiz','general_knowledge','artist_trivia','education','assessment','daily','weekly','sponsored','timed','personality','prediction'];
const rewardKinds=['percentage_discount','fixed_discount','free_ticket','vip_upgrade','merchandise','sponsor','loyalty_points','badge'];
const fail=message=>{throw Object.assign(new Error(message),{statusCode:400});};
const text=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
export function validateQuiz(body){
 if(!text(body.title,160)||!kinds.includes(body.kind))fail('Choose a title and supported quiz type');
 const c=body.config;
 if(!c||!Array.isArray(c.questions)||c.questions.length<1||c.questions.length>50)fail('Add 1–50 questions');
 if(!Number.isInteger(c.timeLimitSeconds)||c.timeLimitSeconds<30||c.timeLimitSeconds>7200)fail('Time limit must be 30–7,200 seconds');
 if(!Number.isInteger(c.maxAttempts)||c.maxAttempts<1||c.maxAttempts>10)fail('Allow 1–10 attempts');
 if(!Number.isInteger(c.passPercent)||c.passPercent<0||c.passPercent>100)fail('Pass percentage must be 0–100');
 if(!['registered','ticket_holder','checked_in'].includes(c.eligibility)||!['public','unlisted'].includes(c.visibility)||typeof c.leaderboard!=='boolean')fail('Choose valid eligibility, visibility and leaderboard settings');
 if(!text(c.rules,3000))fail('Describe the competition rules');
 const opens=Date.parse(c.opensAt),closes=Date.parse(c.closesAt);
 if(!Number.isFinite(opens)||!Number.isFinite(closes)||closes<=opens)fail('Choose a valid publication window');
 const ids=new Set();
 const questions=c.questions.map(q=>{
  if(!text(q.id,80)||ids.has(q.id)||!text(q.prompt,1000))fail('Questions need unique IDs and a prompt');ids.add(q.id);
  if(!Array.isArray(q.options)||q.options.length<2||q.options.length>8||q.options.some(o=>!text(o,300))||new Set(q.options).size!==q.options.length)fail('Each question needs 2–8 distinct answer options');
  if(!Number.isInteger(q.correctIndex)||q.correctIndex<0||q.correctIndex>=q.options.length||!Number.isInteger(q.points)||q.points<1||q.points>100)fail('Choose the correct answer and 1–100 points');
  return {id:q.id,prompt:q.prompt.trim(),options:q.options.map(o=>o.trim()),correctIndex:q.correctIndex,points:q.points};
 });
 if(['personality','prediction'].includes(body.kind)&&c.passPercent!==0)fail('Personality and prediction activities cannot use a scored pass threshold');
 return {title:body.title.trim(),kind:body.kind,config:{questions,timeLimitSeconds:c.timeLimitSeconds,maxAttempts:c.maxAttempts,passPercent:c.passPercent,eligibility:c.eligibility,visibility:c.visibility,leaderboard:c.leaderboard,rules:c.rules.trim(),opensAt:new Date(opens).toISOString(),closesAt:new Date(closes).toISOString(),sponsor:typeof c.sponsor==='string'?c.sponsor.trim().slice(0,160):null}};
}
export function publicQuiz(row){const {questions,...config}=row.config;return {id:row.id,eventId:row.event_id,title:row.title,kind:row.kind,status:row.status,revision:row.revision,config,questionCount:questions.length};}
export function publicAttempt(row){return {id:row.id,quizId:row.quiz_id,startedAt:row.started_at,expiresAt:row.expires_at,serverNow:new Date().toISOString(),submitted:!!row.submitted_at,questions:row.snapshot.questions.map(({correctIndex,...q})=>q),result:row.result||null};}
export function scoreAttempt(config,answers,kind='quiz'){
 if(!answers||typeof answers!=='object'||Array.isArray(answers)||Object.keys(answers).some(id=>!config.questions.some(q=>q.id===id)))fail('Answers must reference this attempt’s questions');
 let score=0,maxScore=0;
 for(const q of config.questions){const value=answers[q.id];if(value!==undefined&&(!Number.isInteger(value)||value<0||value>=q.options.length))fail('Invalid answer option');maxScore+=q.points;if(value===q.correctIndex)score+=q.points;}
 const unscored=['personality','prediction'].includes(kind);
 return {score:unscored?0:score,maxScore:unscored?0:maxScore,percent:unscored?null:Math.floor(score*100/maxScore),passed:unscored?false:Object.keys(answers).length===config.questions.length&&score*100>=config.passPercent*maxScore,completed:Object.keys(answers).length===config.questions.length,kind};
}
export function validateReward(body){
 if(!rewardKinds.includes(body.kind)||!text(body.title,160)||!text(body.terms,3000))fail('Choose a reward type, title and fulfillment terms');
 if(!Number.isInteger(body.quantity)||body.quantity<1||body.quantity>100000)fail('Reward quantity must be 1–100,000');
 for(const key of ['unitCostMinor','budgetMinor'])if(!Number.isSafeInteger(body[key])||body[key]<0||body[key]>10000000000)fail('Use valid integer kobo amounts');
 if(body.unitCostMinor*body.quantity>body.budgetMinor)fail('The funded budget must cover all reward units');
 if(!Number.isFinite(Date.parse(body.expiresAt))||Date.parse(body.expiresAt)<=Date.now())fail('Choose a future reward expiry');
 if(typeof body.active!=='boolean')fail('Choose whether claims are enabled');
 let fulfillmentData={};
 if(['percentage_discount','fixed_discount'].includes(body.kind)){
  const discountType=body.kind==='percentage_discount'?'percentage':'fixed';
  const discountValue=body.discountValue;
  if(!Number.isInteger(discountValue)||discountValue<1||(discountType==='percentage'&&discountValue>100)||discountValue>1000000000)fail(discountType==='percentage'?'Percentage discount must be 1–100':'Fixed discount must be a positive whole amount');
  fulfillmentData={discountType,discountValue};
 }
 return {...body,fulfillmentData};
}
