import {readRegion,templateTransform} from './accuracy.mjs';

// Supplementary readings are evidence only. Never add them to OCR voting or edit indices.
const professional=[
 ['Insured street',.61,.184,.93,.201],
 ['Insured city',.61,.215,.88,.234],['Insured state',.88,.215,.95,.234],
 ['Insured ZIP',.61,.248,.74,.262],['Insured phone',.74,.248,.95,.262],
 ['Insured date of birth',.61,.312,.765,.325],
 ['Patient signature',.04,.452,.41,.472],['Patient signature date',.44,.452,.55,.47],
 ['Insured signature',.615,.452,.94,.472],['ICD indicator',.511,.57,.56,.584],
 ['Box 30 (reserved, as printed)',.85,.85,.94,.871],
 ['Billing provider phone',.79,.869,.95,.884],
 ['Service facility name',.30,.889,.60,.902],['Billing provider name',.61,.884,.95,.895],
 ['Recipient name',.48,.012,.94,.029]
];
const hospital=[
 ['Facility name',.015,.013,.30,.03],['Billing name',.32,.013,.60,.03],
 ['Facility phone',.015,.06,.29,.075],['Payer mailing block',.048,.19,.32,.241],
 ['Taxonomy qualifier',.327,.905,.35,.921],['ICD indicator',.012,.818,.03,.829]
];
function pixelBox([left,top,right,bottom],page){
 return {x0:Math.max(0,left*page.width),y0:Math.max(0,top*page.height),
  x1:Math.min(page.width,right*page.width),y1:Math.min(page.height,bottom*page.height)};
}

export function glossaryBoxes(tokens,page){
 const heading=tokens.find(t=>/^GLOSSARY/i.test(t.text));
 if(!heading)return {};
 const boxes={};
 const rows=tokens.filter(t=>t.bbox.y0>=heading.bbox.y1&&t.bbox.y1<page.height*.80);
 for(const token of rows){
  const code=token.text.trim().toUpperCase().replace(/\.$/,'');
  if(!/^(?:[A-Z]{0,3}\d{1,3}|CO|PR|OA|PI)$/.test(code)||boxes[code])continue;
  const b=token.bbox;
  const text=rows.find(t=>t.bbox.x0>=b.x1&&Math.abs(t.bbox.y0+t.bbox.y1-b.y0-b.y1)<page.height*.012);
  boxes[code]=text?{x0:b.x0,x1:text.bbox.x1,y0:Math.min(b.y0,text.bbox.y0),y1:Math.max(b.y1,text.bbox.y1)}:b;
 }
 return boxes;
}

export function observe(tokens,page){
 const transform=templateTransform(tokens,page);
 const items=[];
 const regions=page.type==='Professional claim'?professional:page.type==='Hospital claim'?hospital:[];
 if(transform)for(const [label,...box] of regions){
  const {text}=readRegion(tokens,transform(box),page.width,page.height);
  if(!text||text.length>220)continue;
  const digits=text.replace(/\D/g,'');
  if(/phone/.test(label)&&digits.length!==10)continue;
  if(/ZIP/.test(label)&&![5,9].includes(digits.length))continue;
  if(/date/.test(label)&&![6,8].includes(digits.length))continue;
  if(/signature$/.test(label)&&!/^signature on file$/i.test(text))continue;
  if(/ICD/.test(label)&&!/^[09]$/.test(text))continue;
  if(/state/.test(label)&&!(/^[A-Z]{2}$/).test(text))continue;
  if(/reserved/.test(label)&&!/^\d+[. ]\d\d$/.test(text))continue;
  if(/qualifier/.test(label)&&!/^[A-Z]\d\.?$/.test(text))continue;
  items.push({label,value:text,bbox:pixelBox(transform(box),page),source:'Page OCR · verify'});
 }
 if(page.type==='Hospital claim'){
  // Preserve the comma separating name parts when the normalized field loses punctuation.
  const name=readRegion(tokens,[.03,.088,.35,.104],page.width,page.height).text;
  const parts=/^([A-Z '-]+?)\s*,\s*([A-Z'-]+)(?:\s+([A-Z]))?$/i.exec(name);
  if(parts)for(const [index,label] of ['Patient last name','Patient first name','Patient middle initial'].entries()){
   if(parts[index+1])items.push({label,value:parts[index+1],bbox:pixelBox([.03,.088,.35,.104],page),source:'Page OCR · verify'});
  }
 }
 if(page.type==='Payment explanation'){
  const provider=tokens.find(t=>/^PR[OQ][VY]IDER/i.test(t.text));
  if(provider){
   const header=tokens.filter(t=>t.bbox.x1<.44*page.width&&t.bbox.y0<provider.bbox.y1&&/^[a-z]{3}/i.test(t.text));
   const sender=header.find(t=>t.bbox.y1<provider.bbox.y0);
   const payee=header.find(t=>Math.abs(t.bbox.y0-provider.bbox.y0)<page.height*.012);
   if(sender)items.push({label:'Payer / administrator name',value:sender.text,bbox:sender.bbox,source:'Page OCR · verify'});
   if(payee&&payee!==sender)items.push({label:'Payee name',value:payee.text,bbox:payee.bbox,source:'Page OCR · verify'});
  }
 }
 for(const stamp of tokens.filter(t=>/^received$/i.test(t.text.trim())).slice(0,3)){
  const b=stamp.bbox;
  const date=tokens.find(t=>t.bbox.y0>=b.y1&&t.bbox.y0-b.y1<page.height*.055&&
   Math.abs(t.bbox.x0+t.bbox.x1-b.x0-b.x1)<page.width*.1&&
   /^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s+\d\s*\d?[\s-]+\d{4}$/i.test(t.text.trim()));
  if(date)items.push({label:'Received stamp',value:date.text,bbox:date.bbox,source:'Page OCR · verify'});
 }
 return items;
}
