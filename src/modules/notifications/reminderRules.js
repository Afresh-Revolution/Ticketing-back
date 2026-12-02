export function validateReminder(body){
 if(![60,1440,10080].includes(body.leadMinutes))throw new Error('Choose one hour, one day or one week before the event');
 if(typeof body.pushEnabled!=='boolean'||typeof body.notifyChanges!=='boolean')throw new Error('Choose notification preferences');
 return{leadMinutes:body.leadMinutes,pushEnabled:body.pushEnabled,notifyChanges:body.notifyChanges};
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
 if(start&&start>now&&!['cancelled','postponed'].includes(data.status)&&start-now<=reminder.lead_minutes*60000)actions.push({kind:'event_reminder',version:data.startsAt,text:`Your event is coming up. Scheduled start: ${start.toLocaleString('en-GB',{timeZone:data.timezone})} (${data.timezone}).`});
 return{actions,complete:data.status==='completed'||data.status==='cancelled'||Boolean(start&&start<=now&&data.status!=='postponed')};
}
