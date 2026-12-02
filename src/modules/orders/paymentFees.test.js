import test from 'node:test';
import assert from 'node:assert/strict';
import {paymentFee} from './paymentFees.js';
test('checkout adds 1.5 percent directly with no gross-up or flat fee',()=>{
 for(const [principal,fee,total] of [[0,0,0],[100000,1500,101500],[250000,3750,253750],[2000000,30000,2030000],[20000000,200000,20200000]]){
  const q=paymentFee(principal);assert.equal(q.feeMinor,fee);assert.equal(q.chargeMinor,total);assert.equal(q.policy,'ng-percentage-v2');
 }
 assert.equal(paymentFee(1).feeMinor,1,'Round fractions up to a whole kobo');
});
test('fee calculations reject invalid and unsafe money',()=>{
 for(const amount of [-1,NaN,Infinity,1.5,Number.MAX_SAFE_INTEGER])assert.throws(()=>paymentFee(amount));
});
test('installments retain original principal and only add the selected percentage surcharge',()=>{
 const a=paymentFee(200000),b=paymentFee(600000),c=paymentFee(1200000);
 assert.equal(a.principalMinor+b.principalMinor+c.principalMinor,2000000);
 assert.equal(a.feeMinor,3000);
 assert.equal(a.chargeMinor,203000);
 assert.equal(a.feeMinor+b.feeMinor+c.feeMinor,30000);
});
