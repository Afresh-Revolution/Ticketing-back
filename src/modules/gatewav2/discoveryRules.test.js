import test from 'node:test';import assert from 'node:assert/strict';
import {lagosDateRange,interpretDiscovery,eventInterval} from './discoveryRules.js';
test('Lagos weekend includes Friday through Sunday, end exclusive',()=>{
 const r=lagosDateRange('weekend',null,null,new Date('2026-11-29T12:00:00Z'));
 assert.equal(r.start.toISOString(),'2026-11-26T23:00:00.000Z');assert.equal(r.end.toISOString(),'2026-11-29T23:00:00.000Z');
});
test('combined city time strict budget and weekday filters',()=>{
 const r=interpretDiscovery('Events in Jos this Friday after 6pm under ₦5,000',{},new Date('2026-11-23T10:00:00Z'));
 assert.equal(r.filters.city,'jos');assert.equal(r.filters.afterTime,'18:00');assert.equal(r.filters.maxPrice,5000);assert.equal(r.filters.priceComparison,'lt');assert.equal(r.filters.from,'2026-11-27');
});
test('ambiguous dates and group budgets need clarification',()=>{
 assert.equal(interpretDiscovery('Shows between 18 and 26 December').intent,'clarify');
 assert.equal(interpretDiscovery('Two tickets this weekend for ₦10,000').intent,'clarify');
 assert.equal(interpretDiscovery('Two tickets this weekend for ₦10,000 total').filters.budgetBasis,'party');
 assert.throws(()=>lagosDateRange('range','2026-02-30','2026-03-01'));
 const old=lagosDateRange('range','2020-01-01','2020-01-02');assert.equal(old.start.getUTCFullYear(),2019);
});
test('followups keep filters and stable pagination',()=>{
 const p={city:'jos',page:1,maxPrice:5000};assert.equal(interpretDiscovery('Only music',p).filters.city,'jos');assert.equal(interpretDiscovery('Show more',p).filters.page,2);
 assert.deepEqual(interpretDiscovery('reset',p).filters,{page:1});
});
test('overnight and multi-day events preserve their actual overlap',()=>{
 const night=eventInterval({date:'2026-12-18',startTime:'10:00 PM',endTime:'02:00'});
 assert.equal(night.start.toISOString(),'2026-12-18T21:00:00.000Z');assert.equal(night.end.toISOString(),'2026-12-19T01:00:00.000Z');
 const multi=eventInterval({date:'2026-12-18',endDate:'2026-12-20',startTime:'18:00'});
 assert.equal(multi.end.toISOString(),'2026-12-20T23:00:00.000Z');
});
