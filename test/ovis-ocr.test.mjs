import test from 'node:test';
import assert from 'node:assert/strict';
import {applyVerification} from '../ocr/accuracy.mjs';
import {verifyDocument} from '../ocr/auto-verify.mjs';
import {createOvisReader,createConfiguredCropReader,createInferenceLimiter,ovisDeployment,ovisMode,ovisReady} from '../ocr/ovis-ocr.mjs';
import {serialConsumer} from '../ocr/pipeline.mjs';

test('API start pacing is shared, abortable and outside the request deadline',async()=>{
 const limit=createInferenceLimiter(2,1,30), starts=[];
 const first=new AbortController(), cancelled=new AbortController(), third=new AbortController();
 const one=limit(first.signal,async()=>starts.push(performance.now()));
 const two=limit(cancelled.signal,()=>assert.fail('cancelled paced request ran'));
 cancelled.abort(Error('cancel paced request'));
 await assert.rejects(two);
 await one;
 await limit(third.signal,async()=>starts.push(performance.now()));
 assert.ok(starts[1]-starts[0]>=20);
});

test('bounded API lanes keep out-of-order responses attached to their fields',async()=>{
 const crop=new URL('./fixtures/legacy-A-preview.png',import.meta.url);
 const first=Promise.withResolvers(), second=Promise.withResolvers();
 let active=0,peak=0;
 const done=[], results=new Map();
 const reader=createConfiguredCropReader({
   OCR_AI_ENDPOINT:'https://ocr.example.test/v1/chat/completions',
   OCR_AI_MODEL:'test',OCR_AI_API_KEY:'fake-test-key',
 },{
   limit:createInferenceLimiter(2,0),
   fetchImpl:async(url,options)=>{
     const field=JSON.parse(options.body).messages[0].content[2].text;
     peak=Math.max(peak,++active);
     if(field==='Field: first'){first.resolve();await second.promise;}
     if(field==='Field: second'){await first.promise;second.resolve();}
     active--;done.push(field);
     return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({value:field})}}]})};
   },
 });
 const signal=new AbortController().signal;
 const lanes=Array.from({length:2},()=>serialConsumer(async task=>{
   results.set(task.id,await reader(crop,task.label,signal));
 }));
 const tasks=[{id:'1:0',label:'first'},{id:'2:0',label:'second'},{id:'1:1',label:'third'}];
 tasks.forEach((task,index)=>lanes[index%2].push(task));
 await Promise.all(lanes.map(lane=>lane.drain()));
 assert.equal(peak,2);
 assert.equal(done[0],'Field: second');
 for(const task of tasks)assert.equal(results.get(task.id).text,'Field: '+task.label);
 assert.equal(reader.isExternal,true);
 assert.equal(createOvisReader('http://127.0.0.1:8085').isExternal,false);
});

function compare(label, rapid, tesseract, ovis, {crop=true, group='Claim', modelReaderName, variants, independentAttempts}={}){
  const field={label,group,value:rapid,status:'matched',alternatives:[],confidence:99,rawValue:rapid};
  const page={number:1,type:'Professional claim',fields:[field],serviceLines:[{line:1}],warnings:[]};
  const reading={page:1,index:0,text:rapid,confidence:99,independent:{text:tesseract,confidence:99},ovis,variants,independentAttempts};
  applyVerification([page],crop?[reading]:[],{compareOvis:true,modelReaderName});
  verifyDocument({pages:[page]});
  return {field,page};
}
const read=text=>({state:'read',text});

test('three readings agree after field normalization and keep ID zeros',()=>{
  const {field}=compare('Insured ID','00123','00123',read('00123'));
  assert.equal(field.value,'00123');
  assert.equal(field.ocrCorroborated,true);
  assert.equal(field.ocrComparison.fieldId,'1:0');
  assert.ok(field.ocrComparison.readings.every(reading=>reading.normalizedValue==='00123'));
  assert.equal(field.verification.status,'passed');
  assert.equal(compare('Service date from','01/02/26','01/02/2026',read('01022026')).field.ocrComparison.agreed,true);
});

test('each possible dissenting reader and a mixed blank trigger review',()=>{
  for(const texts of [['00123','00123','00128'],['00123','00128','00123'],['00128','00123','00123'],['00123','','00123']]){
    const {field}=compare('Insured ID',texts[0],texts[1],read(texts[2]));
    assert.equal(field.value,'');
    assert.equal(field.ocrComparison.agreed,false);
    assert.deepEqual(field.ocrComparison.readings.map(reading=>reading.text),texts);
    assert.equal(field.verification.status,'attention');
  }
});

