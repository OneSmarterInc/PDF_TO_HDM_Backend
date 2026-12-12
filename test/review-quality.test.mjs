import test from 'node:test';import assert from 'node:assert/strict';
import {normalizeReading,normalizeFieldReading,applyThreeReaderComparison} from '../ocr/accuracy.mjs';
const compare=(field,a,b,variants=[])=>{applyThreeReaderComparison(field,{text:a,variants,independent:{text:b}},'test',1,0,'unused',{twoReaders:true});return field;};
test('boundary punctuation is removed without changing identifiers or decimal values',()=>{
 for(const [label,raw,expected] of [['ZIP code','[48202','48202'],['Days / units','1.','1'],['Days / units','1.5','1.5'],['Patient name','TEST, PERSON B ....','TEST, PERSON B'],['Patient control number','[AB00123','AB00123'],['CPT / HCPCS','99214i',''],['Insured ID','0123456789"','0123456789'],['ID qualifier','NPI','']])assert.equal(normalizeReading(label,raw),expected);
 assert.equal(compare({label:'Insured ID'},'0123456789','0123456788').ocrComparison.agreed,false);
 assert.equal(compare({label:'Charge'},'2718.63','278.63').ocrComparison.agreed,false);
});
test('combined hospital cell uses the correct component without treating it as a standalone code',()=>{
 assert.equal(normalizeReading('CPT / HCPCS','36415PO'),'');
 for(const [label,value] of [['CPT / HCPCS','36415'],['Modifiers','PO']]){
  const field=compare({label,sourceFormat:'procedure-modifier'},'36415PO','| 36415PO');assert.equal(field.value,value);
  assert.equal(normalizeFieldReading(field,'36415P0'),'');
 }
 assert.equal(compare({label:'Modifiers',sourceFormat:'procedure-modifier'},'36415PO','36415QO').ocrComparison.agreed,false);
});
test('reuses captured high-confidence crop only with corroboration and no valid conflicting attempt',()=>{
 assert.equal(compare({label:'CPT / HCPCS'},'99214i','99214',[{text:'99214',confidence:95}]).value,'99214');
 for(const variants of [[{text:'99214',confidence:89}],[{text:'99214',confidence:95},{text:'99215',confidence:99}]])assert.equal(compare({label:'CPT / HCPCS'},'99214i','99214',variants).value,'');
});
test('name punctuation does not erase meaningful spelling differences',()=>{
 assert.equal(compare({label:'Signing provider'},'apply to this bil and are made a part thereof.) TEST PERSON FNPC','apply to this bill and are made a part thereof.) TEST PERSON, FNPC').ocrComparison.agreed,true);
 assert.equal(compare({label:'Patient name'},'TEST PERSON','TEST PERS0N').ocrComparison.agreed,false);
});
test('optional qualifier requires image blank evidence and retains entered codes',()=>{
 const f={label:'ID qualifier',sourceFormat:'qualifier-entry'};
 applyThreeReaderComparison(f,{text:'',independent:{text:''},blankEvidence:false},'test',1,0,'',{twoReaders:true});assert.equal(f.ocrComparison.agreed,false);
 applyThreeReaderComparison(f,{text:'',independent:{text:''},blankEvidence:true},'test',1,0,'',{twoReaders:true});assert.equal(f.blankConfirmed,true);
 assert.equal(compare({label:'ID qualifier',sourceFormat:'qualifier-entry'},'G2','G2').value,'G2');
 assert.equal(compare({label:'ID qualifier',sourceFormat:'qualifier-entry'},'G2','ZZ').ocrComparison.agreed,false);
});
