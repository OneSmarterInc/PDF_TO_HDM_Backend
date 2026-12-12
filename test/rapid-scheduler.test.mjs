import test from 'node:test';import assert from 'node:assert/strict';import {once} from 'node:events';import {fileURLToPath} from 'node:url';
import {RapidScheduler} from '../ocr/rapid-scheduler.mjs';
const create=(persistent=true,limit=1)=>new RapidScheduler({python:process.execPath,script:fileURLToPath(new URL('helpers/pool-worker.mjs',import.meta.url)),env:process.env,persistent,limit});
const pid=result=>result.stdout.split(':')[0];
test('global lanes bound overlapping page and crop requests and close old role before switching',async()=>{
 const pool=create();try{const events=[];const a=pool.run('page',['page','80']);a.child.stdout.on('data',()=>events.push('page'));const b=pool.run('crop',['crop']);b.child.stdout.on('data',()=>events.push('crop'));const first=await a;assert.deepEqual(events,['page']);const second=await b;assert.notEqual(pid(first),pid(second));assert.equal(pid(second),pid(await pool.run('crop',['reuse'])));}finally{await pool.close();}
});
test('persistent=0 closes each process including the last one',async()=>{
 const pool=create(false);try{const a=await pool.run('crop',['first']),b=await pool.run('crop',['second']);assert.notEqual(pid(a),pid(b));assert.equal(pool.lanes.every(l=>!l.pool),true);}finally{await pool.close();}
});
test('queued cancellation and timeout do not kill another document',async()=>{
 const pool=create(),cancel=new AbortController();try{const active=pool.run('page',['active','150']);await once(active.child.stdout,'data');const waiting=pool.run('crop',['cancel'],{signal:cancel.signal});cancel.abort(Error('cancelled'));await assert.rejects(waiting,/cancelled/);await assert.rejects(pool.run('crop',['expired'],{timeout:10}),/timed out/);assert.match((await active).stdout,/active/);assert.match((await pool.run('crop',['next'])).stdout,/next/);}finally{await pool.close();}
});
test('active cancellation frees lane after process termination and shutdown drains work',async()=>{
 const pool=create(),cancel=new AbortController();const active=pool.run('hang',['active'],{signal:cancel.signal});const rejected=assert.rejects(active,/cancelled/);await once(active.child.stdout,'data');cancel.abort(Error('cancelled'));await rejected;assert.match((await pool.run('crop',['next'])).stdout,/next/);await pool.close();await assert.rejects(pool.run('page',['closed']),/closed/);
});