test('an existing strong crop attempt can replace an invalid primary reading only with three-reader agreement',()=>{
  const matching={text:'00123',confidence:94};
  const disagreement={text:'00128',confidence:98};
  const recovered=compare('Insured ID','LABEL','00123',read('00123'),{variants:[matching]}).field;
  assert.equal(recovered.value,'00123');
  assert.equal(recovered.ocrComparison.readings[0].primaryText,'LABEL');
  assert.equal(recovered.ocrComparison.readings[0].recoveredFromCropAttempt,true);
  assert.equal(compare('Insured ID','00123','LABEL',read('00123'),{independentAttempts:[matching]}).field.value,'00123');
  for(const [primary, model, options] of [
    ['00128',read('00123'),{variants:[matching]}],
    ['LABEL',read('00123'),{variants:[matching,disagreement]}],
    ['LABEL',read('00123'),{variants:[matching],independentAttempts:[disagreement]}],
    ['LABEL',read('00123'),{variants:[{...matching,confidence:89}]}],
    ['LABEL',{state:'unavailable',error:'http_429'},{variants:[matching]}],
  ])assert.equal(compare('Insured ID',primary,'00123',model,options).field.value,'');
});

test('blank optional fields, required blanks, and unavailable readers stay distinguishable',()=>{
  assert.equal(compare('Modifiers','','',read('')).field.blankConfirmed,true);
  assert.equal(compare('Insured ID','','',read('')).field.verification.status,'attention');
  for(const model of [{state:'unavailable'},{state:'unreadable'}]){
    const {field,page}=compare('Modifiers','25','25',model);
    assert.equal(page.fields.length,1);
    assert.equal(field.ocrComparison.readings[2].state,model.state);
    assert.equal(field.verification.status,'attention');
  }
  assert.equal(compare('Modifiers','25','25',read('25'),{crop:false}).field.verification.status,'attention');
  assert.equal(compare('Modifiers','invalid','invalid',read('invalid')).field.blankConfirmed,false);
});

test('a disputed service charge stays withheld from the service line',()=>{
  const {field,page}=compare('Charge','25.00','25.00',read('26.00'),{group:'Service 1'});
  assert.equal(field.value,'');
  assert.equal(page.serviceLines[0].values[7],'');
});

test('Ovis sends only a local image request and handles blank, truncation, and failure',async t=>{
  assert.throws(()=>createOvisReader('https://example.com'),/loopback/);
  const crop=new URL('./fixtures/legacy-A-preview.png',import.meta.url);
  const signal=new AbortController().signal;
  let response;
  const fetch=t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url.href,'http://127.0.0.1:8085/v1/chat/completions');
    assert.equal(options.redirect,'error');
    const body=JSON.parse(options.body);
    assert.equal(body.model,'ovisocr3');
    assert.match(body.messages[0].content[0].text,/preserving letters, digits, punctuation and leading zeros/);
    assert.match(body.messages[0].content[1].image_url.url,/^data:image\/png;base64,/);
    assert.equal(body.messages[0].content[2].text,'Field: Insured ID');
    return response;
  });
  const reader=createOvisReader('http://127.0.0.1:8085');
  const answer=(content,finish_reason='stop')=>({ok:true,json:async()=>({choices:[{message:{content},finish_reason}]})});
  response=answer('{"value":"00123"}');
  const valid=await reader(crop,'Insured ID',signal);
  assert.equal(valid.text,'00123');
  assert.equal(valid.state,'read');
  assert.equal(valid.rawOutput,'{"value":"00123"}');
  assert.ok(valid.requestId&&valid.durationMs>0);
  response=answer('{"value":""}');
  assert.equal((await reader(crop,'Insured ID',signal)).text,'');
  response=answer('{"value":"00123"}','length');
  assert.equal((await reader(crop,'Insured ID',signal)).error,'truncated');
  const cancel=t.mock.fn(async()=>{});
  response={ok:false,status:503,body:{cancel}};
  assert.equal((await reader(crop,'Insured ID',signal)).error,'http_503');
  assert.equal(cancel.mock.callCount(),1);
  await assert.rejects(reader(crop,'Insured ID',AbortSignal.abort()),{name:'AbortError'});
  assert.equal(fetch.mock.callCount(),4);
});

