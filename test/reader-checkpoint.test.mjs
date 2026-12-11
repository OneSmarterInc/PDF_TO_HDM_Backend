import test from 'node:test';
import assert from 'node:assert/strict';
import {createDocumentStore,publicDocument} from '../ocr/document-store.mjs';
const key='a'.repeat(64);
const job=()=>({id:'doc',ownerId:'user',version:2,status:'processing',pipelineMode:'parallel-three-reader'});

test('claim pins mode and checkpoint writes retain owner and processing guards across user edits',async()=>{
 const calls=[];
 const pool={query:async(sql,args)=>{calls.push({sql,args});return {rowCount:1};}};
 const store=createDocumentStore(pool,'unused'),record=job();
 assert.equal(await store.markProcessing(record),true);
 assert.match(calls[0].sql,/jsonb_set/);
 assert.deepEqual(calls[0].args,['doc','user',2,'parallel-three-reader']);
 const reading={state:'read',text:'00123'};
 await store.checkpoint(record,key,reading);
 assert.match(calls[1].sql,/owner_id=\$2.*status='processing'/);
 assert.equal(record.readerCheckpoint[key],reading);
 assert.equal(publicDocument(record).readerCheckpoint,undefined);
});

test('failed checkpoint persistence cannot become a reusable completed reading',async()=>{
 for(const query of [async()=>({rowCount:0}),async()=>{throw Error('database offline');}]){
  const record=job(),store=createDocumentStore({query},'unused');
  await assert.rejects(store.checkpoint(record,key,{state:'read',text:'00123'}));
  assert.equal(record.readerCheckpoint,undefined);
 }
 const store=createDocumentStore({query:()=>assert.fail('invalid checkpoint reached DB')},'unused');
 await assert.rejects(store.checkpoint(job(),key,{state:'unavailable',error:'http_503'}));
 await assert.rejects(store.checkpoint({...job(),pipelineMode:'legacy'},key,{state:'read',text:'00123'}));
});

test('commit failure rolls back without advancing the document version or reporting a saved result',async()=>{
 const statements=[];
 const client={release(){},async query(sql,args){
  statements.push(sql);
  if(sql.startsWith('SELECT result,version'))return {rows:[{result:{},version:2}]};
  if(sql==='COMMIT')throw Error('commit failed');
  if(sql.startsWith('UPDATE'))return {rowCount:1,rows:[{version:3}]};
  return {rowCount:1};
 }};
 const store=createDocumentStore({connect:async()=>client},'unused');
 const record={...job(),status:'complete',readerCheckpoint:{[key]:{state:'read',text:'00123'}},
  readerDiagnostics:{persistence:'running',phase:'saving'}};
 await assert.rejects(store.save(record,{id:'user'},'document_processed'),/commit failed/);
 assert.equal(record.version,2);
 assert.equal(record.readerDiagnostics.persistence,'running');
 assert.equal(statements.at(-1),'ROLLBACK');
});

test('final saved result removes recovery-only evidence but failed jobs keep it',async()=>{
 let stored;
 const client={release(){},async query(sql,args){
  if(sql.startsWith('SELECT result,version'))return {rows:[{result:{},version:2}]};
  if(sql.startsWith('UPDATE')){stored=args[0];return {rowCount:1,rows:[{version:3}]};}
  return {rowCount:1};
 }};
 const store=createDocumentStore({connect:async()=>client},'unused');
 for(const status of ['error','queued','complete']){
  const record={...job(),status,readerCheckpoint:{[key]:{state:'read',text:'00123'}},readerDiagnostics:{persistence:'running'}};
  await store.save(record,{},'test');
  assert.equal(Boolean(stored.readerCheckpoint),status!=='complete');
  assert.equal(stored.readerDiagnostics.persistence,'completed');
 }
});


test('final transaction merges a concurrent user correction using the locked latest version',async()=>{
 const field={group:'Patient',label:'Patient name',value:'USER VALUE',userEdited:true,reviewed:true,fieldReady:true};
 const corrections={'0:0':{page:0,index:0,field}};let stored;
 const client={release(){},async query(sql,args){
  if(sql.startsWith('SELECT result,version'))return {rows:[{result:{fieldCorrections:corrections},version:7}]};
  if(sql.startsWith('UPDATE')){assert.equal(args[4],7);stored=args[0];return {rowCount:1,rows:[{version:8}]};}
  return {rowCount:1};
 }};
 const record={...job(),status:'complete',pages:[{number:1,type:'Professional claim',fields:[{...field,value:'LATE OCR'}]}]};
 await createDocumentStore({connect:async()=>client},'unused').save(record,{},'test');
 assert.equal(stored.pages[0].fields[0].value,'USER VALUE');assert.equal(record.version,8);
 assert.equal(publicDocument(stored).fieldCorrections,undefined);
});
