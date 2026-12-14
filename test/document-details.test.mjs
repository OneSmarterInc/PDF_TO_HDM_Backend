import assert from 'node:assert/strict';
import test from 'node:test';
import {deriveDetails} from '../ocr/document-details.mjs';
import {verifyDocument} from '../ocr/auto-verify.mjs';
import {observe} from '../ocr/observations.mjs';
import {buildReadableExportData} from '../excel/data.mjs';

const field=(label,value,group='Identifiers')=>({label,value,group,verification:{status:'passed'}});
const claim=()=>({type:'Professional claim',number:1,fields:[field('Patient account','ABC123'),field('Total charge','100.05')]});
const payment=()=>({type:'Payment explanation',number:2,fields:[
 field('Payment account number','ABC123'),field('Claim reference number','123456'),
 field('Service dates as printed','0229 022924','Remittance service'),
 ...Object.entries({'Billed amount':'100.05','Allowed amount':'90.05','Deductible':'0','Coinsurance':'20',
 'Adjustments total':'10','Provider paid':'70.05'}).map(([k,v])=>field(k,v,'Claim payment totals'))]});
const detail=(p,k)=>p.details.find(x=>x.label===k);
test('verified totals are scoped to one claim and recalculate after corrections',()=>{
 const p=payment();
 p.fields.unshift(field('Provider paid','500','Statement totals'));
 deriveDetails([p]);
 assert.equal(detail(p,'Unexplained balance').value,'Balanced (0.00 USD)');
 p.fields.at(-1).value='70.04';
 deriveDetails([p]);
 assert.match(detail(p,'Unexplained balance').value,/^0.01 USD/);
 assert.match(detail(p,'Possible payment gap').value,/^0.01 USD/);
 p.fields.at(-1).verification.status='attention';
 deriveDetails([p]);
 assert.equal(detail(p,'Unexplained balance'),undefined);
 assert.equal(detail(p,'Possible payment gap'),undefined);
});
test('only unique identifiers with supporting evidence allow comparisons',()=>{
 const c=claim(),p=payment();
 deriveDetails([c,p]);
 assert.ok(detail(p,'Claim charge less billed amount'));
 deriveDetails([c,p,{...claim(),number:3}]);
 assert.match(detail(p,'Claim').source,/Possible/);
 assert.equal(detail(p,'Claim charge less billed amount'),undefined);
 p.fields[0].value='ABC124';
 deriveDetails([c,p]);
 assert.equal(detail(p,'Claim'),undefined);
 Object.assign(p.fields[0],{value:'',rawValue:'ACNT ABC123',verification:{status:'attention'}});
 deriveDetails([c,p]);
 assert.match(detail(p,'Claim').source,/Possible/);
 assert.equal(detail(p,'Claim charge less billed amount'),undefined);
});
test('dates are calendar checked and cross-year ranges are withheld',()=>{
 const p=payment();
 deriveDetails([p]);
 assert.equal(detail(p,'Remittance service · Through').value,'02/29/24');
 for(const v of ['0229 022923','1231 010124','ERROR']){
  p.fields[2].value=v;deriveDetails([p]);
  assert.equal(detail(p,'Remittance service · Through'),undefined);
 }
});
test('identifiers and glossary are additive, noisy codes stay unresolved',()=>{
 const p=payment();
 p.explanations='CO Contractual Obligation\n45 Description';
 p.fields.push(field('Adjustment code','CO-45','Adjustment 1'),
  {label:'Adjustment code',rawValue:'C8253',group:'Adjustment 2'});
 const original=structuredClone(p.fields);
 deriveDetails([p]);
 assert.deepEqual(p.fields,original);
 assert.equal(detail(p,'Adjustment 1 · 45').value,'Description');
 assert.ok(detail(p,'Adjustment 2 · Unresolved code'));
 assert.equal(detail(p,'Adjustment 2 · Reason'),undefined);
 assert.ok(buildReadableExportData({pages:[p]})[0].rows.some(([k,v])=>k.startsWith('ICN')&&v==='123456'));
});
test('only the exact blank template with completed readers can bypass print noise',()=>{
 const f={label:'Patient name',value:'',ocrComparison:{agreed:false,readings:[{state:'read'},{state:'read'}]}};
 const p={type:'Professional claim',number:1,fields:[f]};
 const run=()=>verifyDocument({pages:[p]}).passedFields;
 assert.equal(run(),0);
 p.knownBlank=true;
 assert.equal(run(),1);
 f.ocrComparison.readings[0].state='unavailable';
 assert.equal(run(),0);
 assert.equal(f.blankConfirmed,false);
});
test('unanchored forms do not yield position-based details',()=>{
 assert.deepEqual(observe([],{type:'Professional claim',text:'',width:100,height:100}),[]);
});

test('UB name punctuation and indicator come from the original tokens and never override edits',()=>{
 const p={type:'Hospital claim',number:3,width:1000,height:1000,fields:[field('Patient name','EXAMPLE TEST A')]};
 p.observations=observe([
  {text:'EXAMPLE , TEST A',bbox:{x0:60,y0:90,x1:240,y1:99}},
  {text:'DX',bbox:{x0:12,y0:809,x1:28,y1:816}},
  {text:'0',bbox:{x0:14,y0:819,x1:24,y1:825}}
 ],p);
 deriveDetails([p]);
 assert.equal(detail(p,'Patient last name').value,'EXAMPLE');
 assert.equal(detail(p,'ICD indicator').value,'0');
 Object.assign(p.fields[0],{userEdited:true,value:'UPDATED NAME'});
 deriveDetails([p]);
 assert.equal(detail(p,'Patient last name'),undefined);
});

test('totals from other groups and unverified source readings cannot fill a missing amount',()=>{
 const p=payment();
 p.fields.pop();
 p.fields.push(field('Provider paid','70.05','Statement totals'));
 deriveDetails([p]);
 assert.equal(detail(p,'Unexplained balance'),undefined);
});

test('source locations and amounts survive storage without changing OCR field indexes',()=>{
 const p=payment();
 p.fields.forEach((f,i)=>{f.bbox={x0:i*10,x1:i*10+8,y0:1,y1:10};});
 const before=structuredClone(p.fields);
 deriveDetails([p]);
 const stored=JSON.parse(JSON.stringify(p));
 assert.deepEqual(stored.fields,before);
 assert.deepEqual(detail(stored,'ICN').targets,[{page:2,label:'Claim reference number',bbox:before[1].bbox}]);
 assert.deepEqual(detail(stored,'Unexplained balance').targets.map(t=>t.label),
  ['Billed amount','Provider paid','Deductible','Coinsurance','Adjustments total']);
 assert.ok(detail(stored,'Unexplained balance').targets.every(t=>t.page===2&&t.bbox));
});

test('claim cross references can navigate to both original pages',()=>{
 const c=claim(),p=payment();
 c.fields[0].bbox={x0:1,x1:100,y0:20,y1:44};
 p.fields[0].bbox={x0:4,x1:111,y0:30,y1:50};
 deriveDetails([c,p]);
 assert.deepEqual(detail(c,'Payment explanation').targets.map(t=>t.page),[1,2]);
 assert.deepEqual(detail(p,'Claim').targets.map(t=>t.page),[1,2]);
});
