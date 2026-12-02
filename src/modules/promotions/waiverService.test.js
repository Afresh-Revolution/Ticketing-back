import test from 'node:test';
import assert from 'node:assert/strict';
import {calculatePlatformFee} from './waiverService.js';
test('waiver preserves gross and removes only platform commission',()=>{assert.deepEqual(calculatePlatformFee(20000,true),{gross:20000,platformFee:0,waivedFee:3000,netAmount:20000,waived:true});assert.equal(calculatePlatformFee(20000).netAmount,17000);});
test('fees use integer kobo and reject invalid payout amounts',()=>{assert.equal(calculatePlatformFee(0).platformFee,0);assert.equal(calculatePlatformFee(10.01).platformFee,1.5);for(const amount of [-1,NaN,Infinity,1e20])assert.throws(()=>calculatePlatformFee(amount));});
