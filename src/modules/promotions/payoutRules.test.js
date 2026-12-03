import test from 'node:test';
import assert from 'node:assert/strict';
import { statusForTransfer } from './payoutRules.js';

test('only provider-confirmed success completes a payout', () => {
  assert.equal(statusForTransfer('success'), 'completed');
  for (const status of ['pending', 'otp', 'processing', 'unknown', null]) {
    assert.equal(statusForTransfer(status), 'pending');
  }
  assert.equal(statusForTransfer('failed'), 'rejected');
  assert.equal(statusForTransfer('reversed'), 'rejected');
});
