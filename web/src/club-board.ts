import { personalTable, finalPlaces,matches,members,standings,type Club } from './arena-club.ts';

// Only display text crosses the room boundary. The log includes private bindings and reasons.
export function clubBoard(club:Club) {
  const name=(id:string|null)=>!id?'—':club.rules.size===1?members(club,id)[0]?.name??'—':id;
  const lines=[club.name];
  if(club.finished) for(const {id,place} of finalPlaces(club)) lines.push(place+'. '+name(id));
  if(club.seeds.length && club.rules.format==='combined') {
    for(const m of matches(club)) {
      const values=club.rules.scoring==='sets'?m.sets:m.totals;
      const disputed=club.received?.some(c=>c.stage===m.id && c.conflict);
      lines.push(m.id+' · '+m.players.map(name).join(' / ')+(values.length?' · '+values.join(':'):'')+
        (disputed?' · Сверка':m.winner?' · Победа '+name(m.winner):''));
    }
  } else if(!club.finished) {
    if(club.rules.size>1 && club.people.some(p=>!p.team)) {
      for(const row of personalTable(club))lines.push(row.p.name+' · '+(row.count?row.total??'—':'—')+(row.p.team?' · '+row.p.team:''));
    } else for(const r of standings(club)) {
      const disputed=club.received?.some(c=>c.stage==='Q' && c.conflict && members(club,r.id).some(p=>p.id===c.athlete));
      lines.push(name(r.id)+' · '+(r.total??'—')+(disputed?' · Сверка':r.complete?'':' · Предварительно'));
    }
  }
  return lines.map(line=>line.replace(/[\r\n\t]/g,' ')).join('\n');
}

export function readClubBoard(snapshot:unknown) {
  const board=(snapshot as {clubBoardV1?:unknown}|null)?.clubBoardV1;
  return typeof board==='string' && board.length<=65536 && board.split('\n').length<=600?board:'';
}
