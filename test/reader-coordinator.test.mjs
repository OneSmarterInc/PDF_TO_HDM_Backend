import test from 'node:test';
import assert from 'node:assert/strict';
import {ReaderCoordinator,parallelThreeReaderEnabled,selectPipelineMode,checkpointKey,providerLimits} from '../ocr/reader-coordinator.mjs';
import {createInferenceLimiter} from '../ocr/ovis-ocr.mjs';
import {applyVerification,applyCheckboxes} from '../ocr/accuracy.mjs';
import {verifyDocument} from '../ocr/auto-verify.mjs';
const controller=()=>new AbortController();
const field={page:1,index:0};

test('page extraction can queue behind occupied crop lanes without losing its reading',async()=>{
 const signal=controller().signal;
 const shared=createInferenceLimiter(2,1);
 const gate=Promise.withResolvers();
 let active=0,peak=0;
 const read=()=>shared(signal,async()=>{active++;peak=Math.max(peak,active);await gate.promise;active--;return 'read';});
 const first=read(),second=read(),page=read();
 gate.resolve();
 assert.deepEqual(await Promise.all([first,second,page]),['read','read','read']);
 assert.equal(peak,2);
 const aggregate=createInferenceLimiter(2,4);
 const capped=providerLimits({OCR_PAGE_FIRST:'1',OCR_GEMINI_CONCURRENCY:'1'},aggregate,2,2).gemini;
 const busy=Promise.withResolvers();
 const requests=Array.from({length:6},()=>capped(signal,async()=>{await busy.promise;return 'read';}));
 busy.resolve();
 assert.equal((await Promise.all(requests)).length,6);
});

test('flag is off by default, validates inputs and never overrides a pinned document mode',()=>{
 assert.equal(parallelThreeReaderEnabled({}),false);
 for(const v of ['1','true'])assert.equal(parallelThreeReaderEnabled({OCR_PARALLEL_THREE_READER_ENABLED:v}),true);
 for(const v of ['0','false'])assert.equal(parallelThreeReaderEnabled({OCR_PARALLEL_THREE_READER_ENABLED:v}),false);
 for(const v of ['yes','','2'])assert.throws(()=>parallelThreeReaderEnabled({OCR_PARALLEL_THREE_READER_ENABLED:v}));
 assert.equal(selectPipelineMode({},true),'parallel-three-reader');
 assert.equal(selectPipelineMode({pipelineMode:'legacy'},true),'legacy');
 assert.equal(selectPipelineMode({pipelineMode:'parallel-three-reader'},false),'parallel-three-reader');
 assert.throws(()=>selectPipelineMode({pipelineMode:'unknown'},false));
});

test('independent readers start together; comparison waits for the slowest required reader',async()=>{
 const c=new ReaderCoordinator({signal:controller().signal});
 const gates=Array.from({length:3},()=>Promise.withResolvers()),started=[];
 const tasks=['rapidocr','tesseract','ai'].map((reader,i)=>c.run(reader,async()=>{
  started.push(reader);await gates[i].promise;return reader;
 }));
 await Promise.resolve();assert.deepEqual(started,['rapidocr','tesseract','ai']);
 gates[0].resolve();gates[1].resolve();
 await Promise.all(tasks.slice(0,2));
 assert.throws(()=>c.finish(),/before all readers/);
 gates[2].resolve();await tasks[2];c.finish();
 assert.equal(c.diagnostics.readers.ai.status,'completed');
 assert.throws(()=>c.register([field]),/closed/);
});

test('reader exceptions and timeouts do not stop independent available results or expose errors',async()=>{
 const c=new ReaderCoordinator({signal:controller().signal});c.register([field,{page:1,index:1}]);
 const secret='API_KEY=secret document text';
 await Promise.all([
  c.run('rapidocr',async()=>{c.field('rapidocr',field,{text:'00123'});throw Error(secret);}),
  c.run('tesseract',async()=>{c.field('tesseract',field,{text:'00123'});}),
  c.run('ai',async()=>{throw Object.assign(Error(secret),{name:'TimeoutError'});}),
 ]);
 c.finish();
 assert.equal(c.diagnostics.readers.rapidocr.status,'partial');
 assert.equal(c.diagnostics.readers.ai.status,'timeout');
 assert.equal(c.diagnostics.readers.ai.failedFields,2);
 assert.equal(c.diagnostics.readers.tesseract.successfulFields,1);
 assert.ok(!JSON.stringify(c.diagnostics).includes(secret));
});

