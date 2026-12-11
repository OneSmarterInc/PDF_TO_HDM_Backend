import test from 'node:test';
import assert from 'node:assert/strict';
import {locatePriorityFields,mergeLocatedPage,tesseractLayoutTokens} from '../ocr/early-fields.mjs';
import {visiblePages} from '../ocr/progressive-results.mjs';
import {ReaderCoordinator} from '../ocr/reader-coordinator.mjs';

const page={number:1,width:720,height:864,embeddedText:'HEALTH INSURANCE CLAIM FORM 08/05'};
const token=(text,x,y)=>({text,confidence:99,bbox:{x0:x,y0:y,x1:x+100,y1:y+5}});
const anchors=[token('2. PATIENT NAME',60,159),token('4. INSURED NAME',410,159),token('25. FEDERAL TAX',60,709)];

test('printed headings locate priority crops without patient readings',()=>{
 const located=locatePriorityFields(page,anchors);
 assert.deepEqual(located.fields.map(f=>f.label),['Patient name','Date of birth','Address']);
 assert.deepEqual(located.fields[0].bbox,{x0:60,y0:165,x1:263,y1:178});
 const view=visiblePages({status:'processing',fieldSequence:true,pages:[located]});
 assert.ok(view[0].fields.every(f=>f.value===''&&f.verificationPending));
});
test('missing anchors and unknown layouts never guess priority boxes',()=>{
 assert.equal(locatePriorityFields(page,anchors.slice(0,2)),null);
 assert.equal(locatePriorityFields({...page,embeddedText:'Unrelated document'},anchors),null);
 assert.equal(locatePriorityFields({...page,embeddedText:'HEALTH INSURANCE CLAIM FORM 99/99'},anchors),null);
});
test('later page mapping preserves published field identity and adds remaining fields',()=>{
 const early=locatePriorityFields(page,anchors);
 early.fields[0].value='verified';early.fields[0].backgroundVerification='complete';
 const first=early.fields[0];
 const full={...early,fields:[{group:'Insurance',label:'Insured ID'},...early.fields.map(f=>({...f,value:'page reading'}))],warnings:[]};
 mergeLocatedPage(early,full);
 assert.equal(early.fields[0],first);assert.equal(early.fields[0].value,'verified');
 assert.equal(early.fields.length,4);assert.equal(early.fields[3].label,'Insured ID');
});
test('Tesseract layout uses heading lines rather than isolated words',()=>{
 const line={text:'2. PATIENT NAME',bbox:anchors[0].bbox,confidence:98,words:[]};
 assert.equal(tesseractLayoutTokens({blocks:[{paragraphs:[{lines:[line]}]}]})[0].text,line.text);
 assert.deepEqual(tesseractLayoutTokens(undefined),[]);
});

test('disputed early crops are rechecked using the full layout without double-counting readers',()=>{
 const early=locatePriorityFields(page,anchors);
 early.fields[0].backgroundVerification='complete';
 early.fields[0].ocrComparison={needsReview:true};
 const mapped={...early.fields[0],bbox:{x0:59,y0:164,x1:262,y1:177}};
 delete mapped.backgroundVerification;delete mapped.ocrComparison;
 mergeLocatedPage(early,{...early,fields:[mapped,...early.fields.slice(1)]});
 assert.equal(early.fields[0].recheckEarlyField,true);
 assert.equal(early.fields[0].backgroundVerification,undefined);
 assert.deepEqual(early.fields[0].bbox,mapped.bbox);
 const c=new ReaderCoordinator({signal:new AbortController().signal}),f={page:1,index:0};
 c.register([f]);
 for(const reader of ['rapidocr','tesseract','ai'])c.field(reader,f,{state:'unavailable',error:'missing_reading'});
 c.retryFields([f]);
 for(const reader of ['rapidocr','tesseract','ai'])c.field(reader,f,{state:'read',text:'checked'});
 c.finish();
 for(const reader of Object.values(c.diagnostics.readers)){
  assert.equal(reader.failedFields,0);assert.equal(reader.successfulFields,1);assert.equal(reader.retryCount,1);
 }
});
