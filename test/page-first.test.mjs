import test from 'node:test';
import assert from 'node:assert/strict';
import {providerConfig,providerReader,pageFirstVerification} from '../ocr/api-providers.mjs';
import {pageFieldReading,pageReadingsAgree} from '../ocr/accuracy.mjs';

const image=new URL('./fixtures/legacy-A-preview.png',import.meta.url);
const signal=new AbortController().signal;
test('Gemini page-first selection supports an explicit crop-only rollback',()=>{
  const gemini={providerId:'gemini',page:()=>{}};
  assert.equal(pageFirstVerification(gemini),true);
  assert.equal(pageFirstVerification(gemini,{OCR_PAGE_FIRST:'0'}),false);
  assert.equal(pageFirstVerification({providerId:'claude',page:()=>{}}),false);
  assert.equal(pageFirstVerification({providerId:'claude',page:()=>{}},{OCR_PAGE_FIRST:'1'}),true);
  assert.equal(pageFirstVerification(null),false);
  assert.equal(pageFirstVerification({providerId:'gemini'}),false);
  assert.throws(()=>pageFirstVerification(gemini,{OCR_PAGE_FIRST:'yes'}));
});
const fields=[{id:'f0',group:'Patient',label:'Insured ID',box:[0,0,.5,.5]},
  {id:'f1',group:'Patient',label:'Insured ID',box:[.5,.5,1,1]}];
test('one page request has distinct IDs and no OCR answer in its prompt',async()=>{
  let count=0;
  const reader=providerReader(providerConfig('gemini'),'test-only',{fetchImpl:async(url,opts)=>{
    count++;
    const body=JSON.parse(opts.body);
    assert.deepEqual(body.generationConfig.responseJsonSchema.required,['f0','f1']);
    assert.equal(body.contents[0].parts.filter(p=>p.inlineData).length,1);
    assert.ok(!JSON.stringify(body).includes('DO-NOT-SEND'));
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'{"f0":"00123","f1":"00987"}'}]}}]});
  }});
  assert.equal(reader.providerId,'gemini');
  assert.equal(pageFirstVerification(reader),true);
  const result=await reader.page(image,fields.map(f=>({...f,value:'DO-NOT-SEND'})),signal);
  assert.equal(count,1);assert.equal(result.f0.text,'00123');assert.equal(result.f1.text,'00987');
});
test('missing, duplicate, unknown and truncated mappings never become accepted readings',async()=>{
  for(const [raw,finish] of [['{"f0":"123"}','STOP'],['{"f0":"123","f0":"987"}','STOP'],
    ['{"f0":"123","other":"987"}','STOP'],['{"f0":"123","f1":"987"}','MAX_TOKENS']]){
    const reader=providerReader(providerConfig('gemini'),'test-only',{fetchImpl:async()=>
      Response.json({candidates:[{finishReason:finish,content:{parts:[{text:raw}]}}]})});
    const result=await reader.page(image,fields,signal);
    assert.notEqual(result.f0.state,'read');assert.notEqual(result.f1.state,'read');
  }
});
test('only three independent nonempty agreeing page readings skip close-ups',()=>{
  const field={label:'Insured ID',value:'00123',sourceReadings:[{text:'00123',confidence:99},{text:'00123',confidence:99}]};
  const model={state:'read',text:'00123'};
  assert.ok(pageReadingsAgree(field,pageFieldReading(field,1,0,model),'Gemini'));
  for(const candidate of [{state:'read',text:'00128'},{state:'read',text:''},{state:'unavailable',error:'http_429'}])
    assert.equal(pageReadingsAgree(field,pageFieldReading(field,1,0,candidate),'Gemini'),false);
  const missing={...field,sourceReadings:undefined};
  assert.equal(pageReadingsAgree(missing,pageFieldReading(missing,1,0,model),'Gemini'),false);
  const blank={...field,sourceReadings:[{text:'',confidence:99},{text:'',confidence:99}]};
  assert.equal(pageReadingsAgree(blank,pageFieldReading(blank,1,0,{state:'read',text:''}),'Gemini'),false);
  assert.equal(field.value,'00123');
});
