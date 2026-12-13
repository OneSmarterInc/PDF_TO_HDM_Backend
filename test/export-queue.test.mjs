import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createExportQueue} from '../ocr/export-queue.mjs';

test('exports wait in order and disconnected clients relinquish their place',async()=>{
  const queue=createExportQueue(2),cancelled=new EventEmitter();
  assert.ok(await queue.acquire(new EventEmitter()));
  const first=queue.acquire(cancelled),second=queue.acquire(new EventEmitter());
  assert.equal(await queue.acquire(new EventEmitter()),false);
  cancelled.emit('close');
  assert.equal(await first,false);
  const third=queue.acquire(new EventEmitter());
  queue.release();
  assert.ok(await second);
  queue.release();
  assert.ok(await third);
  queue.release();
});
test('timed out exports do not take the next available slot',async()=>{
  const queue=createExportQueue(1,10);
  await queue.acquire(new EventEmitter());
  assert.equal(await queue.acquire(new EventEmitter()),false);
  queue.release();
  assert.ok(await queue.acquire(new EventEmitter()));
});
