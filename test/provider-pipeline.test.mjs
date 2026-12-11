import test from 'node:test';
import assert from 'node:assert/strict';
import {providerConfig,providerIds,providerReader} from '../ocr/api-providers.mjs';
import {createInferenceLimiter} from '../ocr/ovis-ocr.mjs';
import {applyVerification} from '../ocr/accuracy.mjs';
import {verifyDocument} from '../ocr/auto-verify.mjs';

const crop=new URL('./fixtures/legacy-A-preview.png',import.meta.url);
const signal=new AbortController().signal;
function response(id,raw,complete=true){
 return Response.json(id==='openai'
  ? {choices:[{finish_reason:complete?'stop':'length',message:{content:raw}}]}
  : id==='claude'
   ? {stop_reason:complete?'end_turn':'max_tokens',content:[{type:'text',text:raw}]}
   : {candidates:[{finishReason:complete?'STOP':'MAX_TOKENS',content:{parts:[{text:raw}]}}]});
}
function verify(reading,readerName){
 const field={label:'Insured ID',group:'Claim',value:'00123',rawValue:'00123',status:'matched',confidence:99,alternatives:[]};
 const page={number:1,type:'Professional claim',fields:[field],serviceLines:[],warnings:[]};
 applyVerification([page],[{page:1,index:0,text:'00123',confidence:99,
  independent:{text:'00123',confidence:99},ovis:reading}],
 {compareOvis:true,modelReaderName:readerName});
 verifyDocument({pages:[page]});
 return field;
}

for(const id of providerIds)test(id+' preserves three-reader verification through its native API adapter',async()=>{
 const cases=[
  {raw:'{"value":"00123"}',state:'read',agreed:true},
  {raw:'{"value":"00128"}',state:'read'},
  {raw:'{"value":""}',state:'read'},
  {raw:'{"value":null}',state:'unreadable'},
  {raw:'{"wrong":"00123"}',state:'unreadable'},
  {raw:'{"value":"00123","value":"00128"}',state:'unreadable'},
  {raw:'not JSON',state:'unreadable'},
  {raw:'{"value":"00123"}',complete:false,state:'unreadable'},
  ...[401,429,503].map(status=>({status,state:'unavailable'})),
 ];
 for(const scenario of cases){
  const read=providerReader(providerConfig(id),'fake-test-key',{
   limit:createInferenceLimiter(2,0),
   fetchImpl:async()=>scenario.status?new Response(null,{status:scenario.status}):response(id,scenario.raw,scenario.complete),
  });
  assert.equal(read.isExternal,true,'Every provider must use the shared streaming/API path');
  const reading=await read(crop,'Insured ID',signal);
  assert.equal(reading.state,scenario.state,JSON.stringify(scenario));
  const field=verify(reading,read.readerName);
  assert.equal(field.ocrComparison.readings.length,3);
  assert.equal(field.ocrComparison.readings[2].reader,read.readerName);
  assert.equal(field.ocrComparison.agreed,Boolean(scenario.agreed));
  assert.equal(field.value,scenario.agreed?'00123':'');
  assert.equal(field.verification.status,scenario.agreed?'passed':'attention');
 }
});

test('different providers share the concurrency cap and preserve out-of-order response mapping',async()=>{
 const limit=createInferenceLimiter(2,1);
 const first=Promise.withResolvers(),second=Promise.withResolvers();
 const completed=[];
 let active=0,peak=0;
 const readers=providerIds.map((id,index)=>providerReader(providerConfig(id),'fake-'+id,{
  limit,
  fetchImpl:async(url,options)=>{
   assert.equal(url.href,providerConfig(id).endpoint.href);
   assert.equal(options.headers[id==='openai'?'authorization':id==='claude'?'x-api-key':'x-goog-api-key'],
    (id==='openai'?'Bearer ':'')+'fake-'+id);
   peak=Math.max(peak,++active);
   if(index===0){first.resolve();await second.promise;}
   if(index===1){await first.promise;second.resolve();}
   completed.push(id);active--;
   return response(id,JSON.stringify({value:'value-'+id}));
  },
 }));
 const results=await Promise.all(readers.map(async(read,index)=>({
  fieldId:'page-1:field-'+index,
  reading:await read(crop,'Field '+index,signal),
 })));
 assert.equal(peak,2);
 assert.equal(completed[0],'claude');
 for(const [index,result] of results.entries()){
  assert.equal(result.fieldId,'page-1:field-'+index);
  assert.equal(result.reading.text,'value-'+providerIds[index]);
 }
});
