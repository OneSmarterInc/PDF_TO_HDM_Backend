import test from 'node:test';
import assert from 'node:assert/strict';
import {createManualAi} from '../ocr/manual-ai.mjs';
const documentId='11111111-1111-4111-8111-111111111111';
const input=(field=0)=>({documentId,page:0,field,method:'local'});
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('manual checks are deduplicated, bounded, serialized and never mutate OCR fields',async()=>{
 let release,active=0,peak=0;
 const source={label:'Patient name',originalValue:'OCR VALUE'};
 const service=createManualAi({localReader:()=>{},prepare:async()=>({...source}),execute:async()=>{
  active++;peak=Math.max(peak,active);await new Promise(resolve=>{release=resolve;});active--;return {state:'read',text:'AI VALUE'};
 }});
 try{
  const first=await service.submit('owner',input());
  assert.equal((await service.submit('owner',input())).id,first.id);
  const second=await service.submit('owner',input(1));
  const third=await service.submit('owner',input(2));
  assert.equal(second.status,'queued');
  await assert.rejects(service.submit('owner',input(3)),{status:429});
  assert.throws(()=>service.get('other',first.id),{status:404});
  service.cancel('owner',third.id);release();await tick();
  assert.equal(service.get('owner',first.id).result.text,'AI VALUE');
  release();await tick();assert.equal(peak,1);
  assert.equal(source.originalValue,'OCR VALUE');
  assert.equal(service.get('owner',third.id).status,'cancelled');
 }finally{service.close();}
});

test('connections belong to one user, expire, and never expose credentials',async()=>{
 let clock=0;
 const service=createManualAi({now:()=>clock,connectApi:async()=>()=>{},prepare:async()=>({label:'Name'}),execute:async()=>({state:'read',text:'VALUE'})});
 try{
  const connected=await service.connect('owner',{provider:'gemini',apiKey:'secret-key'});
  assert.ok(!JSON.stringify(connected).includes('secret-key'));
  await assert.rejects(service.submit('other',{...input(),method:'api',connection:connected.connection}),{status:409});
  clock=1200001;
  await assert.rejects(service.submit('owner',{...input(),method:'api',connection:connected.connection}),{status:409});
  await assert.rejects(service.submit('owner',input()),{status:409});
 }finally{service.close();}
});

test('simultaneous submissions reserve capacity before preparation and cancellation is isolated',async()=>{
 let ready;
 const service=createManualAi({localReader:()=>{},prepare:()=>new Promise(resolve=>{ready=()=>resolve({label:'Name'});}),execute:async(job,reader,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))});
 try{
  const firstPromise=service.submit('owner',input());
  const duplicate=await service.submit('owner',input());
  ready();const first=await firstPromise;
  assert.equal(first.id,duplicate.id);
  service.cancel('owner',first.id);await tick();
  assert.equal(service.get('owner',first.id).status,'cancelled');
 }finally{service.close();}
});

test('key rejection and failed preparation do not consume queue capacity',async()=>{
 const service=createManualAi({connectApi:async()=>{throw Object.assign(Error('invalid key'),{status:409});},localReader:()=>{},prepare:async()=>{throw Object.assign(Error('not yours'),{status:404});}});
 try{
  for(let i=0;i<5;i++)await assert.rejects(service.submit('owner',input()),{status:404});
  await assert.rejects(service.connect('owner',{provider:'gemini',apiKey:'bad'}),{status:409});
  await assert.rejects(service.connect('owner',{provider:'gemini',apiKey:'bad key'}),{status:400});
 }finally{service.close();}
});
