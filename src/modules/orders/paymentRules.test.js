import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { minorUnits, installmentAmount, validSignature, assertTransaction } from './paymentRules.js';

test('20k installments use original total and cap the final payment', () => {
  const total = minorUnits(20000);
  assert.equal(installmentAmount(total, 0, 10), 200000);
  assert.equal(installmentAmount(total, 200000, 30), 600000);
  assert.equal(installmentAmount(total, 800000, 70), 1200000);
  assert.equal(installmentAmount(101, 100, 10), 1);
  for (const percent of [0, -10, 20, NaN, '10']) assert.throws(() => installmentAmount(total, 0, percent));
  assert.throws(() => installmentAmount(total, total, 10));
  assert.throws(() => minorUnits(Infinity));
});
test('webhooks fail closed without a secret or with forged signatures', () => {
  const raw = Buffer.from('{"event":"charge.success"}');
  const signature = crypto.createHmac('sha512', 'secret').update(raw).digest('hex');
  assert.equal(validSignature(raw, signature, 'secret'), true);
  assert.equal(validSignature(raw, signature, ''), false);
  assert.equal(validSignature(Buffer.from('{}'), signature, 'secret'), false);
  assert.equal(validSignature(raw, '00', 'secret'), false);
});
test('a successful transaction cannot pay another order or wrong currency/environment', () => {
  const attempt = { reference: 'bound-reference', amount_minor: 200000 };
  const tx = { reference: attempt.reference, amount: 200000, currency: 'NGN', domain: 'test', status: 'success' };
  assert.doesNotThrow(() => assertTransaction(tx, attempt, 'sk_test_example'));
  for (const change of [{ reference: 'other' }, { amount: 0 }, { amount: 1 }, { currency: 'USD' }, { domain: 'live' }, { status: 'pending' }]) {
    assert.throws(() => assertTransaction({ ...tx, ...change }, attempt, 'sk_test_example'));
  }
});
