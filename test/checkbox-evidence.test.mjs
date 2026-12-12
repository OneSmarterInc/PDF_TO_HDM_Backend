import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCheckboxes} from '../ocr/accuracy.mjs';
test('only reliable checkbox states produce an extracted selection',()=>{
 for(const [states,value,status] of [
  [['unselected','unselected'],'None selected','checkbox-read'],
  [['selected','unselected'],'Yes','checkbox-read'],
  [['selected','selected'],'','uncertain'],
  [['uncertain','unselected'],'','uncertain'],
  [['failed','unselected'],'','uncertain'],
  [[undefined,'unselected'],'','uncertain'],
  [[], '', 'uncertain'],
 ]){
  const pages=[{number:1,fields:[]}];
  applyCheckboxes(pages,[{page:1,label:'Outside laboratory',options:states.map((state,i)=>({label:i?'No':'Yes',state,bbox:{x0:i*20,y0:0,x1:i*20+10,y1:10}}))}]);
  const field=pages[0].fields[0];
  assert.equal(field.value,value);assert.equal(field.status,status);
  assert.equal(field.options.length,states.length);
  if(!states.length)assert.equal(field.bbox,null);
 }
});
