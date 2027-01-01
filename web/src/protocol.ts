import { maxBytes } from './native-source-store.ts';
import { checkedUnzip } from './checked-zip.ts';
import type { TournamentStart } from './tournaments.ts';
import type { TournamentStage } from './tournament-stages.ts';
export type ProtocolRow = { qualification?:true; name:string; place:number|null; result:string };
export type OriginalProtocol={bytes:number;sha256:string;extension:'pdf'|'xlsx'|'csv'|'json'};
export type ProtocolChange = { stageId?:string; created?:true; original?:OriginalProtocol; row:ProtocolRow; before:Pick<ProtocolRow,'place'|'result'>; source:string; previous?:ProtocolChange };
type Values = Pick<ProtocolRow,'place'|'result'>;
export function applyProtocol(current:Values & {imported?:ProtocolChange},row:ProtocolRow,source:string,original?:OriginalProtocol) {
  const {place,result,imported}=current;
  if(imported && imported.row.qualification===row.qualification && imported.row.place===row.place && imported.row.result===row.result && imported.row.name===row.name) return current;
  return {place:row.place??place,result:row.result||result,imported:{row,source,original,before:{place,result},previous:imported}};
}
export function undoProtocol(current:Values & {imported?:ProtocolChange}) {
  const last=current.imported;
  if(!last) return current;
  return {place:last.row.place!==null && current.place===last.row.place?last.before.place:current.place,
    result:last.row.result && current.result===last.row.result?last.before.result:current.result,imported:last.previous};
}

export function validRow(r:ProtocolRow) {
  return !!r && (r.qualification===undefined || r.qualification===true) && typeof r.name==='string' && !!r.name.trim() && r.name.length<=160 &&
    typeof r.result==='string' && r.result.length<=240 &&
    (r.place===null || Number.isSafeInteger(r.place) && r.place>0) && !!(r.result || r.place);
}
export function validChange(change:ProtocolChange,depth=0):boolean {
  const o=change?.original;
  if(o!==undefined && (!o || !Number.isSafeInteger(o.bytes) || o.bytes<1 || o.bytes>maxBytes ||
    typeof o.sha256!=='string' || !/^[0-9a-f]{64}$/.test(o.sha256) || !['pdf','xlsx','csv','json'].includes(o.extension))) return false;
  return depth<100 && !!change && (change.stageId===undefined || typeof change.stageId==='string' && change.stageId.length<=512) &&
    (change.created===undefined || change.created===true) && (change.previous===undefined || validChange(change.previous,depth+1)) && validRow(change.row) && typeof change.source==='string' && change.source.length<=160 &&
    !!change.before && validRow({name:'-',place:change.before.place,result:change.before.result===''?'—':change.before.result});
}

export function protocolRows(text:string,columns?:[number,number,number]):ProtocolRow[] {
  const clean = text.replace(/^\uFEFF/,'').trim();
  if (clean.length>1000000) throw Error('Слишком много текста');
  if (clean.startsWith('[')) {
    const rows = JSON.parse(clean);
    if (!Array.isArray(rows) || !rows.length || rows.length>5000 ||
        !rows.every(r=>validRow(r) && Object.keys(r).every(k=>['name','place','result','qualification'].includes(k))))
      throw Error('Проверь поля name, place, result');
    return rows;
  }
  const lines = clean.split(/\r?\n/).filter(Boolean);
  const rows:ProtocolRow[] = [];
  let fields = columns??[0,1,2];
  let qualification=false;
  for (const line of lines) {
    const delimiter=line.includes('\t')?'\t':line.includes(';')?';':',';
    const cells:string[]=[];
    let quoted=false, value='';
    for(let i=0;i<line.length;i++) {
      if(line[i]==='"') {
        if(quoted && line[i+1]==='"') { value+='"'; i++; }
        else quoted=!quoted;
      } else if(!quoted && line[i]===delimiter) {cells.push(value.trim());value='';}
      else value+=line[i];
    }
    if(quoted) throw Error('Незакрытые кавычки');
    cells.push(value.trim());
    const nameIndex = cells.findIndex(c=>/^(фио|имя|участник|name|спортсмен)$/i.test(c));
    if (!columns && nameIndex>=0 && cells.some(c=>/^(место|place|rank|итог|очки|результат|result|score|сумма|квалификация)$/i.test(c))) {
      qualification=cells.includes('Этап квалификации') || cells.some(c=>/^квалификация$/i.test(c));
      fields=[cells.findIndex(c=>/^(место|place|rank)$/i.test(c)),nameIndex,cells.findIndex(c=>/^(итог|очки|результат|result|score|сумма|квалификация)$/i.test(c))];
      continue;
    }
    const [rank,name,result]=fields.map(i=>cells[i] ?? '');
    const status=/^(dnf|dsq|dns|днф|н\/я)$/i.test(rank);
    const row={...(qualification?{qualification:true as const}:{}),place:rank && rank!=='—' && !status ? Number(rank.replace(/^[=~]|[.)]$/g,'')) : null,name,result:result || (status?rank:'')};
    if (validRow(row)) rows.push(row);
  }
  if (!rows.length || rows.length>5000) throw Error('Нужны столбцы «Место», «ФИО», «Результат»');
  return rows;
}