test('inference limits are shared and a cancelled waiter frees queue capacity',async()=>{
  const limit=createInferenceLimiter(1,1);
  const signal=new AbortController().signal;
  const {promise,resolve}=Promise.withResolvers();
  const active=limit(signal,()=>promise);
  const cancelled=new AbortController();
  const waiting=limit(cancelled.signal,()=>assert.fail('Cancelled crop was dispatched'));
  await assert.rejects(limit(signal,()=>assert.fail('Overflow crop was dispatched')), /queue capacity/);
  cancelled.abort();
  await assert.rejects(waiting,{name:'AbortError'});
  const next=limit(signal,()=>42);
  resolve();
  await active;
  assert.equal(await next,42);
});

test('a queued model read gets a fresh deadline and a timed-out request releases its lane',async t=>{
  const limit=createInferenceLimiter(1,1);
  const signal=new AbortController().signal;
  const crop=new URL('./fixtures/legacy-A-preview.png',import.meta.url);
  const reader=createOvisReader('http://127.0.0.1:8085',{limit,timeoutMs:30});
  const {promise,resolve}=Promise.withResolvers();
  let call=0;
  t.mock.method(globalThis,'fetch',async (_url, options)=>{
    if (++call===1) {
      await promise;
      options.signal.throwIfAborted();
    }
    assert.equal(options.signal.aborted,false);
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"value":"00123"}'}}]}));
  });
  const reports=[];
  const first=reader(crop,'Insured ID',signal,event=>reports.push(event));
  const second=reader(crop,'Insured ID',signal,event=>reports.push(event));
  await new Promise(wait=>setTimeout(wait,80));
  resolve();
  assert.equal((await first).error,'timeout');
  assert.equal((await second).text,'00123');
  assert.deepEqual(reports.map(event=>event.timedOut),[true,false]);
  assert.ok(reports[1].queueMs>30);
});

test('composite readings are matched by ID and reject missing, extra or duplicate rows',async t=>{
  const crop=new URL('./fixtures/legacy-A-preview.png',import.meta.url);
  const fields=[{id:'1',field:'Insured ID'},{id:'2',field:'Tax ID'}];
  const signal=new AbortController().signal;
  let raw='{"2":"012345678","1":"00123"}';
  t.mock.method(globalThis,'fetch',async (_url,options)=>{
    const body=JSON.parse(options.body);
    assert.deepEqual(body.response_format.json_schema.schema.required,['1','2']);
    assert.deepEqual(JSON.parse(body.messages[0].content[2].text),fields);
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:raw}}]})};
  });
  const reader=createOvisReader('http://127.0.0.1:8085');
  const matched=await reader.composite(crop,fields,signal);
  assert.equal(matched['1'].text,'00123');
  assert.equal(matched['2'].text,'012345678');
  assert.equal(matched['1'].requestId,matched['2'].requestId);
  for(const invalid of ['{"1":"00123"}','{"1":"00123","2":"012345678","3":""}','{"1":"","1":"00123","2":"012345678"}']){
    raw=invalid;
    const results=await reader.composite(crop,fields,signal);
    assert.ok(Object.values(results).every(result=>result.error==='invalid_field_mapping'));
  }
});

test('single is the default and batching must be selected explicitly',()=>{
  assert.equal(ovisMode(),'single');
  assert.equal(ovisMode('engine'),'independent');
  assert.equal(ovisMode('independent'),'independent');
  assert.equal(ovisMode('composite'),'composite');
  assert.throws(()=>ovisMode('unknown'),/OCR_OVIS_MODE/);
});

test('production ignores local Ovis settings, with independent reserved for local experiments',()=>{
  const env={OCR_OVIS_ORIGIN:'http://127.0.0.1:8085'};
  assert.deepEqual(ovisDeployment({...env,NODE_ENV:'production',OCR_REQUIRE_OVIS:'1',OCR_OVIS_MODE:'independent'}),{mode:'single',required:false,origin:null});
  assert.equal(ovisDeployment({...env,OCR_OVIS_MODE:'independent',OCR_REQUIRE_OVIS:'1'}).mode,'independent');
  assert.throws(()=>ovisDeployment({...env,OCR_OVIS_MODE:'composite'}),/Composite OCR is disabled/);
  assert.throws(()=>ovisDeployment({OCR_REQUIRE_OVIS:'1',OCR_OVIS_ORIGIN:'https://example.invalid'}),/loopback/);
});

