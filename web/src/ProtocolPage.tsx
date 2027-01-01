import { maxBytes } from './native-source-store.ts';
import {useEffect,useRef,useState} from 'react';

// Keep the bitmap local and bound its area independently of the page's physical dimensions.
export function ProtocolPage({file,page}:{file:File;page:number}) {
  const ref=useRef<HTMLCanvasElement>(null);
  const [zoom,setZoom]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    const canvas=ref.current!;
    const abort=new AbortController();
    canvas.width=0;
    setError('');
    setZoom(false);
    void (async()=>{
      if(file.size>maxBytes || !Number.isSafeInteger(page) || page<1)throw Error('Проверь страницу и размер файла до 64 МБ.');
      const pdf=await import('pdfjs-dist');
      pdf.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
      const data=await file.arrayBuffer();
      if(abort.signal.aborted)return;
      const task=pdf.getDocument({data,isEvalSupported:false});
      try{
        const doc=await task.promise;
        if(page>doc.numPages)throw Error('Страниц в файле · '+doc.numPages);
        const sheet=await doc.getPage(page);
        if(abort.signal.aborted)return;
        const bounds=sheet.getViewport({scale:1});
        const scale=Math.min(2100/Math.max(bounds.width,bounds.height),3);
        const viewport=sheet.getViewport({scale});
        if(!(viewport.width>=1 && viewport.height>=1))throw Error();
        canvas.width=Math.ceil(viewport.width);
        canvas.height=Math.ceil(viewport.height);
        const render=sheet.render({canvas,viewport});
        abort.signal.addEventListener('abort',()=>render.cancel(),{once:true});
        await render.promise;
      } finally {await task.destroy();}
    })().catch(e=>{if(!abort.signal.aborted)setError(e.message?.startsWith('Страниц') || e.message?.startsWith('Проверь')?e.message:'Не удалось показать PDF.');});
    return ()=>abort.abort();
  },[file,page]);
  return <div className="protocol-page">
    {error && <p role="status">{error}</p>}
    <button type="button" hidden={!!error} aria-label="Увеличить страницу" aria-pressed={zoom} onClick={()=>setZoom(!zoom)}>
      <canvas ref={ref} aria-label={'Страница '+page}/>
    </button>
  </div>;
}
