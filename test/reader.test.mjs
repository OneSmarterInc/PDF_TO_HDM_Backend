import test from 'node:test';
import assert from 'node:assert/strict';
import {classify,isClaimInstructionPage,organize} from '../ocr/extract.mjs';
import {extractAccurate} from '../ocr/accuracy.mjs';
import {verifyDocument} from '../ocr/auto-verify.mjs';

test('recognizes a CMS claim instruction reverse without inventing claim fields',()=>{
 const text='REFERS TO GOVERNMENT PROGRAMS ONLY\n(PRIVACY ACT STATEMENT)\nMEDICAID PAYMENTS (PROVIDER CERTIFICATION)';
 const page=organize({text:'Partial OCR text'},{number:2,width:100,height:200,embeddedText:text});
 assert.equal(page.type,'Claim instructions');
 assert.equal(page.embeddedText,text);
 assert.equal(page.text,text);
 assert.equal(verifyDocument({pages:[page]}).issues.length,0);
 assert.equal(isClaimInstructionPage(text),true);
 const neuralReading={text:'Printed instructions',confidence:95,bbox:{x0:15,y0:20,x1:65,y1:30}};
 assert.deepEqual(extractAccurate([],{},page),extractAccurate([neuralReading],{},page));
 assert.equal(isClaimInstructionPage(''),false);
 assert.equal(isClaimInstructionPage("PATIENT'S NAME (Last Name)\n"+text),false);
 const front=organize({text:"HEALTH INSURANCE CLAIM FORM\nPATIENT’S NAME (Last Name)\n"+text},{number:1,width:100,height:200});
 assert.equal(front.type,'Professional claim');
});

test('separates professional, hospital and payment documents despite partial OCR headings',()=>{
  assert.equal(classify('HEALTH INSURANCE CLAIM FORM\nCALDWELL'),'Professional claim');
  assert.equal(classify('OCCURRENCE\nPAYER NAME\nDOCUMENT CONTROL NUMBER'),'Hospital claim');
  assert.equal(classify('MEDICARE\nCLAIM TOTALS\nGLOSSARY'),'Payment explanation');
  assert.equal(classify('Ordinary letter about a meeting'),'Document');
});
test('keeps complete text and page identity when no layout blocks are available',()=>{
  const text='Patient: Example\nCharge 200.00\nPayment 87.80\nUnreadable mark: ?';
  const p=organize({text,confidence:72},{number:4,width:100,height:200});
  assert.equal(p.number,4);assert.equal(p.text,text);assert.equal(p.sections[0].text,text);
});
test('preserves source values and flags low confidence without silently correcting them',()=>{
  const word={text:'1950',confidence:42,bbox:{x0:20,y0:20,x1:40,y1:28}};
  const p=organize({text:'1950',confidence:42,blocks:[{paragraphs:[{lines:[{text:'1950',words:[word]}]}]}]},{number:1,width:100,height:100});
  assert.equal(p.text,'1950');assert.deepEqual(p.uncertain[0].bbox,word.bbox);assert.equal(p.uncertain[0].confidence,42);
});
test('excludes vertical page-edge labels while retaining nearby patient values',()=>{
 const word=(text,x0,y0,x1,y1)=>({text,confidence:90,bbox:{x0,y0,x1,y1}});
 const words=[word('PATIENT AND INSURED INFORMATION',97,20,99,70),word('CALDWELL',62,20,90,22)];
 const p=organize({text:'HEALTH INSURANCE CLAIM',blocks:[{paragraphs:[{lines:[{words}]}]}]},{number:1,width:100,height:100});
 assert.equal(p.text,'CALDWELL');
});