test('model readiness requires successful health and the configured Ovis model alias',async()=>{
  const origin='http://127.0.0.1:8085';
  const fetcher=(url)=>Promise.resolve(Response.json(url.pathname==='/health'?{status:'ok'}:{data:[{id:'ovisocr3'}]}));
  assert.equal(await ovisReady(origin,fetcher),true);
  assert.equal(await ovisReady(origin,url=>url.pathname==='/health'?fetcher(url):Response.json({data:[{id:'wrong'}]})),false);
  assert.equal(await ovisReady(origin,()=>Response.json({status:'ok',data:[{id:'ovisocr3'}]},{status:503})),false);
  assert.equal(await ovisReady(origin,()=>Promise.reject(Error('connection unavailable'))),false);
});

test('configured API takes precedence and only authenticates the configured HTTPS endpoint',async t=>{
  const crop=new URL('./fixtures/legacy-A-preview.png',import.meta.url);
  const signal=new AbortController().signal;
  const env={OCR_OVIS_ORIGIN:'http://127.0.0.1:8085',OCR_AI_ENDPOINT:'https://ocr.example.test/v1/chat/completions',
    OCR_AI_MODEL:'vision-reader',OCR_AI_API_KEY:'fake-token'};
  const reports=[];
  const fetch=t.mock.method(globalThis,'fetch',async()=>({
    ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'{"value":"00123"}'}}]}),
  }));
  const provider=createConfiguredCropReader(env,{reportRequest:event=>reports.push(event)});
  const result=await provider(crop,'Insured ID',signal);
  const [endpoint,options]=fetch.mock.calls[0].arguments;
  assert.equal(endpoint.href,env.OCR_AI_ENDPOINT);
  assert.equal(options.headers.authorization,'Bearer fake-token');
  assert.equal(options.redirect,'error');
  const body=JSON.parse(options.body);
  assert.equal(body.model,env.OCR_AI_MODEL);
  assert.equal(body.max_completion_tokens,192);
  assert.equal(body.response_format.json_schema.strict,true);
  assert.match(body.messages[0].content[1].image_url.url,/^data:image\/png;base64,/);
  assert.equal(reports.length,1);
  assert.equal(result.text,'00123');
  const {field}=compare('Insured ID','00123','00123',result,{modelReaderName:provider.readerName});
  assert.equal(field.ocrComparison.readings[2].reader,'API model (vision-reader)');
  assert.equal(field.verification.status,'passed');

  fetch.mock.mockImplementationOnce(async()=>({ok:false,status:429}));
  const unavailable=await provider(crop,'Insured ID',signal);
  assert.equal(unavailable.error,'http_429');
  assert.equal(compare('Insured ID','00123','00123',unavailable,{modelReaderName:provider.readerName}).field.verification.status,'attention');
  assert.equal(fetch.mock.callCount(),2);

  const local=createConfiguredCropReader({...env,OCR_AI_API_KEY:' '});
  assert.equal(local.readerName,'OvisOCR3');
  await local(crop,'Insured ID',signal);
  const [localEndpoint,localOptions]=fetch.mock.calls[2].arguments;
  assert.equal(localEndpoint.href,'http://127.0.0.1:8085/v1/chat/completions');
  assert.equal(localOptions.headers.authorization,undefined);
  assert.equal(JSON.parse(localOptions.body).model,'ovisocr3');
});

test('incomplete API configuration fails explicitly and an unconfigured reader stays optional',()=>{
  assert.equal(createConfiguredCropReader({}),null);
  assert.throws(()=>createConfiguredCropReader({OCR_AI_API_KEY:'fake-token'}),/OCR_AI_MODEL/);
  for (const endpoint of [undefined,'fake-token','http://ocr.example.test/v1/chat/completions',
    'https://user:secret@ocr.example.test/v1/chat/completions','https://ocr.example.test/v1/chat/completions?key=secret']){
    assert.throws(()=>createConfiguredCropReader({OCR_AI_API_KEY:'fake-token',OCR_AI_MODEL:'vision',OCR_AI_ENDPOINT:endpoint}),
      {message:'OCR_AI_ENDPOINT must be an HTTPS chat completions URL without credentials, query or fragment'});
  }
});
