import {commandBinding,commandRevision,entry,matches,type Club,type ClubCommand,type Submission} from './arena-club.ts';

export type Mail={device:string;token:string;body:string};
export type Letter={kind:'shootoff';offer:string;attempt:number;points:string} |
  {kind:'club';event:string;revision:number;command:ClubCommand} |
  {kind:'offer';target:string;first:number;format:'sets'|'total'} |
  {kind:'accept';offer:string;first:number} | {kind:'confirm';offer:string;score:string};

export function roomMail(snapshot:unknown) {
  const messages=(snapshot as {contestV1?:unknown}|null)?.contestV1;
  if(!Array.isArray(messages) || messages.length>500) return undefined;
  return messages.flatMap((m:Mail)=>{
    if(!m || typeof m.device!=='string' || !/^[0-9a-f]{64}$/.test(m.device) ||
      typeof m.token!=='string' || !/^[0-9a-z-]{36}$/.test(m.token) || typeof m.body!=='string' || m.body.length>900) return [];
    try {
      const letter:Letter=JSON.parse(m.body);
      if(!letter || typeof letter!=='object') return [];
      return [{device:m.device,token:m.token,letter}];
    } catch {return [];}
  });
}
export type Mailbox=NonNullable<ReturnType<typeof roomMail>>;
export function nextCommand(mail:Mailbox,club:Club,event:string,training:string):Submission|undefined {
  for(const {device,token,letter} of mail) {
    if(letter.kind!=='club' || letter.event!==event || !letter.command || typeof letter.command!=='object' ||
      !club.bindings?.some(b=>b.training===training && b.device===device) ||
      club.submissions?.some(s=>s.device===device && s.token===token)) continue;
    return {training,device,token,revision:letter.revision,command:letter.command};
  }
}
export function desk(club:Club,event:string,training:string) {
  const openMatches=matches(club).filter(m=>!m.winner && m.players.every(Boolean));
  function deviceFor(side:string,id:string) {
    const stage=openMatches.find(m=>m.players.includes(side))?.id??'Q';
    return club.bindings?.find(b=>b.training===training && b.athlete===id &&
      commandBinding(club,training,b.device,stage)?.athlete===id)?.device;
  }
  return {event,revision:commandRevision(club),size:club.rules.size,open:!club.seeds.length && !club.finished,
    roster:club.people.map(p=>({id:p.id,name:p.name,team:p.team,captain:p.captain,side:entry(club,p),
      device:deviceFor(entry(club,p),p.id)})),
    invitations:club.invitations??[],receipts:club.submissions??[],votes:club.votes??[],
    matches:openMatches.map(m=>({id:m.id,players:m.players as string[],end:m.ends+1}))};
}
export function readDesk(snapshot:unknown) {
  const raw=(snapshot as {contestDesk?:unknown}|null)?.contestDesk;
  if(typeof raw!=='string'||raw.length>131072) return;
  try {
    const d:ReturnType<typeof desk>=JSON.parse(raw);
    const text=(x:unknown)=>typeof x==='string' && x.length<=512;
    if(!Array.isArray(d.roster) || !Array.isArray(d.matches) || !Array.isArray(d.receipts) ||
      !Array.isArray(d.invitations) || !Array.isArray(d.votes) || !text(d.event)|| !Number.isSafeInteger(d.revision) || !Number.isSafeInteger(d.size) ||
      !d.roster.every(r=>[r.id,r.name,r.team,r.side].every(text)) ||
      !d.invitations.every(r=>[r.token,r.target,r.team].every(text)) ||
      !d.receipts.every(r=>text(r.token) && (!r.error||text(r.error))) ||
      !d.matches.every(m=>text(m.id) && m.players.length===2 && m.players.every(text) && Number.isSafeInteger(m.end)) ||
      !d.votes.every(v=>text(v.match) && Array.isArray(v.score) && v.score.every(Number.isFinite))) return;
    return d;
  } catch {return;}
}

export function paired(mail:Mailbox,device:string) {
  return mail.flatMap(({device:from,token,letter:o})=>{
    if(o.kind!=='offer'||o.target===from||![o.target,from].includes(device)||!['sets','total'].includes(o.format) ||
      !Number.isSafeInteger(o.first)||o.first<1) return [];
    const reply=mail.find(m=>m.device===o.target && m.letter.kind==='accept' && m.letter.offer===token);
    const accepted=reply?.letter.kind==='accept' && Number.isSafeInteger(reply.letter.first) && reply.letter.first>0?reply.letter.first:null;
    const other=device===from?o.target:from;
    const confirmation=(id:string)=>{
      const last=mail.filter(m=>m.device===id && m.letter.kind==='confirm' && m.letter.offer===token).at(-1)?.letter;
      return last?.kind==='confirm' && typeof last.score==='string' && /^\d{1,4}:\d{1,4}$/.test(last.score)?last.score:undefined;
    };
    const own=confirmation(device),opponent=confirmation(other)?.split(':').reverse().join(':');
    return [{token,other,format:o.format,incoming:device!==from,accepted,first:device===from?accepted:o.first,
      own,opponent,agreed:!!accepted && !!own && own===opponent}];
  });
}

export function receivedTie(mail:Mailbox,device:string,offer:string,attempt:number) {
  const item=mail.filter(m=>m.device===device && m.letter.kind==='shootoff' && m.letter.offer===offer && m.letter.attempt===attempt).at(-1)?.letter;
  return item?.kind==='shootoff' && typeof item.points==='string' && /^(10|[0-9])$/.test(item.points)?item.points:undefined;
}
