import test from 'node:test';
import assert from 'node:assert/strict';
import {runWavi,validateTool} from './waviCore.js';
import {generateWithdrawalTransferReference} from '../../shared/services/paystack.service.js';
test('watchlist tools reject identity injection and unverified event IDs',()=>{
 assert.throws(()=>validateTool('list_watchlist',{page:1,userId:'other'},new Map()));
 assert.throws(()=>validateTool('manage_watchlist',{eventId:'private'},new Map()));
 assert.throws(()=>validateTool('list_watchlist',{page:0},new Map()));
 assert.deepEqual(validateTool('list_watchlist',{page:1},new Map()),{page:1});
});
test('watchlist service is user scoped and management only renders controls',async()=>{
 const event={id:'mine',title:'My event'};let step=0,reads=0;
 const provider={respond:async()=>{
  step++;
  if(step===1)return {calls:[{id:'list',name:'list_watchlist',arguments:'{"page":1}'}],usage:{},state:[]};
  if(step===2)return {calls:[{id:'manage',name:'manage_watchlist',arguments:'{"eventId":"mine"}'}],usage:{},state:[]};
  return {calls:[],usage:{},data:{intent:'results',eventIds:['mine'],clarification:'none'}};
 }};
 const result=await runWavi({provider,message:'Manage my watchlist',services:{watchlist:async page=>{reads++;assert.equal(page,1);return {events:[event]};},event:async id=>{assert.equal(id,'mine');return event;}}});
 assert.equal(reads,1);assert.equal(result.watchlistManagement,true);assert.match(result.message,/Nothing changes until you save/);assert.deepEqual(result.events,[event]);
});
test('withdrawal references are stable across retries and distinguish punctuation',()=>{
 assert.equal(generateWithdrawalTransferReference('withdrawal-1'),generateWithdrawalTransferReference('withdrawal-1'));
 assert.notEqual(generateWithdrawalTransferReference('withdrawal-1'),generateWithdrawalTransferReference('withdrawal1'));
 assert.throws(()=>generateWithdrawalTransferReference(''));
});
