import {organize,getLines} from './extract.mjs';
import {extractAccurate,normalizeReading} from './accuracy.mjs';

export function tesseractPreview(data,page){
  const organized=organize(data,page);
  const tokens=getLines(data.blocks).flatMap(line=>line.words||[]);
  // Reuse layout detection, but this is explicitly ONE reader, never consensus.
  Object.assign(organized,extractAccurate(tokens,data,organized,(label,reading)=>({
    value:normalizeReading(label,reading.text),status:'provisional',reason:'Tesseract preview; verification pending',
  })));
  organized.fields=organized.fields.map(field=>({group:field.group,label:field.label,
    value:field.value,bbox:field.bbox,status:'provisional',verificationPending:true,
    verification:{status:'pending',messages:[]},previewReader:'Tesseract'}));
  return organized;
}

export function visiblePages(job){
  if(job.status==='complete')return job.pages||[];
  const pages=new Map((job.previewPages||[]).map(page=>[page.number,page]));
  for(const page of job.pages||[]){
    const preview=pages.get(page.number);
    // Preserve the first readable value while the independent checks run.
    const fields=(page.fields||[]).map((field,index)=>{
      if(field.backgroundVerification==='complete'&&field.fieldReady!==false)return field;
      if(job.fieldSequence){
        const active=job.activeField?.page===page.number&&job.activeField?.index===index;
        return {group:field.group,label:field.label,bbox:field.bbox,value:'',
          status:'pending',verificationPending:true,verificationQueued:!active,
          verificationActive:active,verification:{status:'pending',messages:[]}};
      }
      const first=preview?.fields.find(f=>f.group===field.group&&f.label===field.label);
      return {...field,value:first?.value??field.value,verificationPending:true,
        status:'provisional',verification:{status:'pending',messages:[]},ocrComparison:undefined};
    });
    pages.set(page.number,{...page,fields});
  }
  return [...pages.values()].sort((a,b)=>a.number-b.number).map(page=>job.status==='error'
    ? {...page,fields:(page.fields||[]).map(field=>field.verificationPending
      ? {...field,verificationInterrupted:true}:field)}:page);
}
