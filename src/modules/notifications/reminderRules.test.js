import test from 'node:test';
import assert from 'node:assert/strict';
import {allowedDeliveryTime,reminderDecision,validateReminder} from './reminderRules.js';
test('quiet hours respect Lagos overnight boundaries',()=>{
 const prefs={quiet_start:22,quiet_end:8,timezone:'Africa/Lagos'};
 assert.equal(allowedDeliveryTime(new Date('2026-12-02T22:30:00Z'),prefs).toISOString(),'2026-12-03T07:00:00.000Z');
 assert.equal(allowedDeliveryTime(new Date('2026-12-02T12:30:00Z'),prefs).toISOString(),'2026-12-02T12:30:00.000Z');
});
test('quiet hours use timezone daylight savings transitions',()=>{
 const result=allowedDeliveryTime(new Date('2026-11-01T04:30:00Z'),{quiet_start:22,quiet_end:8,timezone:'America/New_York'});
 assert.equal(result.toISOString(),'2026-11-01T13:00:00.000Z');
});
test('reminders distinguish schedule changes, cancellation and deadlines',()=>{
 const now=new Date('2026-12-02T12:00:00Z'),data={startsAt:'2026-12-02T13:00:00Z',status:'upcoming',timezone:'Africa/Lagos'},r={lead_minutes:60,notify_changes:true,snapshot:{startsAt:'2026-12-02T14:00:00Z',status:'upcoming'}};
 assert.deepEqual(reminderDecision(r,data,now).actions.map(x=>x.kind),['schedule_changed','event_reminder']);
 const cancelled=reminderDecision(r,{...data,status:'cancelled'},now);assert.equal(cancelled.complete,true);assert.deepEqual(cancelled.actions.map(x=>x.kind),['cancelled']);
 assert.equal(reminderDecision(r,data,new Date('2026-12-02T14:00:00Z')).actions.some(x=>x.kind==='event_reminder'),false);
});
test('reminder input requires explicit booleans and supported lead times',()=>{
 assert.throws(()=>validateReminder({leadMinutes:15,pushEnabled:false,notifyChanges:true}));
 assert.throws(()=>validateReminder({leadMinutes:60,pushEnabled:'true',notifyChanges:true}));
 assert.equal(validateReminder({leadMinutes:1440,pushEnabled:false,notifyChanges:true}).leadMinutes,1440);
});
