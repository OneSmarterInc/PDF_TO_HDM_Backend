import test from 'node:test';import assert from 'node:assert/strict';
import {serialConsumer,streamFieldPages} from '../ocr/pipeline.mjs';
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
