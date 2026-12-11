import test from 'node:test';import assert from 'node:assert/strict';
import {serialConsumer,streamFieldPages,streamReadyFieldPages} from '../ocr/pipeline.mjs';
import {abortable} from '../ocr/cancellation.mjs';

test('first crop starts API work before the next page is available',async()=>{
 const apiStarted=Promise.withResolvers(), apiFinished=Promise.withResolvers();
 const events=[], consumer=serialConsumer(async crop=>{
   events.push('api:'+crop);apiStarted.resolve();await apiFinished.promise;
 });
 async function* pages(){
   yield [1];
   await apiStarted.promise;
   events.push('page:2');yield [2];
 }
 await streamReadyFieldPages(pages,2,async(fields,emit)=>{
   consumer.push(fields[0]);emit(fields[0]);
 },()=>{});
 assert.deepEqual(events,['api:1','page:2']);
 apiFinished.resolve();await consumer.drain();
 assert.deepEqual(events,['api:1','page:2','api:2']);
});

test('streamed page producers remain bounded and preserve Tesseract order',async()=>{
 const secondStarted=Promise.withResolvers();let active=0,peak=0;
 const result=[];
 async function* pages(){for(let n=1;n<=5;n++)yield [n];}
 await streamReadyFieldPages(pages,2,async([n],emit)=>{
   peak=Math.max(peak,++active);
   if(n===1)await secondStarted.promise;
   if(n===2)secondStarted.resolve();
   emit(n);active--;
 },value=>result.push(value));
 assert.equal(peak,2);assert.deepEqual(result,[1,2,3,4,5]);
});

test('crop failure interrupts a wait for a later page and drains producers',async()=>{
 const waiting=Promise.withResolvers(), never=Promise.withResolvers();
 let closed=false;
 async function* pages(signal){
   try {yield [1];waiting.resolve();await abortable(never.promise,signal);}
   finally {closed=true;}
 }
 await assert.rejects(streamReadyFieldPages(pages,2,async()=>{
   await waiting.promise;throw Error('crop failed');
 },()=>{}),/crop failed/);
 assert.equal(closed,true);
});

test('page failure cancels an active crop and waits for its cleanup',async()=>{
 const started=Promise.withResolvers();let cleaned=false;
 async function* pages(){yield [1];await started.promise;throw Error('page failed');}
 await assert.rejects(streamReadyFieldPages(pages,2,async(fields,emit,signal)=>{
   started.resolve();
   await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
   cleaned=true;
 },()=>{}),/page failed/);
 assert.equal(cleaned,true);
});

test('empty and instruction-only page streams do not start readers',async()=>{
 async function* pages(){yield [];yield [];}
 await streamReadyFieldPages(pages,2,()=>assert.fail('unexpected crop'),()=>assert.fail('unexpected result'));
});
test('streaming verification keeps crop order and drains every crop',async()=>{
 const result=[];const c=serialConsumer(async n=>{await new Promise(r=>setTimeout(r,5));result.push(n);});
 for(let n=0;n<5;n++)c.push(n);await c.drain();assert.deepEqual(result,[0,1,2,3,4]);
});
test('a failed crop stops later work and cannot silently pass verification',async()=>{
 const result=[];const c=serialConsumer(async n=>{if(n===2)throw Error('OCR stopped');result.push(n);});
 for(let n=0;n<5;n++)c.push(n);await assert.rejects(c.drain(),/OCR stopped/);assert.deepEqual(result,[0,1]);
});
test('parallel crop producers stream readings in page order',async()=>{
 let finishFirst;
 const secondStarted=new Promise(resolve=>{finishFirst=resolve;});
 const streamed=[];
 await streamFieldPages([1,2,3],2,async (page,emit)=>{
   if(page===1){emit('1a');await secondStarted;emit('1b');}
   if(page===2){emit('2a');finishFirst();}
   if(page===3)emit('3a');
 },reading=>streamed.push(reading));
 assert.deepEqual(streamed,['1a','1b','2a','3a']);
});
test('failure aborts neighboring crop producers and waits for their cleanup',async()=>{
 let cleaned=false;
 await assert.rejects(streamFieldPages([1,2],2,async (page,emit,signal)=>{
   if(page===1)throw Error('Crop process failed');
   await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
   cleaned=true;
 },()=>{}),/Crop process failed/);
 assert.equal(cleaned,true);
});
