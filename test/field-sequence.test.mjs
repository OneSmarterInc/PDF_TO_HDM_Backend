import test from 'node:test';
import assert from 'node:assert/strict';
import {fieldSequenceEnabled,orderFieldTargets,fieldCompletionGate} from '../ocr/field-sequence.mjs';
import {visiblePages} from '../ocr/progressive-results.mjs';

test('sequential field mode is an explicit local override',()=>{
 assert.equal(fieldSequenceEnabled({}),false);
 assert.equal(fieldSequenceEnabled({OCR_FIELD_SEQUENCE:'1'}),true);
 assert.equal(fieldSequenceEnabled({OCR_FIELD_SEQUENCE:'0'}),false);
 assert.throws(()=>fieldSequenceEnabled({OCR_FIELD_SEQUENCE:'yes'}));
});
test('patient name, DOB and address run first without changing field identity',()=>{
 const fields=[{group:'Insurance',label:'Insured ID'},{group:'Patient',label:'Address'},
  {group:'Patient',label:'Patient name'},{group:'Patient',label:'Date of birth'},
  {group:'Patient',label:'State'}];
 const targets=fields.map((_,index)=>({page:1,index}));
 assert.deepEqual(orderFieldTargets(targets,{fields}).map(f=>f.index),[2,3,1,0,4]);
 assert.deepEqual(targets.map(f=>f.index),[0,1,2,3,4]);
 assert.equal(fieldCompletionGate(targets[2]),'field-complete-1-2.json');
 assert.throws(()=>fieldCompletionGate({page:'../bad',index:0}));
});
test('queued and active fields expose no reading before all readers settle',()=>{
 const fields=['Patient name','Date of birth','Address'].map(label=>({group:'Patient',label,value:'unverified',rawValue:'unverified',sourceReadings:[{text:'unverified'}]}));
 const job={status:'processing',fieldSequence:true,activeField:{page:1,index:0},pages:[{number:1,fields}]};
 let view=visiblePages(job)[0].fields;
 assert.equal(view[0].verificationActive,true);assert.equal(view[1].verificationQueued,true);
 assert.ok(view.every(f=>f.value===''&&!f.rawValue&&!f.sourceReadings));
 fields[0]={...fields[0],value:'checked',backgroundVerification:'complete',verification:{status:'passed'}};
 job.activeField.index=1;view=visiblePages(job)[0].fields;
 assert.equal(view[0].value,'checked');assert.equal(view[1].verificationActive,true);
 assert.equal(view[2].verificationQueued,true);assert.equal(fields[1].value,'unverified');
});