test('field queues are bounded and unknown/duplicate responses cannot be assigned',()=>{
 const c=new ReaderCoordinator({signal:controller().signal,maxFields:1});
 c.register([field]);
 assert.throws(()=>c.register([{page:2,index:0}]),/capacity/);
 assert.throws(()=>c.field('ai',{page:1,index:1},{state:'read',text:'bad'}),/mapping/);
 c.field('ai',field,{state:'unavailable',error:'http_429'});
 assert.throws(()=>c.field('ai',field,{state:'read',text:'bad'}),/mapping/);
 c.finish();
 assert.equal(c.diagnostics.readers.ai.errors.http_429,1);
 assert.equal(c.diagnostics.readers.ai.status,'unavailable');
});

test('cancellation cannot become completed collection',async()=>{
 const ctl=controller(),c=new ReaderCoordinator({signal:ctl.signal});
 const task=c.run('rapidocr',async()=>{ctl.abort(Error('cancel'));throw Error('stopped');});
 await assert.rejects(task,/cancel/);
 assert.throws(()=>c.finish(),/cancel/);
});

test('individual reader duration excludes a later reader tail wait',async()=>{
 let now=1000;const c=new ReaderCoordinator({signal:controller().signal,clock:()=>now});
 await c.run('rapidocr',async()=>{now=1100;});
 await c.run('ai',async()=>{now=5000;});
 c.finish();
 assert.equal(c.diagnostics.readers.rapidocr.durationMs,100);
 assert.equal(c.diagnostics.readers.ai.durationMs,3900);
});

test('checkpoint reuse requires exact image bytes, field identity and model',()=>{
 const input={...field,label:'Insured ID',readerName:'Model A',bytes:Buffer.from('image')};
 const key=checkpointKey(input);
 assert.equal(key,checkpointKey({...input}));
 for(const change of [{page:2},{index:1},{label:'Tax ID'},{readerName:'Model B'},{bytes:Buffer.from('different')}]){
  assert.notEqual(key,checkpointKey({...input,...change}));
 }
});

test('reused successful readings complete without pretending to make a new API call',()=>{
 const c=new ReaderCoordinator({signal:controller().signal});c.register([field]);
 c.field('ai',field,{state:'read',text:'00123'},{reused:true});c.finish();
 assert.equal(c.diagnostics.readers.ai.status,'completed');
 assert.equal(c.diagnostics.readers.ai.requestCount,0);
 assert.equal(c.diagnostics.readers.ai.reusedFields,1);
 assert.equal(c.diagnostics.readers.ai.durationMs,0);
});

test('provider caps refine the shared aggregate cap rather than bypassing it',async()=>{
 const aggregate=createInferenceLimiter(2,4);
 const limits=providerLimits({OCR_GEMINI_CONCURRENCY:'1'},aggregate,2,2);
 const first=Promise.withResolvers(),release=Promise.withResolvers();
 const started=[];let active=0,peak=0;
 const run=(provider,label)=>limits[provider](controller().signal,async()=>{
  peak=Math.max(peak,++active);started.push(label);
  if(label==='gemini1'){first.resolve();await release.promise;}
  active--;
 });
 const a=run('gemini','gemini1');await first.promise;
 const b=run('gemini','gemini2'),other=run('openai','openai');
 await other;assert.deepEqual(started,['gemini1','openai']);
 release.resolve();await Promise.all([a,b]);assert.equal(peak,2);
 assert.throws(()=>providerLimits({OCR_CLAUDE_CONCURRENCY:'0'},aggregate,1,2));
});

