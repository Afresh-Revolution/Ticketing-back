const escape=value=>String(value||'').replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');
const instant=value=>new Date(value).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');
function fold(line){let out='',size=0;for(const character of line){const bytes=Buffer.byteLength(character);if(size+bytes>74){out+='\r\n ';size=1;}out+=character;size+=bytes;}return out;}
export function renderEventCalendar(event,data,baseUrl){
 if(!data.startsAt)throw new Error('Confirmed start time required');
 const uid=`${String(event.id).replace(/[^a-zA-Z0-9_-]/g,'')}${event.isRecurring?'-'+instant(data.startsAt):''}@gatewav`;
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Gatewav//Events//EN','CALSCALE:GREGORIAN','BEGIN:VEVENT',`UID:${uid}`,`DTSTAMP:${instant(data.serverNow)}`,`DTSTART:${instant(data.startsAt)}`];
 if(data.endsAt)lines.push(`DTEND:${instant(data.endsAt)}`);
 lines.push(`SUMMARY:${escape(event.title)}`,`LOCATION:${escape(event.venue||event.location)}`,`DESCRIPTION:${escape('Event timezone: '+data.timezone)}`,`URL:${String(baseUrl).replace(/[\r\n]/g,'')}/#/event/${encodeURIComponent(event.id)}`,`STATUS:${data.status==='cancelled'?'CANCELLED':data.status==='postponed'?'TENTATIVE':'CONFIRMED'}`,'END:VEVENT','END:VCALENDAR');
 return lines.map(fold).join('\r\n')+'\r\n';
}
