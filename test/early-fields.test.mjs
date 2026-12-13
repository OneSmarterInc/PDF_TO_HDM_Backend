import test from 'node:test';
import assert from 'node:assert/strict';
import {locatePriorityFields,mergeLocatedPage,tesseractLayoutTokens,completedFieldReady,embeddedCoverageLayout} from '../ocr/early-fields.mjs';
import {visiblePages} from '../ocr/progressive-results.mjs';
import {ReaderCoordinator} from '../ocr/reader-coordinator.mjs';
import {publicProgress} from '../ocr/document-store.mjs';

const page={number:1,width:720,height:864,embeddedText:'HEALTH INSURANCE CLAIM FORM 08/05'};
const token=(text,x,y)=>({text,confidence:99,bbox:{x0:x,y0:y,x1:x+100,y1:y+5}});
const anchors=[token('2. PATIENT NAME',60,159),token('4. INSURED NAME',410,159),token('25. FEDERAL TAX',60,709)];

test('searchable form coverage only supplies geometry; scanned, rotated and unanchored pages retain page OCR',()=>{
 const searchable={...page,layoutTokens:anchors,layoutValueTokens:[token('DENVER',60,216)]};
 const layout=embeddedCoverageLayout(searchable);
 assert.ok(layout);
 assert.ok(visiblePages({status:'processing',fieldSequence:true,pages:[layout.mapped]})[0].fields.every(f=>f.verificationPending&&f.value===''));
 assert.equal(embeddedCoverageLayout({...searchable,rotationDegrees:1}),null);
 assert.equal(embeddedCoverageLayout({...searchable,layoutValueTokens:[]}),null);
 assert.equal(embeddedCoverageLayout({...searchable,layoutTokens:[]}),null);
 assert.equal(embeddedCoverageLayout({...searchable,embeddedText:''}),null);
 assert.equal(embeddedCoverageLayout({...searchable,embeddedText:'HEALTH INSURANCE CLAIM FORM 02/12'}),null);
});

test('a settled page-provider failure is visible for review and survives coverage mapping',()=>{
 const field={group:'Patient',label:'Patient name',value:'',earlyLocated:true,
  backgroundVerification:'complete',ocrComparison:{needsReview:true,agreed:false}};
 assert.equal(completedFieldReady(field,{source:'crop',state:'read'}),false);
 assert.equal(completedFieldReady(field,{source:'page',state:'read'}),false);
 field.fieldReady=completedFieldReady(field,{source:'page',state:'unavailable',error:'timeout'});
 assert.equal(field.fieldReady,true);
 const early={number:1,fields:[field]};
 mergeLocatedPage(early,{number:1,fields:[{group:'Patient',label:'Patient name',value:'unchecked'}]});
 assert.equal(early.fields[0],field);
 const job={status:'processing',fieldSequence:true,pages:[early]};
 assert.equal(publicProgress(job).fieldsReady,1);
 const shown=visiblePages(job)[0].fields[0];
 assert.equal(shown.value,'');assert.equal(shown.ocrComparison.needsReview,true);
 assert.equal(shown.verificationPending,undefined);
});

test('populated patient and service fields queue immediately without adding empty template cells',()=>{
 const city=token('DENVER',60,216),procedure={...token('99213',233,696),bbox:{x0:233,x1:253,y0:696,y1:701}};
 const located=locatePriorityFields(page,[...anchors,city,procedure],page.embeddedText,{allFields:true});
 assert.equal(located.fields.length,5);
 assert.deepEqual(located.fields.slice(0,4).map(f=>f.label),['Patient name','Date of birth','Address','City']);
 assert.ok(located.fields.some(f=>f.group==='Service 6'&&f.label==='CPT / HCPCS'));
 assert.equal(located.checkboxRequests.length,11);
 located.fields[0].backgroundVerification='complete';located.fields[0].ocrComparison={agreed:false};
 const progress=publicProgress({pages:[located]});
 assert.equal(progress.fieldsFound,5);assert.equal(progress.fieldsChecked,1);assert.equal(progress.fieldsAgreed,0);
});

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

test('hospital headers need corroborating layout anchors before early crops',()=>{
 const tokens=[token('SAMPLE',40,78)];
 assert.equal(locatePriorityFields(page,tokens,'TYPE OF BILL',{allFields:true}),null);
 const hospital=locatePriorityFields(page,tokens,'OCCURRENCE PAYER NAME DOCUMENT CONTROL',{allFields:true});
 assert.deepEqual(hospital.fields.map(f=>f.label),['Patient name']);
});
test('early payment checks exclude potentially clipped provider numbers',()=>{
 const tokens=[token('PROVIDER',50,90),token('123456789',165,90),token('CHECK/EFT',50,110),token('123456',165,110)];
 const payment=locatePriorityFields(page,tokens,'REMITTANCE',{allFields:true});
 assert.deepEqual(payment.fields.map(f=>f.label),['Check / EFT number']);
});

test('hospital and payment layouts require upright pages and supported headers',()=>{
 const samples=[
   ['OCCURRENCE PAYER NAME DOCUMENT CONTROL',[token('SAMPLE',40,78)]],
   ['REMITTANCE',[token('CHECK/EFT',50,110),token('123456',165,110)]],
 ];
 for(const [text,tokens] of samples){
   const find=(overrides,options={})=>locatePriorityFields({...page,...overrides},tokens,text,{allFields:true,...options});
   assert.equal(find({rotationDegrees:90}),null);
   assert.equal(find({},{embedded:true}),null);
   assert.equal(find({},{allFields:false}),null);
   assert.equal(locatePriorityFields(page,[],text,{allFields:true}),null);
   assert.ok(find({number:4}).fields.length>0);
 }
});

test('hospital and payment headers stay isolated from service rows across scan resolutions',()=>{
 for(const scale of [1,2,4]){
   const scaled={...page,width:page.width*scale,height:page.height*scale,number:3};
   const word=(text,x,y)=>token(text,x*scale,y*scale);
   const payment=locatePriorityFields(scaled,[
     word('02/03/2026',50,70),word('CHECK/EFT',50,110),word('00123456',175,110),
     word('12/12/2025',50,280),word('GLOSSARY',30,400),word('987654',200,420),
   ],'REMITTANCE CLAIM TOTALS',{allFields:true});
   assert.deepEqual(payment.fields.map(f=>[f.label,f.rawValue]),[
     ['Check / EFT number','00123456'],['Payment date','02/03/2026'],
   ]);
   const hospital=locatePriorityFields(scaled,[word('SAMPLE',40,80),word('99214',270,350)],
     'OCCURRENCE PAYER NAME DOCUMENT CONTROL',{allFields:true});
   assert.deepEqual(hospital.fields.map(f=>f.label),['Patient name']);
   assert.deepEqual(hospital.serviceLines,[]);
 }
});
