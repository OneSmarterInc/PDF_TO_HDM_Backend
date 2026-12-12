import fs from 'node:fs/promises';
import path from 'node:path';
import {createManualAi,aiError} from './manual-ai.mjs';
import {ProviderConnectionError} from './api-providers.mjs';
import {createReaderPreferences} from './reader-preferences.mjs';
import {createOvisReader} from './ovis-ocr.mjs';

export function manualAiRuntime({pool,env,runtime,ocrDir,python,run,liveDocument}){
 const origin=env.OCR_MANUAL_OVIS_ORIGIN||env.OCR_OVIS_ORIGIN;
 const localReader=origin?createOvisReader(origin):null;
 const preferences=createReaderPreferences(pool,env,{timeoutMs:60000});
 return createManualAi({localReader,saved:{
  async get(owner){const settings=await preferences.get(owner);return {keyStorageAvailable:settings.available,savedConnection:settings.hasKey&&!settings.needsReplacement?{method:settings.provider,saved:true}:null,needsReplacement:settings.needsReplacement};},
  async connect(owner,provider,apiKey){
   try{
    const result=await preferences.update(owner,{enabled:false,provider,apiKey});
    if(!result)throw aiError(409,'Secure key storage is unavailable or another connection change is running. Ask your administrator to configure OCR_USER_API_KEY_SECRET.');
    return {method:provider,saved:true};
   }catch(error){throw error.status?error:aiError(409,error instanceof ProviderConnectionError?error.message:'Could not save the API connection. Please retry.');}
  },
  async reader(owner,provider){const reader=await preferences.manualReaderFor(owner);return reader?.providerId===provider?reader:null;},
  async remove(owner){await preferences.remove(owner);},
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
