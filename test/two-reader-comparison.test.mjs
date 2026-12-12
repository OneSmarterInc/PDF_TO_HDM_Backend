import test from 'node:test';
import assert from 'node:assert/strict';
import {applyThreeReaderComparison,applyVerification} from '../ocr/accuracy.mjs';
import {ReaderCoordinator} from '../ocr/reader-coordinator.mjs';
const compare=(label,rapid,tess)=>{const field={label,alternatives:[]};applyThreeReaderComparison(field,{text:rapid,independent:tess},'test',1,0,undefined,{twoReaders:true});return field;};
test('two OCR readers agree without an API vote and retain both source readings',()=>{
 const f=compare('Patient name','MORGAN AVERY',{text:'MORGAN AVERY'});
 assert.equal(f.value,'MORGAN AVERY');assert.equal(f.ocrComparison.agreed,true);
 assert.deepEqual(f.ocrComparison.readings.map(r=>r.reader),['RapidOCR','Tesseract']);
 assert.match(f.reason,/RapidOCR and Tesseract agree/);
});
test('disagreement, missing reader and invalid values remain reviewable',()=>{
 for(const f of [compare('Patient name','MORGAN AVERY',{text:'MORGAN AVERY X'}),compare('Patient name','MORGAN AVERY',{state:'unavailable'}),compare('Date of birth','invalid',{text:'invalid'})]){
  assert.equal(f.value,'');assert.equal(f.ocrComparison.needsReview,true);
 }
});
test('final verification keeps two-reader disagreement instead of restoring a single-reader value',()=>{
 const field={group:'Patient',label:'Patient name',value:'MORGAN AVERY',alternatives:[],sourceReadings:[]};
 const page={number:1,type:'Professional claim',fields:[field],serviceLines:[],warnings:[]};
 applyVerification([page],[{page:1,index:0,text:'MORGAN AVERY',confidence:99,variants:[{text:'MORGAN AVERY',confidence:99}],independent:{text:'MORGAN AVERY X',confidence:99}}],{compareOvis:true,twoReaders:true});
 assert.equal(field.value,'');assert.equal(field.ocrComparison.readings.length,2);assert.equal(field.ocrComparison.needsReview,true);
});
test('disabled API diagnostics do not produce missing-reader errors',()=>{
 const c=new ReaderCoordinator({signal:new AbortController().signal});c.diagnostics.readers.ai.status='disabled';
 const f={page:1,index:0};c.register([f]);for(const reader of ['rapidocr','tesseract'])c.field(reader,f,{text:'value'});
 c.finish();assert.equal(c.diagnostics.readers.ai.status,'disabled');assert.equal(c.diagnostics.readers.ai.requestCount,0);assert.deepEqual(c.diagnostics.readers.ai.errors,{});
});
