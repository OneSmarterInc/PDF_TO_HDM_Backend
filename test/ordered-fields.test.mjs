import test from 'node:test';
import assert from 'node:assert/strict';
import {OrderedFieldWindow} from '../ocr/ordered-fields.mjs';

test('overlaps two checks but publishes in order and waits for the last comparison',()=>{
 const fields=[0,1,2].map(index=>({page:1,index}));
 const window=new OrderedFieldWindow(fields),ready=new Set(),shown=[];
 const publish=f=>{if(!ready.has(f.index))return false;shown.push(f.index);return true;};
 window.start(fields[0]);
 assert.equal(window.release(()=>false),null);
 assert.equal(window.release(()=>true),fields[0]);
 assert.equal(window.release(()=>true),null);
 window.start(fields[1]);
 assert.throws(()=>window.start(fields[2]),/window exceeded/);
 ready.add(1);window.drain(publish);
 assert.deepEqual(shown,[]);assert.equal(window.release(()=>true),null);
 ready.add(0);window.drain(publish);
 assert.deepEqual(shown,[0,1]);assert.equal(window.release(()=>true),fields[1]);
 window.start(fields[2]);assert.equal(window.release(()=>true),null);
 ready.add(2);window.drain(publish);
 assert.deepEqual(shown,[0,1,2]);assert.equal(window.release(()=>true),fields[2]);
 assert.equal(window.active,undefined);
});

test('rejects unknown starts and supports a one-field final batch',()=>{
 const field={page:2,index:4},window=new OrderedFieldWindow([field]);
 assert.throws(()=>window.start({page:2,index:5}),/Unexpected/);
 window.start(field);assert.equal(window.release(()=>true),null);
 window.drain(()=>true);assert.equal(window.release(()=>true),field);
 assert.throws(()=>new OrderedFieldWindow([field],3));
});