test('identical evidence preserves verification, checkbox and arithmetic decisions',async()=>{
 const modelCases=[{state:'read',text:'00123'},{state:'read',text:'00128'},
  {state:'read',text:''},{state:'unreadable',error:'malformed_json'},
  ...['http_429','http_503','timeout','crop_unavailable'].map(error=>({state:'unavailable',error}))];
 for(const model of modelCases){
  const base={number:1,type:'Professional claim',width:100,height:100,fields:[
   {group:'Claim',label:'Insured ID',value:'00123',rawValue:'00123',alternatives:[],confidence:99,status:'matched'},
   {group:'Financial',label:'Total charge',value:'11.00',rawValue:'11.00',alternatives:[],confidence:99,status:'matched'},
   {group:'Service 1',label:'Charge',value:'10.00',rawValue:'10.00',alternatives:[],confidence:99,status:'matched'},
  ],serviceLines:[{line:1,values:[]}],warnings:[]};
  const readings=base.fields.map((f,index)=>({page:1,index,text:f.value,confidence:99,
   independent:{text:f.value,confidence:99},ovis:index?{state:'read',text:f.value}:model}));
  function finish(rows){
   const doc={pages:[structuredClone(base)]};
   applyVerification(doc.pages,rows,{compareOvis:true,documentId:'fixed',modelReaderName:'test model'});
   applyCheckboxes(doc.pages,[{page:1,label:'Patient sex',options:[
    {label:'Male',state:'selected',bbox:{x0:1,x1:2,y0:1,y1:2}},
    {label:'Female',state:'unselected',bbox:{x0:3,x1:4,y0:1,y1:2}}]}]);
   verifyDocument(doc);return JSON.parse(JSON.stringify(doc,(key,value)=>key==='checkedAt'?undefined:value));
  }
  const c=new ReaderCoordinator({signal:controller().signal});c.register(readings);
  await Promise.all(['ai','tesseract','rapidocr'].map(reader=>c.run(reader,async()=>{
   for(const r of [...readings].reverse())c.field(reader,r,reader==='ai'?r.ovis:reader==='rapidocr'?r:r.independent);
  })));
  c.finish();
  const collected=readings.map(r=>{
   const entry=c.fields.get(r.page+':'+r.index);
   return {...entry.rapidocr,independent:entry.tesseract,ovis:entry.ai};
  });
  assert.deepEqual(finish(collected),finish(readings));
  assert.equal(c.diagnostics.comparison,'pending');
 }
});

test('missing local readings never count as agreement with matching surviving readers',async()=>{
 for(const missing of ['rapidocr','tesseract','ai']){
  const c=new ReaderCoordinator({signal:controller().signal});c.register([field]);
  for(const reader of ['rapidocr','tesseract','ai']){
   await c.run(reader,async()=>{
    if(reader===missing)throw Error('injected reader exception');
    c.field(reader,field,{state:'read',text:'12345',confidence:99});
   });
  }
  c.finish();
  const e=c.fields.get('1:0');
  const page={number:1,fields:[{label:'Insured ID',value:'12345',alternatives:[],confidence:99,status:'matched'}],serviceLines:[],warnings:[]};
  applyVerification([page],[{page:1,index:0,text:e.rapidocr.state==='read'?e.rapidocr.text:undefined,variants:[],independent:e.tesseract,ovis:e.ai}],{compareOvis:true});
  assert.equal(page.fields[0].value,'');
  assert.equal(page.fields[0].ocrComparison.agreed,false);
  assert.equal(page.fields[0].ocrComparison.needsReview,true);
  assert.equal(page.fields[0].blankConfirmed,false);
 }
});

test('a stalled reader times out and is cleaned up before collection finishes',async()=>{
 const c=new ReaderCoordinator({signal:controller().signal});
 const stalled=Promise.withResolvers();let cleaned=false;
 const keepAlive=setInterval(()=>{},1000);
 try{
  await c.run('tesseract',()=>stalled.promise,{timeoutMs:10,onTimeout:async()=>{cleaned=true;stalled.reject(Error('terminated'));}});
  assert.ok(cleaned);c.finish();assert.equal(c.diagnostics.readers.tesseract.status,'timeout');
 }finally{clearInterval(keepAlive);}
});
