import test from 'node:test';
import assert from 'node:assert/strict';
import {initialPageEngines,trackPageEngine} from '../ocr/engine-progress.mjs';
test('one engine finishing leaves the other running until its own result arrives',async()=>{
 const engines=initialPageEngines();
 let finish;
 const rapid=trackPageEngine(engines,'rapidocr',()=>new Promise(resolve=>{finish=resolve;}));
 const tess=trackPageEngine(engines,'tesseract',async()=>['page']);
 assert.deepEqual(await tess,['page']);
 assert.equal(engines.tesseract.status,'complete');
 assert.equal(engines.rapidocr.status,'running');
 finish();await rapid;
 assert.equal(engines.rapidocr.status,'complete');
});
test('skipped, failed and interrupted engines never report completion',async()=>{
 const engines=initialPageEngines();
 await trackPageEngine(engines,'rapidocr',()=>{throw Error('must not run');},{skip:true});
 assert.equal(engines.rapidocr.status,'skipped');
 const failure=new Error('failure');
 await assert.rejects(trackPageEngine(engines,'tesseract',async()=>{throw failure;}),e=>e===failure);
 assert.equal(engines.tesseract.status,'failed');
 const controller=new AbortController();controller.abort();
 await assert.rejects(trackPageEngine(engines,'rapidocr',async()=>{throw failure;},{signal:controller.signal}));
 assert.equal(engines.rapidocr.status,'interrupted');
});