export function acceptProtocol(start:TournamentStart,row:ProtocolRow,source:string,original?:OriginalProtocol):TournamentStart {
  if(!row.qualification) return {...start,...applyProtocol(start,row,source,original)};
  const options=start.stages?.filter(s=>s.kind==='qualification')??[];
  if(options.length>1) throw Error('Несколько квалификаций. Укажи результат вручную в нужном этапе.');
  const stage:TournamentStage=options[0]??{id:crypto.randomUUID(),kind:'qualification',entryId:null,seriesIds:[],place:null,result:'',opponent:''};
  const next=applyProtocol({...stage,imported:start.imported},row,source,original);
  if(!next.imported || next.imported===start.imported) return start;
  const updated={...stage,place:next.place,result:next.result};
  return {...start,stages:options.length?start.stages!.map(s=>s.id===stage.id?updated:s):[updated,...start.stages??[]],
    imported:{...next.imported,stageId:stage.id,...(!options.length && {created:true as const})}};
}

export function revertProtocol(start:TournamentStart):TournamentStart {
  const change=start.imported;
  if(!change?.stageId) return {...start,...undoProtocol(start)};
  return {...start,imported:change.previous,stages:start.stages?.flatMap(stage=>{
    if(stage.id!==change.stageId) return [stage];
    const {result,place}=undoProtocol({...stage,imported:change});
    if(change.created && !stage.rivals?.length && !stage.entryId && !stage.date && !stage.title && !stage.time && !stage.shift && !stage.target && !stage.position && !result && !place) return [];
    return [{...stage,result,place}];
  })};
}

