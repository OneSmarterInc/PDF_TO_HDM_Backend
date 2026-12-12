import test from 'node:test';
import assert from 'node:assert/strict';
import {createReaderPreferences} from '../ocr/reader-preferences.mjs';
import {defaultProviderReader,providerConfig,providerTransport,providerReader,verifyProviderKey} from '../ocr/api-providers.mjs';

test('manual key persists encrypted across service instances and remains scoped to its owner',async()=>{
 const rows=new Map();
 const pool={async query(sql,[owner,enabled,encrypted_key,provider]){
  if(sql.startsWith('SELECT'))return {rows:rows.has(owner)?[rows.get(owner)]:[]};
  if(sql.startsWith('INSERT'))rows.set(owner,{enabled,encrypted_key,provider});
  if(sql.startsWith('DELETE'))rows.delete(owner);
 }};
 const env={OCR_USER_API_KEY_SECRET:'ab'.repeat(32)};
 const mock={fetchImpl:async()=>Response.json({choices:[{finish_reason:'stop',message:{content:'OK'}}]})};
 const first=createReaderPreferences(pool,env,mock);
 const settings=await first.update('alice',{enabled:false,provider:'openai',apiKey:'synthetic-persisted-key'});
 assert.equal(settings.enabled,false);
 assert.equal(rows.get('alice').encrypted_key.includes('synthetic-persisted-key'),false);
 const restarted=createReaderPreferences(pool,env,mock);
 assert.equal((await restarted.manualReaderFor('alice')).providerId,'openai');
 assert.equal(await restarted.readerFor('alice'),null,'saved manual key does not enable automatic AI');
 assert.equal(await restarted.manualReaderFor('bob'),null);
 rows.set('bob',{...rows.get('alice')});
 assert.equal(await restarted.manualReaderFor('bob'),null,'ciphertext cannot be reassigned to another owner');
 const rotated=createReaderPreferences(pool,{OCR_USER_API_KEY_SECRET:'cd'.repeat(32)},mock);
 assert.equal((await rotated.get('alice')).needsReplacement,true);
 await restarted.remove('alice');
 assert.equal(await first.manualReaderFor('alice'),null);
 assert.equal((await restarted.get('alice')).hasKey,false);
});

for (const id of ['openai','claude','gemini']) test(id+' uses native authentication and validates connection',async()=>{
 const provider=providerConfig(id);
 let captured;
 const transport=providerTransport(provider,'test-key',async(url,options)=>{
  captured={url,options,body:JSON.parse(options.body)};
  return Response.json(id==='openai'?{choices:[{finish_reason:'stop',message:{content:'OK'}}]}:id==='claude'?{stop_reason:'end_turn',content:[{type:'text',text:'OK'}]}:{candidates:[{finishReason:'STOP',content:{parts:[{text:'OK'}]}}]});
 });
 const response=await transport(provider.endpoint,{method:'POST',body:JSON.stringify({model:provider.model,max_completion_tokens:32,messages:[{role:'user',content:[{type:'text',text:'read'},{type:'image_url',image_url:{url:'data:image/png;base64,AAAA'}}]}]})});
 assert.equal((await response.json()).choices[0].message.content,'OK');
 assert.equal(captured.options.redirect,'error');
 assert.equal(captured.url.protocol,'https:');
 assert.ok(Object.values(captured.options.headers).includes(id==='openai'?'Bearer test-key':'test-key'));
 assert.ok(JSON.stringify(captured.body).includes('AAAA'));
 assert.equal(await verifyProviderKey(provider,'bad',async()=>new Response('',{status:401})),false);
 assert.equal(await verifyProviderKey(provider,'bad',async()=>new Response('',{status:429})),false);
 assert.equal(await verifyProviderKey(provider,'bad',async()=>{throw Error('network');}),false);
});

test('keys are verified before encrypted storage, isolated by user and provider, and disabled uses local',async()=>{
 const rows=new Map();
 const pool={async query(sql,[userId,enabled,encryptedKey,provider]){
  const row=rows.get(userId);
  if(sql.startsWith('SELECT'))return {rows:row?[row]:[]};
  if(sql.startsWith('INSERT'))rows.set(userId,{enabled,encrypted_key:encryptedKey,provider});
  if(sql.startsWith('DELETE'))rows.delete(userId);
  if(sql.includes('enabled=false')){if(row)row.enabled=false;return {rows:row?[row]:[]};}
 }};
 const env={OCR_USER_API_KEY_SECRET:'71'.repeat(32)};
 let accepted=true;
 const local=()=>{};
 const options=createReaderPreferences(pool,env,{fetchImpl:async()=>accepted?Response.json({choices:[{finish_reason:'stop',message:{content:'OK'}}]}):new Response('',{status:401})},{defaultReader:local});
 assert.equal(await options.update('one',{enabled:true,apiKey:'test-key',provider:'unknown'}),null);
 assert.equal((await options.update('one',{enabled:true,apiKey:'test-key',provider:'openai'})).enabled,true);
 const saved=rows.get('one');
 assert.equal(saved.encrypted_key.includes('test-key'),false);
 assert.equal((await options.readerFor('one')).readerName,'API model (gpt-4.1-mini)');
 rows.set('two',{...saved});
 await assert.rejects(options.readerFor('two'),{code:'ocr_provider_required'});
 rows.set('one',{...saved,provider:'claude'});
 await assert.rejects(options.readerFor('one'),{code:'ocr_provider_required'});
 rows.set('one',saved);
 accepted=false;
 await assert.rejects(options.update('one',{enabled:true,apiKey:'bad',provider:'gemini'}),{code:'invalid_key'});
 assert.equal(rows.get('one'),saved);
 await options.update('one',{enabled:false});
 assert.equal(await options.readerFor('one'),null);
 assert.equal((await options.get('one')).hasKey,true);
 await options.remove('one');
 assert.equal((await options.get('one')).hasKey,false);
});

