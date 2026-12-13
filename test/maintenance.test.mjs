import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {cleanScratch,expireDocuments} from '../ocr/maintenance.mjs';

test('lease cleanup protects live, sibling and unrelated directories',async t=>{
  const db=await mkdtemp(path.join(tmpdir(),'portal-scratch-'));
  t.after(()=>rm(db,{recursive:true,force:true}));
  const legacy=randomUUID(),current=randomUUID(),old=randomUUID(),other=randomUUID();
  for(const dir of [legacy,'reports', 'a/'+current,'a/'+old,'b/'+other,'single/'+current]){
    await mkdir(path.join(db,dir),{recursive:true});
  }
  await cleanScratch(path.join(db,'a',current),'a');
  assert.deepEqual(await readdir(path.join(db,'a')),[current]);
  assert.ok((await readdir(db)).includes(legacy));
  await cleanScratch(path.join(db,'single',current),'');
  assert.deepEqual((await readdir(db)).sort(),['a','b','reports','single']);
  assert.deepEqual(await readdir(path.join(db,'b')),[other]);
  assert.deepEqual(await readdir(path.join(db,'single')),[current]);
});

test('a disabled or invalid retention period never runs a delete',async()=>{
  let calls=0;
  for(const days of [0,-1,0.5,NaN]){
    await assert.rejects(expireDocuments({query(){calls++;}},days),/Invalid retention/);
  }
  assert.equal(calls,0);
});
