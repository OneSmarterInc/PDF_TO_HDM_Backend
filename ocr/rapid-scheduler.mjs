import {EventEmitter} from 'node:events';
import {PythonOcrPool} from './python-pool.mjs';

// Bound resident RapidOCR processes across all document slots, not per job.
// A role change closes the old process before loading another model session.
export class RapidScheduler {
 constructor({limit=1,persistent=true,...config}){
  if(!Number.isInteger(limit)||limit<1||limit>4)throw Error('OCR_RAPID_MAX_PROCESSES must be between 1 and 4');
  this.config=config;this.persistent=persistent;this.queue=[];this.closed=false;
  this.lanes=Array.from({length:limit},()=>({busy:false,pool:null,role:null}));
 }
 run(role,args,options={}){
  const stdout=new EventEmitter();stdout.setEncoding=()=>stdout;
  const controller=new AbortController();
  const signal=options.signal?AbortSignal.any([options.signal,controller.signal]):controller.signal;
  let resolve,reject;
  const result=new Promise((yes,no)=>{resolve=yes;reject=no;});result.child={stdout};
  const job={role,args,options,stdout,controller,signal,resolve,reject,started:false,done:false};
  job.abort=()=>{if(!job.started)this.finish(job,signal.reason||Error('OCR request cancelled'));};
  signal.addEventListener('abort',job.abort,{once:true});
  job.timer=setTimeout(()=>controller.abort(Object.assign(Error('OCR admission or execution timed out'),{name:'TimeoutError'})),options.timeout??120000);
  this.queue.push(job);
  if(this.closed||signal.aborted)this.finish(job,signal.reason||Error('RapidOCR scheduler closed'));
  else queueMicrotask(()=>this.dispatch());
  return result;
 }
 finish(job,error,result){
  if(job.done)return;job.done=true;
  clearTimeout(job.timer);job.signal.removeEventListener('abort',job.abort);
  this.queue=this.queue.filter(item=>item!==job);
  if(error)job.reject(error);else job.resolve(result);
 }
 dispatch(){
  if(this.closed)return;
  for(const lane of this.lanes){
   if(lane.busy)continue;
   const job=this.queue.find(j=>!j.started&&!j.done);if(!job)return;
   lane.busy=true;job.started=true;
   lane.task=this.execute(lane,job);
  }
 }
 async execute(lane,job){
  let result,error;
  try{
   if(lane.pool&&lane.role!==job.role){await lane.pool.close();lane.pool=null;}
   job.signal.throwIfAborted();
   lane.pool??=new PythonOcrPool({...this.config,size:1});lane.role=job.role;
   const operation=lane.pool.run(job.role,job.args,{...job.options,signal:job.signal});
   operation.child.stdout.on('data',chunk=>job.stdout.emit('data',chunk));
   operation.child.stdout.on('workerStarted',pid=>job.stdout.emit('workerStarted',pid));
   result=await operation;
  }catch(e){error=e;}
  finally{
   if(!this.persistent||error||this.closed){await lane.pool?.close();lane.pool=null;lane.role=null;}
   this.finish(job,error,result);lane.busy=false;this.dispatch();
  }
 }
 async close(){
  this.closed=true;
  for(const job of [...this.queue])job.controller.abort(Object.assign(Error('RapidOCR scheduler closed'),{name:'AbortError'}));
  await Promise.all(this.lanes.map(async lane=>{await lane.pool?.close();await lane.task;lane.pool=null;}));
 }
}
