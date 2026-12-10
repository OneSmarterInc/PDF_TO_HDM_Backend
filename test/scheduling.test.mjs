import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nextDocument} from '../ocr/scheduling.mjs';

const a1 = {id:'a1',owner_id:'a'};
const a2 = {id:'a2',owner_id:'a'};
const b1 = {id:'b1',owner_id:'b'};
const c1 = {id:'c1',owner_id:'c'};

test('assigns spare slots to owners without active work before dispatching a second job', () => {
  assert.equal(nextDocument([a1,a2,b1], ['a'], new Map([['a',1]])), b1);
  assert.equal(nextDocument([a1,a2], ['a'], new Map([['a',1]])), a1);
});

test('rotates among equally active owners and keeps each owner’s arrival order', () => {
  assert.equal(nextDocument([a1,a2,b1,c1], [], new Map([['a',3],['b',2],['c',1]])), c1);
  assert.equal(nextDocument([a1,a2,b1], [], new Map([['b',2]])), a1);
  assert.equal(nextDocument([], [], new Map()), undefined);
});
