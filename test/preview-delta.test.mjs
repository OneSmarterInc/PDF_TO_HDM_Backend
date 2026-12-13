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
