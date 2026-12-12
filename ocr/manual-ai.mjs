import {randomUUID} from 'node:crypto';

export const aiError=(status,message)=>Object.assign(new Error(message),{status});
// A separate bounded queue: no OCR slot, OCR limiter, or document mutation.
export function createManualAi({connectApi,localReader,prepare,execute,saved,now=Date.now}) {
 const connections=new Map(),jobs=new Map(),connecting=new Set();
 let running=false,closed=false,drained=Promise.resolve();
 const publicJob=job=>({id:job.id,documentId:job.documentId,page:job.page,field:job.field,
  label:job.label,method:job.method,status:job.status,result:job.result,error:job.error});
 function sweep(){
  for(const [id,c] of connections)if(c.expires<=now())connections.delete(id);
  for(const [id,j] of jobs)if(!['queued','running'].includes(j.status)&&j.expires<=now())jobs.delete(id);
 }
 const cleanup=setInterval(sweep,60000).unref();
 async function drain(){
  if(running||closed)return;
  const job=[...jobs.values()].find(j=>j.status==='queued');
  if(!job)return;
  running=true;job.status='running';
  let finished;drained=new Promise(resolve=>{finished=resolve;});
  try{
   const result=await execute(job,job.reader,job.controller.signal);
   if(job.controller.signal.aborted)throw job.controller.signal.reason;
   job.result=result;job.status='complete';
  }catch{
   job.status=job.controller.signal.aborted?'cancelled':'error';
   job.error=job.status==='cancelled'?'AI check cancelled.':'AI check could not finish. Retry or choose another method.';
  }finally{
   delete job.reader;delete job.snapshot;
   job.expires=now()+60*60*1000;running=false;finished();void drain();
  }
 }
 return {
  async options(ownerId){return {localAvailable:Boolean(localReader),providers:['openai','claude','gemini'],...(saved?await saved.get(ownerId):{})};},
  async disconnect(ownerId){if(saved)await saved.remove(ownerId);for(const [id,c] of connections)if(c.ownerId===ownerId)connections.delete(id);return {ok:true};},
  async connect(ownerId,{provider,apiKey}){
   sweep();
   if(closed)throw aiError(503,'AI service is stopping.');
   if(connecting.has(ownerId)||connecting.size>=2)throw aiError(429,'Another connection check is running. Retry shortly.');
   if(!['openai','claude','gemini'].includes(provider)||typeof apiKey!=='string'||! /^[!-~]{1,512}$/.test(apiKey))throw aiError(400,'Choose a provider and enter a valid API key.');
   if(connections.size>=100)throw aiError(429,'AI connections are busy. Retry later.');
   connecting.add(ownerId);
   try{
    if(saved)return await saved.connect(ownerId,provider,apiKey);
    const reader=await connectApi(provider,apiKey);
    if(closed)throw aiError(503,'AI service is stopping.');
    for(const [id,c] of connections)if(c.ownerId===ownerId&&c.provider===provider)connections.delete(id);
    const id=randomUUID();connections.set(id,{ownerId,reader,provider,expires:now()+20*60*1000});
    return {connection:id,method:provider,expiresInSeconds:1200};
   }finally{connecting.delete(ownerId);}
  },
  async submit(ownerId,input){
   sweep();
   if(closed)throw aiError(503,'AI service is stopping.');
   const {documentId,page,field,method,connection}=input;
   if(!/^[a-f0-9-]{36}$/.test(documentId||'')||![page,field].every(n=>Number.isInteger(n)&&n>=0)||!['api','local'].includes(method))throw aiError(400,'Choose a completed field and an AI method.');
   const existing=[...jobs.values()].find(j=>j.ownerId===ownerId&&j.documentId===documentId&&j.page===page&&j.field===field&&['preparing','queued','running'].includes(j.status));
   if(existing)return publicJob(existing);
   const pending=[...jobs.values()].filter(j=>['queued','running','preparing'].includes(j.status));
   if(pending.length>=8||pending.filter(j=>j.ownerId===ownerId).length>=3||jobs.size>=500)throw aiError(429,'AI check queue is full. Wait for a check to finish.');
   const c=connections.get(connection);
   const reader=method==='local'?localReader:c?.ownerId===ownerId?c.reader:null;
   if(!reader&&!(method==='api'&&saved))throw aiError(409,method==='local'?'Server model is not configured.':'Reconnect your API key; the connection may have expired.');
   const job={id:randomUUID(),ownerId,documentId,page,field,method:method==='local'?'Server model (OvisOCR3)':saved?input.provider:c.provider,status:'preparing',reader,controller:new AbortController()};
   // Reserve capacity before asynchronous I/O, including duplicate submissions.
   jobs.set(job.id,job);
   try{
    if(method==='api'&&saved){
     job.reader=await saved.reader(ownerId,input.provider);
     if(!job.reader)throw aiError(409,'Reconnect your API key for the selected provider.');
    }
    job.snapshot=await prepare(ownerId,input);
    if(job.controller.signal.aborted||closed){job.status='cancelled';job.expires=now()+60*60*1000;delete job.reader;delete job.snapshot;return publicJob(job);}
    job.label=job.snapshot.label;job.status='queued';void drain();return publicJob(job);
   }catch(error){jobs.delete(job.id);throw error;}
  },
  get(ownerId,id){sweep();const job=jobs.get(id);if(!job||job.ownerId!==ownerId)throw aiError(404,'AI check expired or the service restarted. Run the check again.');return publicJob(job);},
  cancel(ownerId,id){const job=jobs.get(id);if(!job||job.ownerId!==ownerId)throw aiError(404,'AI check not found.');if(['preparing','queued','running'].includes(job.status)){const queued=job.status!=='running';job.controller.abort();job.status='cancelled';job.expires=now()+60*60*1000;if(queued){delete job.reader;delete job.snapshot;}}return publicJob(job);},
  close(){closed=true;clearInterval(cleanup);connections.clear();for(const j of jobs.values())j.controller.abort();return drained;},
 };
}
