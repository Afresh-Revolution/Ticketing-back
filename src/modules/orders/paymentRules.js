import crypto from 'node:crypto';

export function minorUnits(value) {
  const n = Number(value);
  const amount = Math.round(n * 100);
  if (!Number.isFinite(n) || n < 0 || !Number.isSafeInteger(amount)) throw new Error('Invalid money amount');
  return amount;
}

export function installmentAmount(total, paid, percent) {
  if (![10, 30, 50, 70, 100].includes(percent)) throw new Error('Choose 10%, 30%, 50%, 70%, or the full balance');
  if (![total, paid].every(Number.isSafeInteger) || total <= 0 || paid < 0 || paid >= total) throw new Error('No payable balance');
  return Math.min(total - paid, Math.max(1, Math.ceil(total * percent / 100)));
}

export function validSignature(raw, signature, secret, algorithm = 'sha512') {
  if (!secret || !Buffer.isBuffer(raw) || typeof signature !== 'string' || !/^[a-f0-9]+$/i.test(signature)) return false;
  const expected = crypto.createHmac(algorithm, secret).update(raw).digest();
  const received = Buffer.from(signature, 'hex');
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

export function assertTransaction(tx, attempt, secret) {
  const domain = secret.startsWith('sk_live_') ? 'live' : 'test';
  if (tx?.status !== 'success' || tx.reference !== attempt.reference || tx.currency !== 'NGN' ||
      tx.domain !== domain || !Number.isSafeInteger(tx.amount) || tx.amount !== Number(attempt.amount_minor)) {
    throw Object.assign(new Error('Verified payment does not match this payment attempt'), { statusCode: 409 });
  }
}
