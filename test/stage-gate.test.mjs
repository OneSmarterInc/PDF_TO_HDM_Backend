import test from 'node:test';
import assert from 'node:assert/strict';
import {createStageGate,lowMemoryEnabled,STAGE} from '../ocr/stage-gate.mjs';

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('low-memory mode is off unless set to 1',()=>{
  assert.equal(lowMemoryEnabled({}),false);
  assert.equal(lowMemoryEnabled({OCR_LOW_MEMORY:'1'}),true);
  assert.throws(()=>lowMemoryEnabled({OCR_LOW_MEMORY:'yes'}));
});

test('stages run one at a time; equal priority keeps the asking order',async()=>{
  const reserve=createStageGate(),order=[];let running=0,most=0;
  const stage=async(name,turn,ms)=>{
    await turn.ready;running++;most=Math.max(most,running);order.push(name);
    await sleep(ms);running--;turn.release();
  };
  const first=reserve(),second=reserve(),third=reserve();
  await Promise.all([stage('third',third,1),stage('second',second,5),stage('first',first,10)]);
  assert.deepEqual(order,['first','second','third']);
  assert.equal(most,1);
});

test('field checks enter before the next page read, and RapidOCR pages enter last',async()=>{
  const reserve=createStageGate(),order=[];
  const run=async(name,turn)=>{await turn.ready;order.push(name);await sleep(2);turn.release();};
  const page=reserve(undefined,STAGE.tesseract);
  await page.ready;
  const jobs=[run('rapid',reserve(undefined,STAGE.rapid)),run('next page',reserve(undefined,STAGE.tesseract)),run('fields',reserve(undefined,STAGE.crop))];
  assert.equal(reserve.waiting(STAGE.crop),1);
  assert.equal(reserve.waiting(),3);
  page.release();
  await Promise.all(jobs);
  assert.deepEqual(order,['fields','next page','rapid']);
});

test('a cancelled document frees its reserved places',async()=>{
  const reserve=createStageGate(),controller=new AbortController();
  const held=reserve();await held.ready;
  const cancelled=reserve(controller.signal),next=reserve();
  controller.abort(new Error('cancelled'));
  await assert.rejects(cancelled.ready,/cancelled/);
  held.release();
  await next.ready;next.release();
  const late=reserve(controller.signal);
  await assert.rejects(late.ready,/cancelled/);
  const after=reserve();await after.ready;after.release();
});

test('release is safe to call twice and without waiting',async()=>{
  const reserve=createStageGate();
  const unused=reserve();unused.release();unused.release();
  await assert.rejects(unused.ready);
  const next=reserve();await next.ready;next.release();next.release();
  const last=reserve();await last.ready;last.release();
});