type PdfCell={x:number;y:number;text:string};
export function protocolPage(items:PdfCell[]) {
  // Adjacent baselines can differ slightly across columns in the same row.
  const rows:PdfCell[][]=[];
  for(const item of [...items].sort((a,b)=>b.y-a.y)) {
    const row=rows.at(-1);
    if(!row || row[0].y-item.y>2.5) rows.push([item]); else row.push(item);
  }
  let header:PdfCell[]|undefined;
  const lines:string[]=[];
  for(const row of rows) {
    row.sort((a,b)=>a.x-b.x);
    if(row.some(c=>c.text==='Спортсмен') && row.some(c=>c.text==='Место')) {
      header=row;
      const isQual=row.some(c=>/^\d+\s*[мm]-\d/.test(c.text)) && row.some(c=>c.text==='Итог');
      lines.push('Место\tСпортсмен\tРезультат'+(isQual?'\tЭтап квалификации':''));
      continue;
    }
    if(!header || !/^\d+[.)]?$/.test(row[0].text) || !row[1] || !/[а-яa-z]/i.test(row[1].text)) continue;
    const total=header.find(c=>c.text==='Итог');
    const seed=header.find(c=>c.text==='Квал.');
    const key=total??seed;
    if(!key) continue;
    const value=row.find(c=>c.x>=key.x-4 && c.x<=key.x+19 && /^(?:\d{1,4}(?:\s*[-–]\s*\d+)?|DNF|DSQ|DNS)$/i.test(c.text));
    if(!value) continue;
    const result=seed && !total?'Квалификация '+value.text.split(/[-–]/)[0].trim():value.text;
    lines.push([row[0].text,row[1].text,result].join('\t'));
  }
  return lines;
}
const limit = maxBytes;
export async function readGrid(file:File,pageNumber:number) {
  if(file.size>limit || !Number.isSafeInteger(pageNumber) || pageNumber<1)throw Error('Проверь страницу и размер файла до 64 МБ.');
  const pdf=await import('pdfjs-dist');
  pdf.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const task=pdf.getDocument({data:await file.arrayBuffer(),isEvalSupported:false});
  try {
    const doc=await task.promise;
    if(pageNumber>doc.numPages)throw Error('Страниц в файле · '+doc.numPages);
    const page=await doc.getPage(pageNumber);
    const cells=(await page.getTextContent()).items.flatMap(item=>'str' in item && item.str.trim()?
      [{x:Math.round(item.transform[4]),y:Math.round(item.transform[5]),text:item.str.trim()}]:[]);
    if(cells.length>3500)throw Error('Слишком много строк. Используй запрос для GPT.');
    return (await import('./bracket-document.ts')).gridPage(cells,pageNumber,file.name);
  } finally {await task.destroy();}
}
export async function protocolText(file:File) {
  if(file.size>limit) throw Error('Файл больше 64 МБ');
  if(/\.xlsx$/i.test(file.name)) {
    const files=checkedUnzip(new Uint8Array(await file.arrayBuffer()),{
      maxInputBytes:limit,maxExpandedBytes:20*1024*1024,maxEntries:500,allowedName:()=>true
    });
    function nodes(path:string,tag:string) {
      const xml = new TextDecoder().decode(files[path]);
      if (/<!DOCTYPE/i.test(xml)) throw Error('Недопустимый XML');
      return [...new DOMParser().parseFromString(xml,'application/xml').getElementsByTagName(tag)];
    }
    const strings = nodes('xl/sharedStrings.xml','si').map(n=>n.textContent);
    return Object.keys(files).filter(k=>/^xl\/worksheets\/sheet\d+\.xml$/.test(k)).flatMap(path=>
      nodes(path,'row').map(row=>{
        const values:string[]=[];
        for (const cell of row.getElementsByTagName('c')) {
          const ref=cell.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0];
          const index=ref ? [...ref].reduce((n,c)=>26*n+c.charCodeAt(0)-64,0)-1 : values.length;
          if(index>=100) continue;
          const val=cell.querySelector('v,t')?.textContent ?? '';
          values[index]=cell.getAttribute('t')==='s' ? strings[Number(val)] ?? '' : val;
        }
        return values.join('\t');
      })).join('\n');
  }
  if(!/\.pdf$/i.test(file.name)) {
    const bytes=await file.arrayBuffer();
    try {return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
    catch {return new TextDecoder('windows-1251').decode(bytes);}
  }
  const pdf = await import('pdfjs-dist');
  pdf.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const task=pdf.getDocument({data:await file.arrayBuffer(),isEvalSupported:false});
  try {
    const doc=await task.promise;
    if(doc.numPages>80) throw Error('Больше 80 страниц');
    const lines:string[]=[];
    for(let i=1;i<=doc.numPages;i++) {
      const page=await doc.getPage(i);
      const cells=(await page.getTextContent()).items.flatMap(item=>'str' in item && item.str.trim()?
        [{x:item.transform[4],y:item.transform[5],text:item.str.trim()}]:[]);
      lines.push(...protocolPage(cells));
    }
    return lines.join('\n');
  } finally { await task.destroy(); }
}
