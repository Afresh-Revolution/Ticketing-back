import test from 'node:test';import assert from 'node:assert/strict';import {lifecycle} from './eventLifecycle.js';
const event={date:'2026-12-01',startTime:'18:00',endTime:'22:00',timezone:'Africa/Lagos',listingStatus:'published'};
test('countdown uses authoritative Lagos timestamps and exact live/end boundaries',()=>{
 const tiers=[{name:'General',quantity:100,remaining:50}];
 assert.equal(lifecycle(event,tiers,new Date('2026-12-01T16:30Z')).status,'starting_soon');
 assert.equal(lifecycle(event,tiers,new Date('2026-12-01T17:00Z')).status,'live');
 assert.equal(lifecycle(event,tiers,new Date('2026-12-01T21:00Z')).status,'completed');
});
test('cancelled events have no countdown and scarcity comes from real inventory',()=>{
 assert.equal(lifecycle({...event,listingStatus:'cancelled'},[],new Date()).next,null);
 assert.equal(lifecycle(event,[{quantity:100,remaining:0}],new Date('2026-11-01')).status,'sold_out');
 assert.equal(lifecycle(event,[{quantity:100,remaining:9}],new Date('2026-11-01')).status,'almost_sold_out');
 assert.equal(lifecycle(event,[],new Date('2026-11-01')).status,'coming_soon');
});
test('sales milestones and overnight dates are preserved',()=>{
 const result=lifecycle({...event,startTime:'11:00 PM',endTime:'02:00'},[{name:'Early',quantity:10,remaining:10,sales_from:'2026-11-30T12:00Z'}],new Date('2026-11-29'));
 assert.equal(result.next.kind,'sales_open');assert.equal(result.status,'sales_opening_soon');
 assert.equal(result.endsAt,'2026-12-02T01:00:00.000Z');
});
test('IANA timezone handles DST and missing times do not invent a start',()=>{
 const result=lifecycle({...event,date:'2026-07-01',timezone:'America/New_York'},[],new Date('2026-06-01'));
 assert.equal(result.startsAt,'2026-07-01T22:00:00.000Z');
 assert.equal(lifecycle({...event,startTime:null},[],new Date()).startsAt,null);
});