test('disabled API uses two OCR readers even with a server default, while invalid enabled keys fail',async()=>{
 let row;
 const pool={query:async()=>({rows:row?[row]:[]})};
 const env={OCR_USER_API_KEY_SECRET:'aa'.repeat(32)};
 assert.equal((await createReaderPreferences(pool,{}, {},{required:true}).get('owner')).canProcess,true);
 assert.throws(()=>defaultProviderReader({OCR_AI_PROVIDER:'gemini'},{}),/OCR_AI_API_KEY/);
 const claude=defaultProviderReader({OCR_AI_PROVIDER:'claude',OCR_AI_API_KEY:'synthetic-key'},{});
 const configured=createReaderPreferences(pool,env,{}, {required:true,defaultReader:claude});
 const personal=createReaderPreferences(pool,env,{}, {required:true});
 assert.equal((await configured.get('owner')).canProcess,true);
 assert.equal(await configured.readerFor('owner'),null);
 assert.equal((await personal.get('owner')).canProcess,true);
 row={enabled:true,provider:'gemini',encrypted_key:Buffer.alloc(32)};
 assert.equal((await configured.get('owner')).canProcess,false);
 assert.equal((await configured.get('owner')).enabled,true);
 await assert.rejects(configured.readerFor('owner'),{code:'ocr_provider_required'});
 row.enabled=false;
 assert.equal(await configured.readerFor('owner'),null);
});

for (const id of ['openai','claude','gemini']) test(id+' crop responses preserve validated field values',async()=>{
 let raw='{"value":"00123"}';
 const read=providerReader(providerConfig(id),'test-key',{fetchImpl:async()=>Response.json(id==='openai'
  ? {choices:[{finish_reason:'stop',message:{content:raw}}]}
  : id==='claude' ? {stop_reason:'end_turn',content:[{type:'text',text:raw}]}
  : {candidates:[{finishReason:'STOP',content:{parts:[{text:raw}]}}]})});
 const crop=new URL('./fixtures/legacy-A-preview.png',import.meta.url);
 const signal=new AbortController().signal;
 assert.equal((await read(crop,'Insured ID',signal)).text,'00123');
 raw='{"wrong":"00123"}';
 assert.equal((await read(crop,'Insured ID',signal)).state,'unreadable');
});

for (const [status,payload,code] of [
 [400,{error:{message:'API key not valid. secret-must-not-appear',details:[{reason:'API_KEY_INVALID'}]}},'invalid_key'],
 [403,{error:{message:'secret-must-not-appear'}},'permission'],
 [404,{},'model'],[429,{},'quota'],[503,{},'provider_unavailable'],
]) test('connection failure '+status+' provides safe actionable feedback',async()=>{
 let failure;
 assert.equal(await verifyProviderKey(providerConfig('gemini'),'secret-must-not-appear',async()=>Response.json(payload,{status}),error=>{failure=error;}),false);
 assert.equal(failure.code,code);
 assert.ok(failure.message.includes('HTTP '+status));
 assert.ok(!failure.message.includes('secret-must-not-appear'));
});

test('Gemini defaults to the current replacement with compatible thinking parameters',async()=>{
 const provider=providerConfig('gemini');
 assert.equal(provider.model,'gemini-3.5-flash-lite');
 let body;
 await verifyProviderKey(provider,'test-key',async(_url,options)=>{
  body=JSON.parse(options.body);
  return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'OK'}]}}]});
 });
 assert.deepEqual(body.generationConfig.thinkingConfig,{thinkingLevel:'minimal'});
 assert.ok(body.generationConfig.maxOutputTokens>=1024);
});

for(const provider of ['openai','claude','gemini'])test(provider+' selected preference uses the coordinator cap without changing validated evidence',async()=>{
 let saved,limited=0,raw='OK';
 const pool={async query(sql,args){
  if(sql.startsWith('SELECT'))return {rows:saved?[saved]:[]};
  if(sql.startsWith('INSERT'))saved={enabled:args[1],encrypted_key:args[2],provider:args[3]};
 }};
 const fetchImpl=async()=>Response.json(provider==='openai'?{choices:[{finish_reason:'stop',message:{content:raw}}]}:
  provider==='claude'?{stop_reason:'end_turn',content:[{type:'text',text:raw}]}:
  {candidates:[{finishReason:'STOP',content:{parts:[{text:raw}]}}]});
 const prefs=createReaderPreferences(pool,{OCR_USER_API_KEY_SECRET:'71'.repeat(32)},{fetchImpl},{required:true});
 await prefs.update('test-user',{enabled:true,apiKey:'synthetic-test-key',provider});
 assert.equal((await prefs.get('test-user')).canProcess,true);
 const reader=await prefs.readerFor('test-user',{[provider]:async(signal,operation)=>{signal.throwIfAborted();limited++;return operation();}});
 raw='{"value":"00123"}';
 assert.equal((await reader(new URL('./fixtures/legacy-A-preview.png',import.meta.url),'Insured ID',new AbortController().signal)).text,'00123');
 assert.equal(limited,1);
 assert.ok(!reader.checkpointIdentity.includes('synthetic-test-key'));
});
