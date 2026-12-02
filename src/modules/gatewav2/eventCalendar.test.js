import test from 'node:test';import assert from 'node:assert/strict';import {renderEventCalendar} from './eventCalendar.js';
const data={startsAt:'2026-12-01T17:00:00.000Z',endsAt:'2026-12-01T20:00:00.000Z',serverNow:'2026-11-30T10:00:00.000Z',timezone:'Africa/Lagos',status:'tickets_available'};
test('calendar exports exact server instants and stable event identity',()=>{
 const a=renderEventCalendar({id:'event-1',title:'Gatewav'},data,'https://gatewav.com');
 assert.match(a,/DTSTART:20261201T170000Z/);assert.match(a,/DTEND:20261201T200000Z/);assert.match(a,/UID:event-1@gatewav/);
 assert.match(renderEventCalendar({id:'event-1'},{...data,status:'cancelled'},'https://gatewav.com'),/STATUS:CANCELLED/);
});
test('calendar text cannot inject extra fields and unicode lines are folded safely',()=>{
 const text=renderEventCalendar({id:'event-1',title:'Hello\r\nATTENDEE:bad,'+'🎉'.repeat(100)},data,'https://gatewav.com');
 assert.doesNotMatch(text,/\r\nATTENDEE:/);assert.match(text,/Hello\\nATTENDEE:bad\\,/);
 for(const line of text.split('\r\n'))assert.ok(Buffer.byteLength(line)<=75);
 assert.throws(()=>renderEventCalendar({id:'x'},{...data,startsAt:null},''));
});
