import test from 'node:test';
import assert from 'node:assert/strict';
import {calculatePlatformFee,withdrawalReviewError} from './waiverService.js';
const valid=()=>({event:{createdBy:1,listingStatus:'published'},withdrawal:{userId:'1',grossAmount:20000,platformFee:0,netAmount:20000},availableGross:20000,quote:calculatePlatformFee(20000,true)});
test('eligible zero commission is accepted without a 15% fallback',()=>assert.equal(withdrawalReviewError(valid()),null));
test('refunds and cancellations block outdated payout requests',()=>{
 const refunded=valid();refunded.availableGross=19999.99;assert.match(withdrawalReviewError(refunded),/revenue changed/);
 for(const listingStatus of ['cancelled','postponed']){const data=valid();data.event.listingStatus=listingStatus;assert.match(withdrawalReviewError(data),/refunds/);}
});
test('ownership and commission changes require a fresh request',()=>{
 const changed=valid();changed.event.createdBy=2;assert.match(withdrawalReviewError(changed),/ownership/);
 const fee=valid();fee.quote=calculatePlatformFee(20000);assert.match(withdrawalReviewError(fee),/commission/);
});
test('invalid amounts fail closed',()=>{
 for(const amount of [NaN,Infinity,-1,0,undefined]){const data=valid();data.withdrawal.grossAmount=amount;assert.ok(withdrawalReviewError(data));}
 const data=valid();data.availableGross=NaN;assert.ok(withdrawalReviewError(data));
});
