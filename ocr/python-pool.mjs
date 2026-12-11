import {spawn,execFile} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';

const prefix='PERSISTENT_OCR:';
const stopped=()=>Object.assign(new Error('OCR worker stopped'),{name:'AbortError'});
function terminate(worker) {
 if(worker.dead&&worker.terminating)return;
 worker.dead=true;worker.terminating=true;
 const child=worker.process;
 // Windows venv launchers may own a second Python process. Kill both, not just
 // the launcher, before allowing job cleanup or starting replacement inference.
 if(process.platform==='win32'&&child.pid&&child.exitCode===null&&child.signalCode===null){
  execFile('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{child.kill();});
 }else child.kill();
}

// Each process handles one request at a time. Failures terminate it before reuse.
export class PythonOcrPool {
 #workers=new Set(); #queue=[]; #closed=false;
 constructor({python,script,env,size=1,args=[]}) {
  if(!Number.isInteger(size)||size<1||size>2)throw Error('Invalid OCR pool size');
  this.config={python,script,env,size,args};
 }
 run(script,args,{signal,timeout=120000,maxBuffer=1024*1024}={}) {
  const stdout=new EventEmitter();stdout.setEncoding=()=>stdout;
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  promise.child={stdout};
  const job={id:randomUUID(),script,args,signal,stdout,resolve,reject,maxBuffer,output:'',bytes:0,finished:false};
  job.abort=()=>this.#fail(job,signal.reason||stopped());
  job.timer=setTimeout(()=>this.#fail(job,Object.assign(new Error('OCR worker timed out'),{name:'TimeoutError',killed:true})),timeout);
  signal?.addEventListener('abort',job.abort,{once:true});
  this.#queue.push(job);
  if(this.#closed||signal?.aborted)this.#fail(job,signal?.reason||stopped());
  else queueMicrotask(()=>this.#dispatch());
  return promise;
 }
 #finish(job,error) {
  if(job.finished)return;
  job.finished=true;
  clearTimeout(job.timer);job.signal?.removeEventListener('abort',job.abort);
  this.#queue=this.#queue.filter(item=>item!==job);
  if(job.worker)job.worker.job=null;
  if(error)job.reject(error);else job.resolve({stdout:job.output,stderr:''});
  queueMicrotask(()=>this.#dispatch());
 }
 #fail(job,error) {
  if(job.finished||job.failure)return;
  job.failure=error;
  if(job.worker)terminate(job.worker);
  else this.#finish(job,error);
 }
 #spawn() {
  const {python,script,env,args}=this.config;
  const process=spawn(python,[...args,script],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const worker={process,job:null,dead:false,buffer:'',stderr:''};
  worker.closed=new Promise(resolve=>{worker.resolveClosed=resolve;});
  this.#workers.add(worker);
  process.stdout.setEncoding('utf8');process.stderr.setEncoding('utf8');
  process.stderr.on('data',chunk=>{worker.stderr=(worker.stderr+chunk).slice(-32768);});
  process.stdout.on('data',chunk=>{
   worker.buffer+=chunk;
   if(Buffer.byteLength(worker.buffer)>8*1024*1024){
    if(worker.job)this.#fail(worker.job,Error('Oversized OCR worker frame'));
    else terminate(worker);
    return;
   }
   let end;
   while((end=worker.buffer.indexOf('\n'))>=0){
    const line=worker.buffer.slice(0,end);worker.buffer=worker.buffer.slice(end+1);
    if(!line.startsWith(prefix))continue; // Native libraries may write startup diagnostics.
    const job=worker.job;
    if(!job||job.failure)continue;
    try{
     const event=JSON.parse(line.slice(prefix.length));
     if(event.id!==job.id)throw Error('Mismatched OCR worker response');
     if(event.type==='started'){
      job.stdout.emit('workerStarted',event.pid);
     }else if(event.type==='stdout'){
      if(typeof event.data!=='string')throw Error('Invalid OCR worker output');
      job.bytes+=Buffer.byteLength(event.data);
      if(job.bytes>job.maxBuffer)throw Object.assign(Error('OCR output limit exceeded'),{code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'});
      job.output+=event.data;job.stdout.emit('data',event.data);
     }else if(event.type==='done')this.#finish(job);
     else if(event.type==='error')throw Object.assign(Error('OCR stage failed'),{code:1,stderr:String(event.error).slice(-32768)});
     else throw Error('Invalid OCR worker response');
    }catch(error){this.#fail(job,error);}
   }
  });
  process.on('error',error=>{worker.error=error;worker.dead=true;});
  process.stdin.on('error',error=>{if(worker.job)this.#fail(worker.job,error);});
  process.on('close',(code,signal)=>{
   worker.dead=true;this.#workers.delete(worker);
   if(worker.job)this.#finish(worker.job,worker.job.failure||worker.error||Object.assign(Error('OCR worker exited before completion'),{code,signal,stderr:worker.stderr}));
   worker.resolveClosed();this.#dispatch();
  });
  return worker;
 }
 #dispatch() {
  if(this.#closed)return;
  for(const job of [...this.#queue]){
   if(job.finished||job.worker)continue;
   let worker=[...this.#workers].find(worker=>!worker.dead&&!worker.job);
   if(!worker){if(this.#workers.size>=this.config.size)return;worker=this.#spawn();}
   worker.job=job;worker.stderr='';job.worker=worker;
   worker.process.stdin.write(JSON.stringify({id:job.id,script:job.script,args:job.args})+'\n',error=>{if(error)this.#fail(job,error);});
  }
 }
 async close() {
  this.#closed=true;
  const workers=[...this.#workers];
  for(const job of [...this.#queue])this.#fail(job,stopped());
  for(const worker of workers)terminate(worker);
  await Promise.all(workers.map(worker=>worker.closed));
 }
}
