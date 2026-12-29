import {matchPage} from './match-table.ts';
import {validateSheet,type Sheet} from './competition-document.ts';
import {calculateDuel,type DiaryDuel} from './duel.ts';

type Cell={x:number;y:number;text:string};
const nameKey=(s:string)=>s.toUpperCase().replace(/Ё/g,'Е').replace(/\./g,'').trim().split(/\s+/).map((w,i)=>i?w[0]:w).join(' ');
const clean=(s:string)=>s.trim().slice(0,160);

// Only recognize a grid with column headers, seed pairs and aligned name/score rows.
// A bare number printed near a scheduled target is never a match result.
export function gridPage(cells:Cell[],page:number,source:string):Sheet {
  const table=matchPage(cells,page,source);
  if(table)return table;
  const heads=cells.filter(c=>c.y>45 && /^(1\/(2|4|8|16|32|64)|Бронза|Золото)$/i.test(c.text)).sort((a,b)=>a.x-b.x);
  const title=cells.filter(c=>c.y>770 && c.text.length>12).sort((a,b)=>b.y-a.y)[0]?.text;
  if(heads.length<2 || !heads[0].text.includes('/')) throw Error('Не удалось распознать пары. Проверь страницу или перенеси матчи по строкам.');
  const people:Sheet['people']=[],matches:Sheet['matches']=[],schedule:Sheet['schedule']=[];
  const row=(x:number,y:number,dx:number)=>cells.filter(c=>Math.abs(c.x-x)<=dx && Math.abs(c.y-y)<2.6);
  const dates=cells.flatMap(c=>[...c.text.matchAll(/(\d{2})\.(\d{2})\.(\d{4})/g)].map(m=>m[3]+'-'+m[2]+'-'+m[1]));
  const day=dates.sort((a,b)=>dates.filter(d=>d===b).length-dates.filter(d=>d===a).length)[0];
  const short=new Map<string,string[]>();
  const names=new Map<string,string>();
  function person(s:string,seed?:number) {
    const key=nameKey(s);
    const candidates=short.get(key)??[];
    if(!seed && candidates.length===1)return candidates[0];
    const id=seed?'s'+seed:'u'+(people.length+1);
    people.push({id,name:clean(s),seed});names.set(id,key);
    short.set(key,[...candidates,id]);
    return id;
  }
  const first=heads[0];
  const wide=first.text==='1/8' && Math.abs(first.x-79)<3;
  const seeds=cells.filter(c=>Math.abs(c.x-31)<4 && c.y<first.y && /^\d{1,3}$/.test(c.text)).sort((a,b)=>b.y-a.y);
  if(seeds.length<2 || seeds.length%2)throw Error('Не удалось определить посев. Проверь страницу.');
  const nameAt=(x:number,y:number)=>row(x,y,4).find(c=>/^[а-яёa-z-]+\s+[а-яёa-z]/i.test(c.text) && !/^щит/i.test(c.text));
  for(const seed of seeds){
    const c=nameAt(40,seed.y);
    if(c)person(c.text,Number(seed.text));
  }
  let previous:Sheet['matches']=[];
  for(const [col,head] of heads.entries()){
    const medal=!head.text.includes('/');
    const x=col===0?40:head.x-(wide?(medal?26:34):(medal?15:24));
    const width=col===0?(wide?111:90):wide?81:61;
    const pairs:Sheet['matches']=[];
    const rows=cells.filter(c=>Math.abs(c.x-x)<4 && c.y<head.y && (!medal || head.y-c.y<30) && c.y>40 && nameAt(x,c.y)===c &&
      !(head.text==='1/2' && heads.some(h=>h.text==='Бронза' && Math.abs(h.y-c.y)<30))).sort((a,b)=>b.y-a.y);
    for(let i=0;i<rows.length;i++){
      const a=rows[i],b=rows[i+1];
      const bye=row(x+width-6,a.y,7).some(c=>/^bye$/i.test(c.text));
      if(!bye && (!b || a.y-b.y<5 || a.y-b.y>12))continue;
      if(!bye)i++;
      const id='p'+page+'-'+col+'-'+(pairs.length+1);
      const resolve=(c:Cell)=>{
        const seed=seeds.find(s=>!col && Math.abs(c.y-s.y)<2.6);
        if(seed)return 's'+Number(seed.text);
        const known=previous.flatMap(m=>[m.left,m.right]).filter((p):p is string=>!!p && names.get(p)===nameKey(c.text));
        return known.length===1?known[0]:person(c.text);
      };
      const left=resolve(a),right=bye?undefined:resolve(b);
      if(left===right)continue;
      const m:Sheet['matches'][number]={id,round:head.text,left,right,page};
      const value=(c:Cell)=>row(x+width-4,c.y,7).find(v=>/^\d{1,3}$/.test(v.text))?.text;
      const l=value(a),r=bye?undefined:value(b);
      if(bye)m.winner=left;
      if(l!==undefined && r!==undefined) {
        m.score=l+':'+r;
        if(+l!==+r)m.winner=+l>+r?left:right;
        const ends=cells.filter(v=>v.x>x+5 && v.x<x+width && a.y-v.y>=13 && a.y-v.y<=27 &&
          /^\d{1,2}(?:\s+\d{1,2}){2,4}$/.test(v.text)).sort((a,b)=>b.y-a.y).map(v=>v.text.split(/\s+/));
        if(ends.length===2 && ends[0].length===ends[1].length){
          const duel:DiaryDuel={version:1,format:Math.max(+l,+r)>10?'total':'sets',attempts:[],
            ends:ends[0].map((us,j)=>({us,them:ends[1][j]}))};
          const result=calculateDuel(duel,[],m.score);
          if(result.state==='complete' && result.score.join(':')===m.score)m.duel=duel;
        }
      }
      const time=cells.find(c=>Math.abs(c.x-x)<5 && Math.abs(c.y-a.y-9)<3 && /\d\d:\d\d/.test(c.text));
      const date=time?.text.match(/(\d\d)\.(\d\d)\.(\d{4})/);
      if(time && (date||day && new Set(dates).size===1)) {
        const second=cells.find(c=>Math.abs(c.x-x)<5 && Math.abs(c.y-a.y+17)<3);
        for(const [j,p] of [left,right].entries())if(p)schedule.push({id:id+'-'+j,person:p,stage:m.round,page,
          date:date?date[3]+'-'+date[2]+'-'+date[1]:day,time:time.text.match(/\d\d:\d\d/)![0],
          target:(j?second:time)?.text.match(/щит\s*(\d+[A-ZА-Я]?)/i)?.[1]});
      }
      if(head.text!=='Бронза') for(const prev of previous) if(prev.winner && [left,right].includes(prev.winner))prev.next=id;
      pairs.push(m);matches.push(m);
    }
    if(head.text!=='Бронза')previous=pairs;
  }
  if(!matches.length)throw Error('Нет надёжно распознанных пар.');
  return validateSheet({format:'fableshot-protocol',version:1,source:clean(source).slice(0,140)+' · '+page,revision:'1',
    title:title?clean(title):undefined,people,matches,schedule});
}
