import test from 'node:test';
import assert from 'node:assert/strict';
import {validateQuiz,publicQuiz,publicAttempt,scoreAttempt,validateReward} from './playRules.js';
const config=()=>({questions:[{id:'q1',prompt:'Which is correct?',options:['First','Second'],correctIndex:1,points:3}],timeLimitSeconds:60,maxAttempts:1,passPercent:70,eligibility:'registered',visibility:'public',leaderboard:false,rules:'Free participation.',opensAt:'2026-01-01T00:00:00Z',closesAt:'2027-01-01T00:00:00Z'});
test('public quiz and attempt payloads never reveal answer keys',()=>{
 const row={id:'q',config:config()};assert.equal(JSON.stringify(publicQuiz(row)).includes('correctIndex'),false);
 assert.equal(JSON.stringify(publicAttempt({snapshot:config()})).includes('correctIndex'),false);
});
test('scoring ignores client scores and rejects unknown or invalid options',()=>{
 assert.equal(scoreAttempt(config(),{q1:1}).score,3);assert.equal(scoreAttempt(config(),{q1:0}).passed,false);
 assert.throws(()=>scoreAttempt(config(),{q1:1,score:999}));assert.throws(()=>scoreAttempt(config(),{q1:5}));
 assert.equal(scoreAttempt({...config(),passPercent:0},{}).passed,false);
});
test('unscored personality and prediction activities cannot qualify for prizes',()=>{
 for(const kind of ['personality','prediction']){const result=scoreAttempt(config(),{q1:1},kind);assert.equal(result.passed,false);assert.equal(result.percent,null);}
});
test('quiz validation bounds attempts, time, options and dates',()=>{
 const body={title:'Trivia',kind:'quiz',config:config()};assert.equal(validateQuiz(body).title,'Trivia');
 for(const change of [{maxAttempts:0},{timeLimitSeconds:1},{passPercent:101},{closesAt:'invalid'},{questions:[]}])assert.throws(()=>validateQuiz({...body,config:{...config(),...change}}));
 assert.throws(()=>validateQuiz({...body,kind:'paid_random_prize'}));
});
test('reward budget covers inventory and money is integer kobo',()=>{
 const reward={kind:'merchandise',title:'T-shirt',terms:'Collect at the event desk',quantity:2,unitCostMinor:10000,budgetMinor:20000,expiresAt:new Date(Date.now()+86400000).toISOString(),active:true};
 assert.equal(validateReward(reward).quantity,2);assert.throws(()=>validateReward({...reward,budgetMinor:19999}));assert.throws(()=>validateReward({...reward,unitCostMinor:1.5}));
});
test('discount rewards require bounded coupon values',()=>{
 const reward={kind:'percentage_discount',title:'Quiz discount',terms:'One use by the qualifying account',quantity:1,unitCostMinor:10000,budgetMinor:10000,expiresAt:new Date(Date.now()+86400000).toISOString(),active:true,discountValue:15};
 assert.deepEqual(validateReward(reward).fulfillmentData,{discountType:'percentage',discountValue:15});
 assert.throws(()=>validateReward({...reward,discountValue:101}));
 assert.throws(()=>validateReward({...reward,kind:'fixed_discount',discountValue:0}));
 assert.deepEqual(validateReward({...reward,kind:'fixed_discount',discountValue:2500}).fulfillmentData,{discountType:'fixed',discountValue:2500});
});
