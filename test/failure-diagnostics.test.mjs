import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {traceStage,processingFailure} from '../ocr/failure-diagnostics.mjs';

const run=promisify(execFile);
const documentId='6ae26e0e-036c-497f-b505-010daf678126';
test('concurrent failures retain their original stage and never leak private diagnostics',async()=>{
 const secret='sk-private-key Patient: Jane /private/claim.pdf';
 const error=Object.assign(new Error(secret),{stderr:`MemoryError: ${secret}`,code:1});
 let captured;
 try {await traceStage('page_ocr',()=>traceStage('render',async()=>{throw error;}));} catch(e){captured=e;}
 const result=processingFailure(captured,{documentId,stage:'model',elapsedMs:1234});
 assert.equal(result.diagnostic.stage,'render');
 assert.equal(result.diagnostic.reason,'memory_allocation_failed');
 assert.equal(result.diagnostic.exitCode,1);
 assert.equal(result.diagnostic.documentId,documentId);
 assert.ok(result.diagnostic.stageDurationMs>=0);
 assert.doesNotMatch(JSON.stringify(result),/sk-private|Jane|claim\.pdf|MemoryError/);
 assert.match(result.message,/server problem/);
});
test('real child timeout is identified without changing its configured limit',async()=>{
 let error;
 try {await traceStage('page_ocr',()=>run(process.execPath,['-e','setTimeout(()=>{},10000)'],{timeout:100,windowsHide:true}),100);} catch(e){error=e;}
 assert.ok(error);
 const result=processingFailure(error,{documentId});
 assert.equal(result.diagnostic.reason,'timeout');
 assert.equal(result.diagnostic.timeoutMs,100);
 assert.match(result.message,/Reading the PDF text took too long/);
});
test('real failed child output is classified but not published',async()=>{
 let error;
 try {await traceStage('field_ocr',()=>run(process.execPath,['-e',"console.error('ModuleNotFoundError: SECRET_PATIENT');process.exit(1)"],{windowsHide:true}));} catch(e){error=e;}
 const result=processingFailure(error,{documentId});
 assert.equal(result.diagnostic.reason,'dependency_unavailable');
 assert.equal(result.diagnostic.stage,'field_ocr');
 assert.doesNotMatch(JSON.stringify(result),/SECRET_PATIENT|console|ModuleNotFoundError/);
});
test('known PDF restrictions are specific to PDF rendering',()=>{
 assert.match(processingFailure(new Error('password required'),{stage:'render'}).message,/password protected/);
 assert.match(processingFailure(new Error('30 pages'),{stage:'render'}).message,/30 pages or fewer/);
 assert.doesNotMatch(processingFailure(new Error('password required'),{stage:'preferences'}).message,/PDF is password protected/);
});
test('signals and unknown errors do not invent OOM diagnoses or expose arbitrary values',()=>{
 const killed=processingFailure({signal:'SIGKILL',code:null},{stage:'field_ocr'});
 assert.equal(killed.diagnostic.reason,'process_killed');
 const unknown=processingFailure({code:'SECRET',signal:'SECRET',name:'SECRET',message:'SECRET'},{stage:'SECRET',documentId:'SECRET'});
 assert.doesNotMatch(JSON.stringify(unknown),/SECRET/);
 assert.equal(unknown.diagnostic.stage,'setup');
});
test('successful stage results and original rejection identity are preserved',async()=>{
 assert.equal(await traceStage('render',async()=>42),42);
 const error=new Error('test');
 await assert.rejects(traceStage('checkboxes',async()=>{throw error;}),e=>e===error);
});
