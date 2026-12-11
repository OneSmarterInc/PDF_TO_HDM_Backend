import test from 'node:test';
import assert from 'node:assert/strict';
import {createPageFieldReader} from '../ocr/page-field-reader.mjs';
import {pageReadingsAgree} from '../ocr/accuracy.mjs';

const makePage=()=>({width:100,height:100,fields:['Patient name','City'].map((label,index)=>({group:'Patient',label,value:'DO NOT SEND',bbox:{x0:0,y0:index*20,x1:100,y1:index*20+10}}))});
const readings=['MORGAN AVERY','DENVER'];
const compare=(field,reading,model)=>pageReadingsAgree(field,{...reading,ovis:model},'Gemini');
const local=index=>({text:readings[index],confidence:99,independent:{text:readings[index],confidence:99}});

test('concurrent field checks share one independent page read and retain per-field completion',async()=>{
 const page=makePage();let requests=0,release;
 const second=new Promise(resolve=>{release=resolve;});
 const read=createPageFieldReader({getPage:()=>page,readPage:async(number,targets)=>{
  requests++;assert.equal(JSON.stringify(targets).includes('DO NOT SEND'),false);
  return {f0:{state:'read',text:readings[0]},f1:{state:'read',text:readings[1]}};
 },readCrop:()=>assert.fail('agreed fields must not request crops'),localReading:async({index})=>{if(index===1)await second;return local(index);},agrees:compare});
 const a=read({page:1,index:0}),b=read({page:1,index:1});
 assert.equal((await a).source,'page');assert.equal(requests,1);
 release();assert.equal((await b).text,'DENVER');
});

test('only disputed, missing and newly discovered fields request individual crops',async()=>{
 const page=makePage(),crops=[];let requests=0;
 const read=createPageFieldReader({getPage:()=>page,readPage:async()=>{requests++;return {f0:{state:'read',text:'WRONG NAME'}};},readCrop:async c=>{crops.push(c.index);return {state:'read',text:'CROP'};},localReading:async c=>local(c.index),agrees:compare});
 const a=await read({page:1,index:0});assert.equal(a.previousAttempts[0].text,'WRONG NAME');
 await read({page:1,index:1});
 page.fields.push({...page.fields[0],label:'Insured name'});
 await read({page:1,index:2});
 assert.deepEqual(crops,[0,1,2]);assert.equal(requests,1);
});

test('provider outage does not fan out, and invalid geometry uses existing crop reader',async()=>{
 const page=makePage();let requests=0,crops=0;
 const read=createPageFieldReader({getPage:()=>page,readPage:async()=>{requests++;return {f0:{state:'unavailable',error:'http_429'},f1:{state:'unavailable',error:'http_429'}};},readCrop:async()=>{crops++;return {};},localReading:()=>assert.fail('unavailable page cannot be agreement'),agrees:compare});
 assert.equal((await read({page:1,index:0})).error,'http_429');await read({page:1,index:1});
 assert.equal(requests,1);assert.equal(crops,0);
 page.fields[0].bbox=null;
 await read({page:2,index:0});assert.equal(crops,1);assert.equal(requests,1);
});

test('blank page readings still require close-up evidence',async()=>{
 const page=makePage();let crops=0;
 const read=createPageFieldReader({getPage:()=>page,readPage:async()=>({f0:{state:'read',text:''}}),readCrop:async()=>{crops++;return {state:'read',text:''};},localReading:async()=>({text:'',independent:{text:''}}),agrees:compare});
 await read({page:1,index:0});assert.equal(crops,1);
});
