import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeFieldCorrections} from '../ocr/field-corrections.mjs';

test('saved service-line corrections survive OCR and update export rows',()=>{
 const field={group:'Service 1',label:'Charge',value:'125.50',userEdited:true};
 const doc={pages:[{fields:[{...field,value:'0'}],serviceLines:[{line:1,values:Array(12).fill('')}]}]};
 mergeFieldCorrections(doc,{'0:0':{page:0,index:0,field}});
 assert.equal(doc.pages[0].fields[0].value,'125.50');
 assert.equal(doc.pages[0].serviceLines[0].values[7],'125.50');
 assert.notEqual(doc.pages[0].fields[0],field);
 assert.throws(()=>mergeFieldCorrections(doc,{'0:0':{page:0,index:0,field:{...field,label:'CPT / HCPCS'}}}),/identity changed/);
});
