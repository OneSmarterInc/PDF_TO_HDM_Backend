import fs from 'node:fs/promises';
import path from 'node:path';
import {createManualAi,aiError} from './manual-ai.mjs';
import {providerConfig,providerReader,verifyProviderKey} from './api-providers.mjs';
import {createOvisReader} from './ovis-ocr.mjs';

export function manualAiRuntime({pool,env,runtime,ocrDir,python,run,liveDocument}){
 const origin=env.OCR_MANUAL_OVIS_ORIGIN||env.OCR_OVIS_ORIGIN;
 const localReader=origin?createOvisReader(origin):null;
 return createManualAi({localReader,
  async connectApi(id,key){
   const provider=providerConfig(id,env);let failure;
   if(!await verifyProviderKey(provider,key,undefined,error=>{failure=error;}))throw aiError(409,failure?.message||'Provider connection failed.');
   return providerReader(provider,key,{timeoutMs:60000});
  },
  async prepare(ownerId,{documentId,page:pi,field:fi}){
   const {rows}=await pool.query('SELECT result,status FROM documents WHERE id=$1 AND owner_id=$2',[documentId,ownerId]);
   if(!rows.length)throw aiError(404,'Document not found.');
   const stored=typeof rows[0].result==='string'?JSON.parse(rows[0].result):rows[0].result;
   const doc=liveDocument(documentId)||stored;
   const page=doc?.pages?.[pi],field=page?.fields?.[fi];
   if(!field||(rows[0].status!=='complete'&&field.fieldReady!==true))throw aiError(409,'Wait until this field finishes OCR.');
   const b=field.bbox,box=b&&[b.x0,b.y0,b.x1,b.y1];
   if(!box?.every(Number.isFinite)||!(page.width>0&&page.height>0)||!(box[0]>=0&&box[1]>=0&&box[2]>box[0]&&box[3]>box[1]&&box[2]<=page.width&&box[3]<=page.height))throw aiError(409,'This field has no reliable source box for an AI check.');
   return {label:field.label,box,width:page.width,height:page.height,number:page.number,originalValue:field.value||''};
  },
  async execute(job,reader,signal){
   const snapshot=job.snapshot;
   const {rows}=await pool.query('SELECT a.data FROM document_assets a JOIN documents d ON d.id=a.document_id WHERE d.id=$1 AND d.owner_id=$2 AND a.name=$3',[job.documentId,job.ownerId,`page-${snapshot.number}.png`]);
   if(!rows.length)throw aiError(404,'Document preview unavailable.');
   const dir=await fs.mkdtemp(path.join(runtime,'manual-ai-'));
   try{
    const source=path.join(dir,'page.png'),crop=path.join(dir,'field.png');
    await fs.writeFile(source,rows[0].data);
    await run(python,[path.join(ocrDir,'manual_ai_crop.py'),source,crop,JSON.stringify(snapshot)],{signal,timeout:15000,maxBuffer:1024*1024,windowsHide:true});
    const result=await reader(crop,snapshot.label,signal);
    // No raw provider output, key, or automatic document mutation.
    const text=typeof result.text==='string'?result.text.slice(0,4000):'';
    return {state:result.state,text,reader:reader.readerName||job.method,error:result.error,
     originalValue:snapshot.originalValue,matches:result.state==='read'&&text.trim()===snapshot.originalValue.trim()};
   }finally{await fs.rm(dir,{recursive:true,force:true});}
  },
 });
}
