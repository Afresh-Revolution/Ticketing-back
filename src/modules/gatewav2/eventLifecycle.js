import {zonedTimeToUtc} from './recurrence.js';

function localInstant(date,time,zone,extraDays=0){
 const d=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(date instanceof Date?date.toISOString():date||''));
 const t=/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(String(time||''));
 if(!d||!t)return null;
 let h=Number(t[1]);const m=Number(t[2]);if(m>59||h>23||t[3]&&(h<1||h>12))return null;
 if(t[3])h=h%12+(t[3].toLowerCase()==='pm'?12:0);
 const day=new Date(Date.UTC(Number(d[1]),Number(d[2])-1,Number(d[3])));
 if(day.toISOString().slice(0,10)!==d[0])return null;
 day.setUTCDate(day.getUTCDate()+extraDays);
 return zonedTimeToUtc(day.getUTCFullYear(),day.getUTCMonth(),day.getUTCDate(),h,m,zone);
}
export function lifecycle(event,tiers=[],now=new Date(),session=null){
 const zone=session?.timezone||event.timezone||'Africa/Lagos';
 const start=session?new Date(session.startsAt):localInstant(event.date,event.startTime,zone);
 let end=session?.endsAt?new Date(session.endsAt):session?null:localInstant(event.endDate||event.date,event.endTime||'00:00',zone,event.endTime?0:1);
 if(start&&end&&end<=start&&!session)end=localInstant(event.endDate||event.date,event.endTime||'00:00',zone,1);
 const milestones=[];
 const add=(kind,label,value)=>{const date=value?new Date(value):null;if(date&&Number.isFinite(date.getTime())&&date>now)milestones.push({kind,label,at:date.toISOString()});};
 add('event_start','Event starts',start);add('event_end','Event ends',end);
 for(const tier of tiers){add('sales_open',`${String(tier.name).slice(0,80)} sales open`,tier.sales_from);add('sales_close',`${String(tier.name).slice(0,80)} sales close`,tier.sales_until);}
 milestones.sort((a,b)=>a.at.localeCompare(b.at));
 const available=tiers.filter(t=>Number(t.remaining)>0&&(!t.sales_from||new Date(t.sales_from)<=now)&&(!t.sales_until||new Date(t.sales_until)>now));
 const capacity=tiers.reduce((n,t)=>n+Number(t.quantity||0),0),remaining=tiers.reduce((n,t)=>n+Math.max(0,Number(t.remaining||0)),0);
 let status='coming_soon';
 if(event.listingStatus==='cancelled'||session?.status==='cancelled')status='cancelled';
 else if(event.listingStatus==='postponed'||session?.status==='postponed')status='postponed';
 else if(end&&now>=end)status='completed';
 else if(start&&now>=start)status='live';
 else if(tiers.length&&remaining===0)status='sold_out';
 else if(!available.length&&tiers.some(t=>t.sales_from&&new Date(t.sales_from)>now))status='sales_opening_soon';
 else if(tiers.length&&!available.length)status='sales_closed';
 else if(available.length){status=capacity>0&&remaining/capacity<=0.1?'almost_sold_out':'tickets_available';if(start&&start-now<=3600000)status='starting_soon';}
 const terminal=['cancelled','postponed','completed'].includes(status);
 const prices=available.filter(t=>t.price!=null&&Number.isFinite(Number(t.price))&&Number(t.price)>=0).map(t=>Number(t.price));
 return {minPrice:prices.length?Math.min(...prices):null,purchasable:!terminal&&available.length>0,serverNow:now.toISOString(),timezone:zone,status,startsAt:start?.toISOString()||null,endsAt:end?.toISOString()||null,remaining,capacity,milestones:terminal?[]:milestones,next:terminal?null:milestones[0]||null};
}
