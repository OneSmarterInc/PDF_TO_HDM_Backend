import test from 'node:test';
import assert from 'node:assert/strict';
import {extractAccurate,normalizeReading} from '../ocr/accuracy.mjs';
import {orderFieldTargets} from '../ocr/field-sequence.mjs';
const word=(text,x0,y0,width=140)=>({text,bbox:{x0,x1:x0+width,y0,y1:y0+12},confidence:95});
const page={width:1000,height:1200,type:'Payment explanation',number:2};
function codes(tokens){
 return extractAccurate(tokens,{blocks:[]},{...page}).fields.filter(f=>f.label==='Claim reference number');
}
test('keep repeated ICNs, leading zeros, and distinct rows while skipping the glossary',()=>{
 const found=codes([word('ICN 001234',50,150),word('ICN: 001234',50,210),word('GLOSSARY',50,600),word('ICN 111111',50,690)]);
 assert.deepEqual(found.map(f=>normalizeReading(f.label,f.rawValue)),['001234','001234']);
 assert.notEqual(found[0].group,found[1].group);
});
test('split ICN token is captured without treating DCN and account as ICNs',()=>{
 const found=codes([word('ICN',60,70,25),word('00901234AB',90,70),word('DCN 00901234AB',90,110),word('ACNT 00901234AB',90,190)]);
 assert.deepEqual(found.map(f=>f.rawValue),['00901234AB']);
});
test('process a located ICN ahead of other fields without changing its index',()=>{
 const fields=[{label:'Payment date'},{label:'Claim reference number'}];
 assert.deepEqual(orderFieldTargets([{index:0},{index:1}],{fields}),[{index:1},{index:0}]);
});
