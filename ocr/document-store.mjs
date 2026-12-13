import {mergeFieldCorrections} from './field-corrections.mjs';
import {verifyDocument} from './auto-verify.mjs';
import fs from 'node:fs/promises';import path from 'node:path';
import {visiblePages} from './progressive-results.mjs';
import {transaction} from '../db/index.mjs';import {audit,HttpError} from '../security.mjs';
const stamp = profile => profile ? performance.now() : 0;
function duration(profile, key, started){
  if (profile) profile[key] = (profile[key] ?? 0) + performance.now() - started;
}
export function publicDocument(job){const {dir,ownerId,created,persisting,readerCheckpoint,fieldCorrections,previewPages,...data}=job;return {...data,pages:visiblePages(job)};}
export function publicProgress(job){
  const {id,name,status,message,completed,total,pageProgress,verified,verifyTotal,pageEngines}=job;
  const fields=(job.pages||[]).flatMap(page=>page.fields||[]);
    return {id,name,status,message,completed,total,pageProgress,verified,verifyTotal,pageEngines,processingPhase:job.processingPhase,fieldSequence:job.fieldSequence,
    fieldsFound:fields.length,fieldsChecked:fields.filter(f=>f.backgroundVerification==='complete').length,
    fieldsReady:fields.filter(f=>f.fieldReady===true).length,
    fieldsAgreed:fields.filter(f=>f.backgroundVerification==='complete'&&f.ocrComparison?.agreed).length,
    previewRevision:job.previewRevision||0,partialResultsAvailable:Boolean(job.previewPages?.length||job.pages?.length)};
}
export function createDocumentStore(pool,runtime){
 async function create(job,bytes,actor,ctx){await transaction(pool,async c=>{
  await c.query("INSERT INTO documents(id,owner_id,name,sha256,status,result) VALUES($1,$2,$3,$4,$5,$6)",[job.id,actor.id,job.name,job.sha256,job.status,publicDocument(job)]);
  await c.query("INSERT INTO document_assets(document_id,name,data) VALUES($1,'input.pdf',$2)",[job.id,bytes]);await audit(c,actor,'document_created','documents',job.id,{},ctx);
 });}
 async function load(id,ownerId,profile){
  let started=stamp(profile);
  const r=await pool.query('SELECT * FROM documents WHERE id=$1 AND owner_id=$2',[id,ownerId]);
  duration(profile,'documentLoadMs',started);
  if(!r.rowCount)return null;
  const row=r.rows[0],dir=path.join(runtime,id);
  await fs.mkdir(dir,{recursive:true});
  started=stamp(profile);
  const assets=(await pool.query('SELECT name,data FROM document_assets WHERE document_id=$1',[id])).rows;
  duration(profile,'inputAssetFetchMs',started);
  started=stamp(profile);
  for(const a of assets)await fs.writeFile(path.join(dir,a.name),a.data);
  duration(profile,'inputScratchWriteMs',started);
  return {...row.result,id,ownerId,dir,name:row.name,sha256:row.sha256,status:row.status,version:row.version,created:new Date(row.created_at).getTime()};
 }
 async function markProcessing(job){
  const result=await pool.query("UPDATE documents SET status='processing',result=jsonb_set(result,'{pipelineMode}',to_jsonb($4::text),true),updated_at=now() WHERE id=$1 AND owner_id=$2 AND status IN ('queued','processing') AND version=$3",[job.id,job.ownerId,job.version||0,job.pipelineMode||'legacy']);
  return result.rowCount===1;
 }
 async function publishPreviews(job,pages){
  for(const page of pages){
   const name=`page-${page.number}.png`;
   const data=await fs.readFile(path.join(job.dir,name));
   await pool.query('INSERT INTO document_assets(document_id,name,data) SELECT id,$2,$3 FROM documents WHERE id=$1 AND owner_id=$4 AND status=\'processing\' ON CONFLICT(document_id,name) DO UPDATE SET data=EXCLUDED.data',[job.id,name,data,job.ownerId]);
  }
 }
 async function checkpoint(job,key,reading){
  if(job.pipelineMode!=='parallel-three-reader'||!/^[a-f0-9]{64}$/.test(key)||reading?.state!=='read')throw Error('Invalid OCR checkpoint');
  const result=await pool.query("UPDATE documents SET result=jsonb_set(result,'{readerCheckpoint}',COALESCE(result->'readerCheckpoint','{}'::jsonb)||jsonb_build_object($3::text,$4::jsonb),true) WHERE id=$1 AND owner_id=$2 AND status='processing'",
   [job.id,job.ownerId,key,JSON.stringify(reading)]);
  if(result.rowCount!==1)throw Error('OCR checkpoint could not be saved');
  job.readerCheckpoint??={};job.readerCheckpoint[key]=reading;
 }
 async function save(job,actor,action,metadata={},ctx={},assets=false,profile){
  const started=stamp(profile);
  const files=assets?(await fs.readdir(job.dir)).filter(n=>/^page-\d+\.png$/.test(n)):[];
  let committedVersion;
  await transaction(pool,async c=>{
   const current=(await c.query('SELECT result,version FROM documents WHERE id=$1 AND owner_id=$2 FOR UPDATE',[job.id,job.ownerId])).rows[0];
   if(!current)throw new HttpError(409,'Document was deleted.');
   const corrections=current.result?.fieldCorrections||{};
   let step=stamp(profile);
   const stored={...publicDocument(job),...(job.status!=='complete'&&job.readerCheckpoint?{readerCheckpoint:job.readerCheckpoint}:{}),
    ...(job.readerDiagnostics?{readerDiagnostics:{...job.readerDiagnostics,persistence:'completed',phase:job.status==='complete'?'complete':'failed'}}:{})};
   mergeFieldCorrections(stored,corrections);
   if(Object.keys(corrections).length){stored.fieldCorrections=corrections;verifyDocument(stored);}
   const updated=await c.query('UPDATE documents SET result=$1,status=$2,updated_at=now(),version=version+1 WHERE id=$3 AND owner_id=$4 AND version=$5 RETURNING version',[stored,job.status,job.id,job.ownerId,current.version]);
   duration(profile,'resultUpdateMs',step);
   if(!updated.rowCount)throw new HttpError(409,'Document changed or was deleted. Reload before saving.');
   committedVersion=updated.rows[0].version;
   // publishPreviews already stored these pages. Do not send each PNG to the database twice.
   const storedPreviews=new Set(files.length?((await c.query("SELECT name FROM document_assets WHERE document_id=$1 AND name<>'input.pdf'",[job.id]))?.rows||[]).map(row=>row.name):[]);
   for(const name of files){
    if(storedPreviews.has(name))continue;
    step=stamp(profile);
    const data=await fs.readFile(path.join(job.dir,name));
    duration(profile,'previewScratchReadMs',step);
    step=stamp(profile);
    await c.query('INSERT INTO document_assets(document_id,name,data) VALUES($1,$2,$3) ON CONFLICT(document_id,name) DO UPDATE SET data=EXCLUDED.data',[job.id,name,data]);
    duration(profile,'previewDbWriteMs',step);
   }
   step=stamp(profile);
   await audit(c,actor,action,'documents',job.id,metadata,ctx);
   duration(profile,'auditWriteMs',step);
  });
  duration(profile,'persistenceCommitMs',started);
  if(profile&&assets)profile.previewAssetsCommitted=files.length;
  job.version=committedVersion;
 }
 async function remove(job,actor,ctx){await transaction(pool,async c=>{const r=await c.query('DELETE FROM documents WHERE id=$1 AND owner_id=$2',[job.id,actor.id]);if(r.rowCount)await audit(c,actor,'document_deleted','documents',job.id,{status:job.status},ctx);});}
 return {create,load,markProcessing,publishPreviews,checkpoint,save,remove};
}
