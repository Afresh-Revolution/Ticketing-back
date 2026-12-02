import {query} from '../../shared/config/db.js';
export function calculatePlatformFee(gross,waived=false){
 const minor=Math.round(Number(gross)*100);
 if(!Number.isSafeInteger(minor)||minor<0)throw new Error('Invalid payout amount');
 const standard=Math.round(minor*15/100);
 return{gross:minor/100,platformFee:waived?0:standard/100,waivedFee:waived?standard/100:0,netAmount:(minor-(waived?0:standard))/100,waived};
}
export async function waivedEventIds(){return new Set((await query('SELECT r.event_id FROM first_event_redemptions r JOIN "Event" e ON e.id::text=r.event_id AND e."createdBy"::text=r.user_id')).rows.map(r=>r.event_id));}
export async function eventPlatformFee(eventId,gross){
 const granted=(await query('SELECT r.event_id FROM first_event_redemptions r JOIN "Event" e ON e.id::text=r.event_id AND e."createdBy"::text=r.user_id WHERE r.event_id=$1',[String(eventId)])).rows.length>0;
 return calculatePlatformFee(gross,granted);
}
export async function organizerWaiverStatus(userId){
 const policy=(await query('SELECT enabled,starts_at,expires_at,version FROM first_event_policy WHERE id=1')).rows[0];
 const grant=(await query('SELECT event_id,redeemed_at,policy_version FROM first_event_redemptions WHERE user_id=$1',[String(userId)])).rows[0]||null;
 const approved=Boolean((await query('SELECT approved FROM first_event_eligibility WHERE user_id=$1',[String(userId)])).rows[0]?.approved);
 const published=Number((await query('SELECT count(*) FROM organizer_publications WHERE user_id=$1',[String(userId)])).rows[0].count);
 const active=policy.enabled&&Date.parse(policy.starts_at)<=Date.now()&&(!policy.expires_at||Date.parse(policy.expires_at)>Date.now());
 const savings=grant?(await query(`SELECT COALESCE(sum(waived_fee) FILTER(WHERE status='completed'),0) AS realized,COALESCE(sum(waived_fee) FILTER(WHERE status='pending'),0) AS pending FROM "Withdrawal" WHERE waiver_event_id=$1`,[grant.event_id])).rows[0]:{realized:0,pending:0};
 return{policy,approved,eligible:!grant&&approved&&published===0&&Boolean(active),grant,publishedEvents:published,returnedAfterBenefit:Boolean(grant&&published>1),savings:{realized:Number(savings.realized),pending:Number(savings.pending)},terms:'Approval is required before your first published event. One benefit per qualifying organizer identity. Cancellation or deletion does not reset the benefit. Processor charges are separate. Existing grants remain valid after promotional expiry.'};
}

// Revalidate immutable requested amounts against current revenue and promotion ownership.
export function withdrawalReviewError({event,withdrawal,availableGross,quote}) {
 if(!event || String(event.createdBy)!==String(withdrawal.userId ?? withdrawal.adminId))return 'Event ownership changed; reject this request and review the account.';
 if(['cancelled','canceled','postponed'].includes(String(event.listingStatus).toLowerCase()))return 'Resolve event cancellation or postponement and refunds before approving a payout.';
 const kobo=value=>Math.round(Number(value)*100);
 const gross=kobo(withdrawal.grossAmount);
 if(!Number.isSafeInteger(gross)||gross<=0||!Number.isFinite(Number(availableGross))||gross>kobo(availableGross))return 'Paid revenue changed; reject this request and ask the organizer to submit the current balance.';
 if(kobo(withdrawal.platformFee)!==kobo(quote.platformFee)||kobo(withdrawal.netAmount ?? withdrawal.amount)!==kobo(quote.netAmount))return 'The applicable commission changed; reject this request and request a fresh fee breakdown.';
 return null;
}
