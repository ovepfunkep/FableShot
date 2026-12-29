import {validateSheet,type Sheet} from './competition-document.ts';

type Cell={x:number;y:number;text:string};
const normalized=(s:string)=>s.toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ').trim();
const names=['этап','раунд','стадия','круг','stage','round'];
const scores=['счет','итог','результат','score','result'];
const sides=['команда','участник','спортсмен','сторона','соперник','team','side','archer'];
function columns(values:string[]) {
  const keys=values.map(normalized);
  const a=keys.findIndex(s=>names.includes(s)),b=keys.findIndex(s=>scores.includes(s));
  const pair=keys.flatMap((s,i)=>sides.some(prefix=>s.replace(/\s*№?\s*[12абab]$/,'')===prefix || s===prefix)?[i]:[]);
  if(a<0 || b<0 || pair.length!==2)return;
  return {order:[a,...pair,b],teams:pair.some(i=>/^(команда|team)/.test(keys[i]))};
}

export function matchTable(rows:string[][],source:string,page:number,team=false) {
  const people:Sheet['people']=[],matches:Sheet['matches']=[];
  const sides=new Map<string,string>();
  function side(value:string){
    const label=value.trim();
    const key=normalized(label);
    if(!key || label.length>160)throw Error('Проверь названия сторон.');
    const known=sides.get(key);
    if(known)return known;
    const id='s'+(sides.size+1);
    sides.set(key,id);
    people.push({id,name:label,...(team && {team:true as const})});
    return id;
  }
  for(const [index,row] of rows.entries()){
    if(!row.some(s=>s.trim()))continue;
    if(row.length!==4 || !row[0].trim())throw Error('Проверь четыре поля в строке '+(index+1)+'.');
    const left=side(row[1]),right=side(row[2]);
    const score=row[3].replace(/\s+/g,'').replace(/[-–—]/,':');
    if(left===right || !/^\d{1,4}:\d{1,4}$/.test(score))throw Error('Проверь стороны и счёт в строке '+(index+1)+'.');
    const [a,b]=score.split(':').map(Number);
    matches.push({id:'p'+page+'-row-'+(index+1),round:row[0].trim(),left,right,score,page,
      ...(a!==b && {winner:a>b?left:right})});
  }
  if(!matches.length)throw Error('Нет заполненных матчей.');
  return validateSheet({format:'fableshot-protocol',version:1,source:source.slice(0,140)+' · '+page,
    revision:'1',people,schedule:[],matches});
}

export function pastedMatches(text:string,source:string,page:number,teams:boolean) {
  if(text.length>500000)throw Error('Слишком много строк.');
  const rows=text.trim().split(/\r?\n/).map(line=>{
    const separator=line.includes('\t')?'\t':line.includes(';')?';':',';
    const row:string[]=[];
    let quoted=false,cell='';
    for(let i=0;i<line.length;i++){
      if(line[i]==='"'){
        if(quoted && line[i+1]==='"'){cell+='"';i++;}
        else quoted=!quoted;
      }else if(!quoted && line[i]===separator){row.push(cell.trim());cell='';}
      else cell+=line[i];
    }
    if(quoted)throw Error('Проверь кавычки в строке матча.');
    return [...row,cell.trim()];
  }).filter(row=>row.some(Boolean));
  if(!rows.length)throw Error('Нет заполненных матчей.');
  const header=columns(rows[0]);
  return matchTable(header?rows.slice(1).map(row=>header.order.map(i=>row[i]??'')):rows,source,page,teams || header?.teams);
}

// Read a table only below an explicit header. Score-like time and target cells
// outside the four named columns must never become match results.
export function matchPage(cells:Cell[],page:number,source:string) {
  const lines:Cell[][]=[];
  for(const cell of [...cells].sort((a,b)=>b.y-a.y)) {
    const row=lines.at(-1);
    if(!row || row[0].y-cell.y>2.5)lines.push([cell]);else row.push(cell);
  }
  let headers:Cell[]|undefined;
  let mapping:ReturnType<typeof columns>;
  const rows:string[][]=[];
  for(const line of lines){
    line.sort((a,b)=>a.x-b.x);
    const header=columns(line.map(c=>c.text));
    if(header){
      if(mapping && mapping.teams!==header.teams)throw Error('Раздели личные и командные матчи.');
      mapping=header;headers=line;continue;
    }
    if(!headers || !mapping)continue;
    const fields=headers.map(()=>[] as string[]);
    for(const c of line) {
      let i=headers.length-1;
      while(i>0 && c.x<headers[i].x-5)i--;
      fields[i].push(c.text);
    }
    const row=mapping.order.map(i=>fields[i].join(' '));
    if(!row[3] || row.filter(Boolean).length<3)continue;
    rows.push(row);
  }
  if(mapping)return matchTable(rows,source,page,mapping.teams);
}
