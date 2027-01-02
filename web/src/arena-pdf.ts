import {PDFDocument,rgb,type PDFPage} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import {wrapPdfText} from './technique-pdf.ts';
import {loadReportFonts} from './report-share-session.ts';
import type {publicResults} from './arena-archive.ts';

export async function arenaPdf(data:ReturnType<typeof publicResults>,fonts=loadReportFonts()) {
  const doc=await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const bytes=await fonts;
  const regular=await doc.embedFont(bytes.regular,{subset:true});
  const bold=await doc.embedFont(bytes.bold,{subset:true});
  const ink=rgb(.08,.18,.18),green=rgb(.06,.38,.31),light=rgb(.93,.97,.95);
  let page:PDFPage,y=0;
  doc.setTitle(data.title);
  function newPage() {
    page=doc.addPage([595,842]);y=795;
    page.drawText('FableShot    /    Протокол    ·    '+(data.date?data.date.split('-').reverse().join('.')+'    ·    ':'')+'версия '+data.revision+'    /    '+doc.getPageCount(),{x:36,y,font:bold,size:10,color:green});
    y-=31;
    for(const line of wrapPdfText(data.title.replace(/[\r\n]/g,' '),515,s=>bold.widthOfTextAtSize(s,18))) {
      page.drawText(line,{x:36,y,font:bold,size:18,color:ink});y-=24;
    }
  }
  function table(headers:string[],widths:number[],rows:string[][]) {
    function draw(cells:string[],head:boolean,index:number) {
      const font=head?bold:regular;
      const lines=cells.map((c,i)=>wrapPdfText(c.replace(/[\r\n]/g,' ')||'—',widths[i]-12,s=>font.widthOfTextAtSize(s,10)));
      const height=Math.max(...lines.map(l=>l.length))*14+10;
      if(!head && y-height<36){newPage();draw(headers,true,0);}
      if(head || index%2===1)page.drawRectangle({x:36,y:y-height,width:523,height,color:head?green:light});
      let x=42;
      lines.forEach((list,i)=>{
        list.forEach((line,j)=>page.drawText(line,{x,y:y-15-j*14,font,size:10,color:head?rgb(1,1,1):ink}));
        x+=widths[i];
      });
      y-=height;
    }
    if(y<115)newPage();
    draw(headers,true,0);rows.forEach((row,i)=>draw(row,false,i));y-=22;
  }
  newPage();
  table(['Место','Участник','Состав','Очки','Посев','Статус'],[47,118,145,61,50,102],
    data.people.map(p=>[String(p.place??''),p.name,p.team,String(p.points??''),String(p.seed??''),p.status]));
  if(data.grid.length)table(['Этап','Сторона 1','Сторона 2','Счёт','Победитель'],[65,120,120,98,120],
    data.grid.map(m=>[m.round,m.left,m.right,m.score,m.winner]));
  return doc.save();
}
