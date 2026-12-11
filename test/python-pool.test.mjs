import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PythonOcrPool} from '../ocr/python-pool.mjs';
const create=size=>new PythonOcrPool({python:process.execPath,script:fileURLToPath(new URL('helpers/pool-worker.mjs',import.meta.url)),env:process.env,size});
const pid=result=>result.stdout.split(':')[0];

test('reuses a process while keeping concurrent requests and streamed output separate',async()=>{
 const pool=create(1);
 try{
  const a=pool.run('echo',['first','20']),b=pool.run('echo',['second']);
  let streamed='';a.child.stdout.on('data',chunk=>{streamed+=chunk;});
  const [first,second]=await Promise.all([a,b]);
  assert.equal(pid(first),pid(second));assert.equal(streamed,first.stdout);
  assert.match(first.stdout,/:first\n$/);assert.match(second.stdout,/:second\n$/);
 }finally{await pool.close();}
});
test('pool size bounds parallel processes',async()=>{
 const pool=create(2);
 try{
  const results=await Promise.all(Array.from({length:6},(_,i)=>pool.run('echo',[String(i),'25'])));
  assert.equal(new Set(results.map(pid)).size,2);
  results.forEach((r,i)=>assert.match(r.stdout,new RegExp(':'+i+'\\n$')));
 }finally{await pool.close();}
});
test('cancelling active work kills its process before the next request',async()=>{
 const pool=create(1),controller=new AbortController();
 try{
  const request=pool.run('hang',['cancelled'],{signal:controller.signal});
  const rejected=assert.rejects(request,/cancelled/);
  const [first]=await once(request.child.stdout,'data');controller.abort(Error('cancelled'));
  await rejected;
  const next=await pool.run('echo',['fresh']);assert.notEqual(pid(next),first.split(':')[0]);
 }finally{await pool.close();}
});
test('queued timeout does not terminate the active request',async()=>{
 const pool=create(1);
 try{
  const active=pool.run('echo',['active','200']);
  await once(active.child.stdout,'data');
  await assert.rejects(pool.run('echo',['expired'],{timeout:20}),{name:'TimeoutError'});
  const first=await active,next=await pool.run('echo',['next']);assert.equal(pid(first),pid(next));
 }finally{await pool.close();}
});
for(const [script,options,match] of [
 ['hang',{timeout:100},/timed out/],['crash',{},/exited/],['wrong-id',{},/Mismatched/],['big',{maxBuffer:10},/limit exceeded/],
])test(`${script} cannot become a successful reading and the pool recovers`,async()=>{
 const pool=create(1);
 try{
  await assert.rejects(pool.run(script,['bad'],options),match);
  assert.match((await pool.run('echo',['recovered'])).stdout,/:recovered\n$/);
 }finally{await pool.close();}
});
test('shutdown rejects active and queued requests and rejects future work',async()=>{
 const pool=create(1),active=pool.run('hang',['active']);
 const activeRejected=assert.rejects(active,{name:'AbortError'});
 await once(active.child.stdout,'data');
 const queued=pool.run('echo',['queued']),queuedRejected=assert.rejects(queued,{name:'AbortError'});
 await pool.close();await Promise.all([activeRejected,queuedRejected]);
 await assert.rejects(pool.run('echo',['later']),{name:'AbortError'});
});
test('real Python daemon isolates job globals and terminates active inference',async()=>{
 const local=fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
 const pool=new PythonOcrPool({python:process.env.PYTHON_PATH||(existsSync(local)?local:'python'),script:fileURLToPath(new URL('helpers/python-pool-server.py',import.meta.url)),env:process.env});
 try{
  const a=await pool.run('page',['first','0']),b=await pool.run('page',['second','0']);
  assert.equal(pid(a),pid(b));assert.match(a.stdout,/:first:1/);assert.match(b.stdout,/:second:1/);
  const controller=new AbortController(),active=pool.run('page',['long','30'],{signal:controller.signal});
  const rejected=assert.rejects(active,/cancelled/);
  await once(active.child.stdout,'data');const began=Date.now();controller.abort(Error('cancelled'));
  await rejected;assert.ok(Date.now()-began<5000,'Cancellation must not wait for inference');
  assert.throws(()=>process.kill(Number(pid(a)),0),{code:'ESRCH'});
  const next=await pool.run('page',['new','0']);assert.notEqual(pid(a),pid(next));
  await assert.rejects(pool.run('unknown',[]),/OCR stage failed/);
  assert.match((await pool.run('page',['recovered','0'])).stdout,/:recovered:1/);
 }finally{await pool.close();}
});
test('real RapidOCR initializes once and accepts another request without a native-import stall',async()=>{
 const parent=await fs.realpath(os.tmpdir()),dir=await fs.mkdtemp(path.join(parent,'ocr-worker-'));
 const local=fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
 const pool=new PythonOcrPool({python:process.env.PYTHON_PATH||(existsSync(local)?local:'python'),script:fileURLToPath(new URL('../ocr/persistent_worker.py',import.meta.url)),env:{...process.env,OCR_PROFILE:'1'}});
 try{
  await fs.writeFile(path.join(dir,'pages.json'),'[]');
  for(const expected of [0,1]){
   const result=await pool.run('page',[dir],{timeout:15000});
   const line=result.stdout.split('\n').find(line=>line.startsWith('OCR_CHILD_TIMING:'));
   const timing=JSON.parse(line.slice('OCR_CHILD_TIMING:'.length));
   assert.equal(timing.rapidPageReuseCalls,expected);assert.equal(timing.rapidPageCalls,0);
  }
 }finally{await pool.close();assert.equal(path.dirname(await fs.realpath(dir)),parent);await fs.rm(dir,{recursive:true,force:true});}
});
