import test from 'node:test';
import assert from 'node:assert/strict';
import {reminderDecision,validateReminder} from './reminderRules.js';
const now=new Date('2026-12-03T10:00:00Z');
const data={startsAt:'2026-12-10T10:00:00Z',status:'tickets_available',minPrice:1000,purchasable:true,milestones:[{kind:'sales_close',label:'Early bird sales close',at:'2026-12-04T09:00:00Z'}]};
const reminder={lead_minutes:60,notify_price:true,notify_availability:true,notify_sales:true,snapshot:{minPrice:1500,purchasable:false}};
test('watchlist alerts use changed authoritative values and real sales deadlines',()=>assert.deepEqual(reminderDecision(reminder,data,now).actions.map(a=>a.kind),['price_changed','tickets_available','sales_closing']));
test('watchlist alerts require explicit opt-in',()=>assert.deepEqual(reminderDecision({...reminder,notify_price:false,notify_availability:false,notify_sales:false},data,now).actions,[]));
test('initial snapshots and unknown prices do not invent changes',()=>{
 assert.deepEqual(reminderDecision({...reminder,snapshot:{},notify_sales:false},data,now).actions,[]);
 assert.equal(reminderDecision(reminder,{...data,minPrice:null},now).actions.some(a=>a.kind==='price_changed'),false);
});
test('cancelled and completed events do not generate marketing alerts',()=>{
 for(const status of ['cancelled','postponed','completed'])assert.deepEqual(reminderDecision(reminder,{...data,status},now).actions,[]);
});
test('repeated checks have stable deduplication versions',()=>assert.deepEqual(reminderDecision(reminder,data,now).actions,reminderDecision(reminder,data,new Date(now.getTime()+60000)).actions));
test('legacy clients default to no watchlist marketing opt-in',()=>{
 assert.equal(validateReminder({leadMinutes:60,pushEnabled:false,notifyChanges:true}).notifyPrice,false);
 assert.throws(()=>validateReminder({leadMinutes:60,pushEnabled:false,notifyChanges:true,notifyPrice:'yes'}));
});
