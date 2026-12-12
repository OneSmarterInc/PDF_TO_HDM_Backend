import {createHash} from 'node:crypto';
import {createInferenceLimiter} from './ovis-ocr.mjs';
import {abortable} from './cancellation.mjs';

export function providerLimits(env,aggregate,documentSlots,parallelism){
 return Object.fromEntries(['openai','claude','gemini'].map(id=>{
  const value=env['OCR_'+id.toUpperCase()+'_CONCURRENCY'];
  if(value===undefined)return [id,aggregate];
  const cap=Number(value);
  if(!Number.isInteger(cap)||cap<1||cap>4)throw Error('Provider OCR concurrency must be between 1 and 4');
  const local=createInferenceLimiter(Math.min(cap,parallelism),documentSlots*(parallelism+(env.OCR_PAGE_FIRST!=='0'?1:0)));
  return [id,(signal,execute)=>local(signal,()=>aggregate(signal,execute))];
 }));
}

export function parallelThreeReaderEnabled(env=process.env){
 const value=env.OCR_PARALLEL_THREE_READER_ENABLED??'0';
 if(!['0','1','false','true'].includes(value))throw Error('OCR_PARALLEL_THREE_READER_ENABLED must be 0, 1, false or true');
 return value==='1'||value==='true';
}

export function selectPipelineMode(job,enabled){
 if(job.pipelineMode!==undefined){
  if(!['legacy','parallel-three-reader'].includes(job.pipelineMode))throw Error('Invalid stored OCR pipeline mode');
  return job.pipelineMode;
 }
 return enabled?'parallel-three-reader':'legacy';
}

export function readerError(error){
 const cause=error?.cause||error;
 const timeout=cause?.name==='TimeoutError'||cause?.code==='ETIMEDOUT'||cause?.killed===true;
 return {code:timeout?'timeout':'reader_failed',status:timeout?'timeout':'failed',
  message:timeout?'Reader timed out':'Reader did not complete'};
}

export function checkpointKey({page,index,label,readerName,bytes}){
 return createHash('sha256').update(JSON.stringify([page,index,label,readerName]))
  .update(bytes).digest('hex');
}

// Retains the native evidence in the caller's existing data structures. Public
// diagnostics contain only lifecycle state and counters, never text or secrets.
export class ReaderCoordinator {
 constructor({signal,diagnostics={},clock=Date.now,maxFields=10000}){
  this.signal=signal;this.clock=clock;this.maxFields=maxFields;
  this.fields=new Map();this.active=new Set();this.closed=false;this.lastEnded=new Map();
  this.diagnostics=diagnostics;
  Object.assign(diagnostics,{mode:'parallel-three-reader',phase:'pdfium',readers:{},
   comparison:'pending',checkboxes:'pending',verification:'pending',persistence:'pending'});
  for(const reader of ['rapidocr','tesseract','ai'])diagnostics.readers[reader]={
   status:'pending',successfulFields:0,failedFields:0,requestCount:0,retryCount:0,
   timeoutCount:0,reusedFields:0,errors:{}};
 }
 start(reader){
  const state=this.diagnostics.readers[reader];
  state.startedAt??=new Date(this.clock()).toISOString();
  state.status='running';
  return state;
 }
 fail(reader,error){
  const state=this.start(reader),safe=readerError(error);
  state.errors[safe.code]=(state.errors[safe.code]||0)+1;
  if(safe.status==='timeout')state.timeoutCount++;
  state.failure=safe;
 }
 async run(reader,operation,{timeoutMs,onTimeout}={}){
  if(this.closed)throw Error('Reader collection already closed');
  this.signal.throwIfAborted();this.start(reader);
  const task=Promise.resolve().then(operation);
  this.active.add(task);
  const deadline=timeoutMs?AbortSignal.timeout(timeoutMs):null;
  try{return await (deadline?abortable(task,AbortSignal.any([this.signal,deadline])):task);}
  catch(error){
   this.signal.throwIfAborted();
   if(deadline?.aborted)await onTimeout?.();
   this.fail(reader,error);return undefined;
  }
  finally{this.active.delete(task);this.lastEnded.set(reader,this.clock());}
 }
 retryFields(fields){
  if(this.closed||this.finalizing)throw Error('Reader collection already closed');
  for(const field of fields){
   const key=field.page+':'+field.index,entry=this.fields.get(key);
   if(!entry)throw Error('Cannot retry an unregistered field');
   for(const [reader,outcome] of Object.entries(entry)){
    const state=this.diagnostics.readers[reader];
    if(outcome?.state==='read'||(outcome?.state===undefined&&typeof outcome?.text==='string'))state.successfulFields--;
    else state.failedFields--;
    state.retryCount++;
   }
   this.fields.set(key,{});
  }
 }
 register(fields){
  if(this.closed)throw Error('Reader collection already closed');
  for(const field of fields){
   const key=field.page+':'+field.index;
   if(this.fields.has(key))throw Error('Duplicate registered OCR field');
   if(this.fields.size>=this.maxFields)throw Error('OCR field queue capacity exceeded');
   this.fields.set(key,{});
  }
 }
 field(reader,field,outcome,{reused=false}={}){
  const entry=this.fields.get(field.page+':'+field.index);
  if(!entry||entry[reader])throw Error('Invalid or duplicate reader field mapping');
  entry[reader]=outcome||{state:'unavailable',error:'missing_reading'};
  const state=this.diagnostics.readers[reader];
  if(outcome?.state==='read'||(outcome?.state===undefined&&typeof outcome?.text==='string'))state.successfulFields++;
  else {
   state.failedFields++;
   const code=['http_401','http_403','http_404','http_429','http_503','timeout','unreadable','malformed_json','crop_unavailable','missing_reading','request_failed','truncated','invalid_field_mapping'].includes(outcome?.error)?outcome.error:'unavailable';
   state.errors[code]=(state.errors[code]||0)+1;
   if(code==='timeout')state.timeoutCount++;
  }
  if(reused)state.reusedFields++;
  if(!this.finalizing)this.lastEnded.set(reader,this.clock());
 }
 finish(){
  this.signal.throwIfAborted();
  if(this.active.size)throw Error('Cannot compare before all readers settle');
  this.finalizing=true;
  for(const [key,entry] of this.fields){
   const [page,index]=key.split(':').map(Number);
   for(const reader of ['rapidocr','tesseract','ai'].filter(reader=>this.diagnostics.readers[reader].status!=='disabled'))if(!entry[reader])this.field(reader,{page,index},{state:'unavailable',error:'missing_reading'});
  }
  for(const [reader,state] of Object.entries(this.diagnostics.readers)){
   if(state.status==='disabled')continue;
   state.status=state.failedFields||state.failure
    ? state.successfulFields?'partial':state.failure?.status||(state.timeoutCount?'timeout':'unavailable')
    : state.startedAt||state.successfulFields?'completed':'unavailable';
   const ended=this.lastEnded.get(reader)??this.clock();
   state.completedAt=new Date(ended).toISOString();
   state.durationMs=state.startedAt?ended-Date.parse(state.startedAt):0;
  }
  this.closed=true;
  this.diagnostics.phase='comparison';
 }
}
