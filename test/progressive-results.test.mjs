import test from 'node:test';
import assert from 'node:assert/strict';
import {visiblePages,tesseractPreview} from '../ocr/progressive-results.mjs';
import {publicDocument,publicProgress} from '../ocr/document-store.mjs';

test('early values remain provisional without mutating authoritative extraction',()=>{
 const field={group:'Patient',label:'Insured ID',value:'',ocrComparison:{agreed:false}};
 const job={status:'processing',previewRevision:2,previewPages:[{number:1,fields:[{...field,value:'00123'}]}],pages:[{number:1,fields:[field]}]};
 const visible=visiblePages(job)[0].fields[0];
 assert.equal(visible.value,'00123');assert.equal(visible.verification.status,'pending');
 assert.equal(visible.verificationPending,true);assert.equal(visible.ocrComparison,undefined);
 assert.equal(field.value,'');assert.deepEqual(field.ocrComparison,{agreed:false});
 assert.equal(publicProgress(job).partialResultsAvailable,true);
 assert.equal(publicProgress(job).previewRevision,2);
 assert.equal('previewPages' in publicDocument(job),false);
 job.status='error';
 assert.equal(visiblePages(job)[0].fields[0].verificationInterrupted,true);
});
test('completed field checks replace preview values while remaining fields stay pending',()=>{
 const initial={group:'Patient',label:'Insured ID',value:'00123'};
 const checked={...initial,value:'00987',backgroundVerification:'complete',verification:{status:'passed'}};
 const job={status:'processing',previewPages:[{number:1,fields:[initial]},{number:2,fields:[{...initial,verificationPending:true}]}],pages:[{number:1,fields:[checked]}]};
 const pages=visiblePages(job);assert.equal(pages.length,2);
 assert.equal(pages[0].fields[0].value,'00987');assert.equal(pages[1].fields[0].verificationPending,true);
 job.status='complete';assert.deepEqual(visiblePages(job),job.pages);
});
test('Tesseract-only previews never claim corroboration',()=>{
 const page={number:1,width:1000,height:1000,embeddedText:''};
 const data={text:'TYPE OF BILL',confidence:99,blocks:[{paragraphs:[{lines:[{text:'00123',words:[{text:'00123',confidence:99,bbox:{x0:40,y0:90,x1:100,y1:100}}],bbox:{x0:40,y0:90,x1:100,y1:100}}]}]}]};
 const preview=tesseractPreview(data,page);
 assert.ok(preview.fields.length>0);
 for(const field of preview.fields){
  assert.equal(field.verificationPending,true);assert.equal(field.status,'provisional');
  assert.equal(field.ocrComparison,undefined);assert.equal(field.sourceReadings,undefined);
 }
});


test('an early dispute remains hidden until its required recheck completes',()=>{
 const field={group:'Patient',label:'Patient name',value:'',backgroundVerification:'complete',fieldReady:false,ocrComparison:{needsReview:true}};
 const job={status:'processing',fieldSequence:true,pages:[{number:1,fields:[field]}]};
 assert.equal(visiblePages(job)[0].fields[0].verificationPending,true);
 field.fieldReady=true;
 assert.equal(visiblePages(job)[0].fields[0].verificationPending,undefined);
 assert.equal(visiblePages(job)[0].fields[0].ocrComparison.needsReview,true);
});
