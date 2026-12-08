import test from 'node:test';import assert from 'node:assert/strict';import {verifyDocument} from '../ocr/auto-verify.mjs';
function sample(){return {pages:[{number:1,type:'Professional claim',fields:[{label:'Patient name',value:'TEST PERSON',status:'matched'},{label:'Insured ID',value:'000123456',status:'matched'},{label:'Total charge',value:'100.00',status:'matched'}],serviceLines:[{values:['','','','','','','','100.00']}],warnings:[]}]};}
test('supported matching extraction passes without manual approval',()=>{const d=sample();assert.equal(verifyDocument(d).status,'passed');assert.equal(d.verification.passedFields,3);});
test('manual confirmation preserves automatic checks', () => {
 const doc=sample();
 const field=doc.pages[0].fields[2];
 Object.assign(field,{value:'200.00',status:'format-checked',reviewed:true,manuallyConfirmed:true});
 assert.deepEqual(verifyDocument(doc).issues.filter(i=>i.field===2).map(i=>i.code),['corroboration','total']);
 assert.equal(field.value,'200.00');
 assert.equal(field.reviewed,true);
});
test('bad totals, missing required fields and unsupported pages are flagged',()=>{const d=sample();d.pages[0].fields[2].value='200.00';assert.ok(verifyDocument(d).issues.some(i=>i.code==='total'));d.pages[0].fields[2].value='100.00';d.pages[0].fields[0].value='';assert.ok(verifyDocument(d).issues.some(i=>i.code==='missing'));assert.equal(verifyDocument({pages:[{number:1,type:'Document',fields:[]}]}).status,'attention');});
test('saved edits are revalidated and not mistaken for source verification',()=>{const d=sample();const f=d.pages[0].fields[0];Object.assign(f,{value:'DIFFERENT PERSON',userEdited:true,reviewed:true,originalValue:'TEST PERSON'});assert.ok(verifyDocument(d).issues.some(i=>i.code==='source_difference'));f.value='TEST PERSON';assert.equal(verifyDocument(d).status,'passed');});
test('format-only readings, invalid dates and uncertain checkbox marks require attention',()=>{const d=sample();d.pages[0].fields.push({label:'Date of birth',value:'02/31/1988',status:'matched'},{label:'Sex selection',kind:'checkbox',value:'Male',options:[{label:'Male',state:'uncertain'}]});d.pages[0].fields[0].status='format-checked';const codes=verifyDocument(d).issues.map(i=>i.code);for(const c of ['format','checkbox','corroboration'])assert.ok(codes.includes(c));});
test('rechecking clears resolved arithmetic flags',()=>{const d=sample();d.pages[0].fields[2].value='200.00';verifyDocument(d);d.pages[0].fields[2].value='100.00';assert.equal(verifyDocument(d).status,'passed');assert.equal(d.pages[0].fields[2].verification.status,'passed');});
