// Gatewav checkout surcharge: 1.5% of the ticket payment, capped at NGN 2,000.
// Percentage only: no flat NGN 100 and no fee-on-fee gross-up. This is not VAT.
// Paystack dashboard automatic passthrough must remain OFF.
export function paymentFee(principalMinor) {
  if (!Number.isSafeInteger(principalMinor) || principalMinor < 0 || principalMinor > 1_000_000_000_000) throw new Error('Invalid payment amount');
  const percentage=(BigInt(principalMinor)*150n+9999n)/10000n;
  const feeMinor=Number(percentage>200000n?200000n:percentage);
  return {principalMinor,feeMinor,chargeMinor:principalMinor+feeMinor,policy:'ng-percentage-v2'};
}

export function feeQuote(req,res) {
  try {
    const raw=String(req.query.principalMinor??'');
    if(!/^\d{1,13}$/.test(raw))throw new Error('Enter an amount in integer kobo');
    res.set('Cache-Control','no-store').json(paymentFee(Number(raw)));
  }catch(e){res.status(400).json({error:e.message});}
}
