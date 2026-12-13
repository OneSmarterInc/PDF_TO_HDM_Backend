import test from 'node:test';
import assert from 'node:assert/strict';
import {previewDelta} from '../ocr/preview-delta.mjs';

test('incremental responses omit unchanged evidence and recover from stale cursors',()=>{
 const job={},doc={pages:[{number:1,text:'large',fields:[{value:'first'},{value:'pending'}]}]};
 const base=previewDelta(job,doc,'start');
 doc.pages[0].fields[1].value='second';
 const update=previewDelta(job,doc,base.cursor);
 assert.deepEqual(update.updates,[{meta:null,count:2,changed:[[1,{value:'second'}]]}]);
 assert.equal(previewDelta(job,doc,base.cursor).pages,doc.pages);
 assert.equal(previewDelta({},doc,update.cursor).pages,doc.pages);
});

test('two tabs can advance independently and abandoned tabs expire',()=>{
 const job={},doc={pages:[{number:1,fields:[{value:'a'}]}]};
 const a=previewDelta(job,doc,'start'),b=previewDelta(job,doc,'start');
 doc.pages[0].fields.push({value:'b'});
 const a2=previewDelta(job,doc,a.cursor);
 const a3=previewDelta(job,doc,a2.cursor);
 assert.deepEqual(a3.updates[0].changed,[]);
 const b2=previewDelta(job,doc,b.cursor);
 assert.equal(b2.baseCursor,b.cursor);
 assert.deepEqual(b2.updates,a2.updates);
 for(let i=0;i<4;i++)previewDelta(job,doc,'start');
 assert.equal(previewDelta(job,doc,a3.cursor).pages,doc.pages);
});
