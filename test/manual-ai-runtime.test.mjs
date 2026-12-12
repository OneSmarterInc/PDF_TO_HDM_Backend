import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {manualAiRuntime} from '../ocr/manual-ai-runtime.mjs';
const run=promisify(execFile);
test('owned source pixels reach local reader; missing owners and unfinished fields are rejected',async()=>{
 const runtime=await fs.mkdtemp(path.join(os.tmpdir(),'manual-ai-test-'));
 const python=process.env.PYTHON_PATH||path.resolve(process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
 let received=0,owned=true,ready=true;
 const server=http.createServer(async(req,res)=>{
  let text='';for await(const chunk of req)text+=chunk;
  const body=JSON.parse(text);
  assert.equal(body.model,'ovisocr3');
  const image=body.messages[0].content.find(p=>p.type==='image_url').image_url.url;
  assert.ok(image.startsWith('data:image/png;base64,'));received++;
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"value":"TEST PATIENT"}'}}]}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 let service;
 try{
  const source=path.join(runtime,'source.png');
  await run(python,['-c',"from PIL import Image; import sys; Image.new('RGB',(100,100),'white').save(sys.argv[1])",source]);
  const bytes=await fs.readFile(source);
  const field={label:'Patient name',value:'TEST PATIENT',fieldReady:true,bbox:{x0:10,y0:10,x1:90,y1:50}};
  const doc=()=>({pages:[{number:1,width:100,height:100,fields:[{...field,fieldReady:ready}]}]});
  const pool={async query(sql,args){
   assert.equal(args[1],'owner');
   if(!owned)return {rows:[]};
   return {rows:sql.startsWith('SELECT result')?[{result:doc(),status:'processing'}]:[{data:bytes}]};
  }};
  service=manualAiRuntime({pool,env:{OCR_MANUAL_OVIS_ORIGIN:`http://127.0.0.1:${server.address().port}`},runtime,ocrDir:path.resolve('ocr'),python,run,liveDocument:doc});
  const input={documentId:'11111111-1111-4111-8111-111111111111',page:0,field:0,method:'local'};
  ready=false;await assert.rejects(service.submit('owner',input),{status:409});
  ready=true;owned=false;await assert.rejects(service.submit('owner',input),{status:404});
  owned=true;const job=await service.submit('owner',input);
  const deadline=Date.now()+15000;
  let result;
  do{await new Promise(r=>setTimeout(r,50));result=service.get('owner',job.id);}while(['queued','running'].includes(result.status)&&Date.now()<deadline);
  assert.equal(result.status,'complete');assert.equal(result.result.text,'TEST PATIENT');
  assert.equal(result.result.matches,true);assert.equal(received,1);
  assert.equal((await fs.readdir(runtime)).length,1,'temporary source/crop directory removed');
 }finally{await service?.close();await new Promise(r=>server.close(r));await fs.rm(runtime,{recursive:true,force:true});}
});
