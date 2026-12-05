export function validateReminder(body){
 if(![60,1440,10080].includes(body.leadMinutes))throw new Error('Choose one hour, one day or one week before the event');
 if(typeof body.pushEnabled!=='boolean'||typeof body.notifyChanges!=='boolean')throw new Error('Choose notification preferences');
 for(const key of ['notifyPrice','notifyAvailability','notifySales'])if(body[key]!==undefined&&typeof body[key]!=='boolean')throw new Error('Choose valid watchlist preferences');
 return{leadMinutes:body.leadMinutes,pushEnabled:body.pushEnabled,notifyChanges:body.notifyChanges,notifyPrice:body.notifyPrice===true,notifyAvailability:body.notifyAvailability===true,notifySales:body.notifySales===true};
}
export function allowedDeliveryTime(now,prefs={}){
 const start=prefs.quiet_start,end=prefs.quiet_end;
 if(start==null||end==null||start===end)return new Date(now);
 const formatter=new Intl.DateTimeFormat('en-GB',{timeZone:prefs.timezone||'Africa/Lagos',hour:'2-digit',hourCycle:'h23'});
 const result=new Date(now);
 for(let i=0;i<1440;i++){
  const hour=Number(formatter.format(result));
  const quiet=start<end?hour>=start&&hour<end:hour>=start||hour<end;
  if(!quiet)return result;
  result.setTime(result.getTime()+60000);result.setUTCSeconds(0,0);
 }
 throw new Error('Could not resolve quiet hours');
}
export function reminderDecision(reminder,data,now=new Date()){
 const previous=reminder.snapshot||{},actions=[];
 const start=data.startsAt?new Date(data.startsAt):null;
 if(reminder.notify_changes){
  if(['cancelled','postponed'].includes(data.status)&&data.status!==previous.status)actions.push({kind:data.status,version:`${data.status}:${data.startsAt||'unknown'}`,text:data.status==='cancelled'?'The organizer has cancelled this event.':'The organizer has postponed this event. Check its latest details.'});
  else if(previous.startsAt&&data.startsAt&&previous.startsAt!==data.startsAt)actions.push({kind:'schedule_changed',version:data.startsAt,text:'The event schedule has changed. Check the updated date and time.'});
 }
 if(start&&start>now&&!['cancelled','postponed','completed'].includes(data.status)){
  if(reminder.notify_price&&previous.minPrice!=null&&data.minPrice!=null&&Number(data.minPrice)!==Number(previous.minPrice))actions.push({kind:'price_changed',version:String(data.minPrice),text:`The lowest available ticket price changed to NGN ${Number(data.minPrice).toLocaleString('en-NG')}. Check ticket options before checkout.`});
  if(reminder.notify_availability&&previous.purchasable===false&&data.purchasable===true)actions.push({kind:'tickets_available',version:data.startsAt,text:'Tickets are available again. Availability can change before checkout.'});
  if(reminder.notify_sales)for(const milestone of data.milestones||[]){
   const at=new Date(milestone.at);
   if(milestone.kind==='sales_close'&&at>now&&at-now<=86400000)actions.push({kind:'sales_closing',expiresAt:milestone.at,version:`${milestone.label}:${milestone.at}`,text:`${milestone.label} within 24 hours. Check the event for the current deadline.`});
  }
 }
 if(start&&start>now&&!['cancelled','postponed'].includes(data.status)&&start-now<=reminder.lead_minutes*60000)actions.push({kind:'event_reminder',version:data.startsAt,text:`Your event is coming up. Scheduled start: ${start.toLocaleString('en-GB',{timeZone:data.timezone})} (${data.timezone}).`});
 return{actions,complete:['completed','cancelled','postponed'].includes(data.status)||Boolean(start&&start<=now&&data.status!=='postponed')};
}
