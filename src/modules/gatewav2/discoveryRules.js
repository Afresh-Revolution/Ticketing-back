const DAY=86400000;
export function eventInterval(row) {
 const datePart=v=>v instanceof Date?v.toISOString().slice(0,10):String(v||'').slice(0,10);
 const parseTime=value=>{
  const m=/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(String(value||''));if(!m)return null;
  let h=Number(m[1]);const minute=Number(m[2]);if(m[3]){if(h<1||h>12)return null;h=h%12+(m[3].toLowerCase()==='pm'?12:0);}if(h>23||minute>59)return null;
  return `${String(h).padStart(2,'0')}:${String(minute).padStart(2,'0')}:00`;
 };
 const time=parseTime(row.startTime);
 const start=row.sessionId?new Date(row.date):new Date(`${datePart(row.date)}T${time||'00:00:00'}+01:00`);
 let end;
 if(row.sessionId)end=row.endDate?new Date(row.endDate):new Date(start.getTime()+DAY);
 else {
  const endTime=parseTime(row.endTime);end=new Date(`${datePart(row.endDate||row.date)}T${endTime||'00:00:00'}+01:00`);
  if(!endTime||end<=start)end=new Date(end.getTime()+DAY);
 }
 return{start,end,localTime:time?.slice(0,5)||null};
}
export function lagosDateRange(when,from,to,now=new Date()) {
 const local=new Date(now.getTime()+3600000);
 const start=new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate())-3600000);
 let end=new Date(start.getTime()+DAY);
 if(when==='weekend'){
  const day=local.getUTCDay();const offset=day===0?-2:day===6?-1:5-day;
  start.setTime(start.getTime()+offset*DAY);end=new Date(start.getTime()+3*DAY);
 }else if(when==='tonight')start.setTime(start.getTime()+17*3600000);
 else if(when==='next_month'){
  return {start:new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth()+1,1)-3600000),end:new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth()+2,1)-3600000)};
 }else if(when==='range'){
  const parse=v=>{
   if(!/^\d{4}-\d{2}-\d{2}$/.test(String(v)))throw new Error('Use an explicit date and year (YYYY-MM-DD)');
   const d=new Date(`${v}T00:00:00+01:00`);
   if(!Number.isFinite(d.getTime())||new Date(d.getTime()+3600000).toISOString().slice(0,10)!==v)throw new Error('Invalid calendar date');
   return d;
  };
  const a=parse(from),b=parse(to);if(a>b)throw new Error('The end date must follow the start date');
  return{start:a,end:new Date(b.getTime()+DAY)};
 }else if(when!=='today')return null;
 return{start,end};
}
export function interpretDiscovery(text,previous={},now=new Date()){
 const raw=String(text||'').trim().toLowerCase();const filters={...previous,page:1};
 if(raw==='reset'||raw==='start over')return{filters:{page:1},intent:'search'};
 if(/^(show more|next|more)$/.test(raw))return{filters:{...filters,page:Number(previous.page||1)+1},intent:'search'};
 if(/^(back|previous)$/.test(raw))return{filters:{...filters,page:Math.max(1,Number(previous.page||1)-1)},intent:'search'};
 if(/^(stop|unsubscribe)$/.test(raw))return{intent:'stop',filters};
 if(/^(human|support|agent)$/.test(raw))return{intent:'handoff',filters};
 if(/^(help|menu)$/.test(raw))return{intent:'help',filters};
 const selected=/^(?:details (?:of )?(?:number )?|book\s+)(\d+)$/.exec(raw);
 if(selected)return{intent:'details',selection:Number(selected[1]),filters:previous};
 let matched=false;
 for(const city of ['jos','lagos','abuja','ibadan','port harcourt','kano','enugu','kaduna'])if(new RegExp(`\\b${city}\\b`).test(raw)){filters.city=city;matched=true;}
 for(const category of ['music','sports','comedy','art','food','business','technology','religion'])if(new RegExp(`\\b${category}\\b`).test(raw)){filters.category=category;matched=true;}
 if(/weekend/.test(raw)){filters.when='weekend';matched=true;}
 else if(/next month/.test(raw)){filters.when='next_month';matched=true;}
 else if(/tonight/.test(raw)){filters.when='tonight';matched=true;}
 else if(/today/.test(raw)){filters.when='today';matched=true;}
 const weekdays=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
 const weekday=weekdays.findIndex(d=>new RegExp(`\\b${d}\\b`).test(raw));
 if(weekday>=0){const local=new Date(now.getTime()+3600000);let delta=(weekday-local.getUTCDay()+7)%7;if(/next /.test(raw))delta=delta||7;local.setUTCDate(local.getUTCDate()+delta);filters.when='range';filters.from=filters.to=local.toISOString().slice(0,10);matched=true;}
 const dates=raw.match(/\d{4}-\d{2}-\d{2}/g);if(dates){filters.when='range';filters.from=dates[0];filters.to=dates[1]||dates[0];lagosDateRange('range',filters.from,filters.to);matched=true;}
 else if(/january|february|march|april|may|june|july|august|september|october|november|december|christmas|holiday/.test(raw))return{intent:'clarify',message:'Please give the date range with its year, for example 2026-12-18 to 2026-12-26. Past dates are never moved into another year.',filters:previous};
 const quantity=/\b(\d+|two|three|four)\s+tickets?/.exec(raw);if(quantity){filters.quantity=({two:2,three:3,four:4})[quantity[1]]||Number(quantity[1]);matched=true;}
 const budget=/(under|below|up to|for|budget)\s*[₦n]?\s*([\d,]+)(k)?\b/.exec(raw);
 if(budget){filters.maxPrice=Number(budget[2].replaceAll(',',''))*(budget[3]?1000:1);filters.priceComparison=['under','below'].includes(budget[1])?'lt':'lte';filters.budgetBasis=/total|altogether|for all/.test(raw)?'party':'ticket';if(filters.quantity>1&&!/total|altogether|for all|each|per ticket|per person/.test(raw))return{intent:'clarify',message:'Is that budget per ticket or for all tickets together?',filters:previous};matched=true;}
 if(/free/.test(raw)){filters.free='true';matched=true;}
 if(/cheaper/.test(raw)){if(!Number.isFinite(Number(previous.maxPrice)))return{intent:'clarify',message:'What is your maximum budget per ticket?',filters:previous};filters.maxPrice=Math.floor(Number(previous.maxPrice)*0.75);matched=true;}
 const time=/after\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/.exec(raw);
 if(time){let h=Number(time[1]);if(!time[3]&&h<=12)return{intent:'clarify',message:'Do you mean AM or PM?',filters:previous};if(time[3]&&(h<1||h>12))throw new Error('Invalid time');if(time[3])h=h%12+(time[3]==='pm'?12:0);const m=Number(time[2]||0);if(h>23||m>59)throw new Error('Invalid time');filters.afterTime=`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;matched=true;}
 if(!matched&&!/^(hi|hello|events|shows|wetin dey|abeg show events)$/.test(raw))return{intent:'help',filters:previous};
 return{intent:'search',filters};
}
