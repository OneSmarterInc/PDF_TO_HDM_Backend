import {organize,getLines} from './extract.mjs';
import {extractAccurate} from './accuracy.mjs';
import {formVersion} from '../excel/data.mjs';

// Layout evidence is not a reader vote. Only anchored professional forms can
// enter this path; unknown/scanned layouts fall back to the page readers.
export function locatePriorityFields(page,tokens,text=page.embeddedText,{embedded=false,allFields=false}={}){
  const data={text,blocks:[]};
  const organized=organize(data,page);
  if(organized.type!=='Professional claim')return null;
  const headings=(tokens||[]).filter(t=>typeof t.text==='string'&&t.bbox&&['x0','y0','x1','y1'].every(k=>Number.isFinite(t.bbox[k]))&&t.bbox.y1-t.bbox.y0<page.height*.03)
    .map(t=>({...t,text:t.text.split(/\r?\n/)[0]}));
  // Headings establish alignment; word boxes discover populated fields. Their
  // text is location evidence only and is never published as a reader vote.
  const values=embedded?(page.layoutValueTokens||[]):tokens||[];
  const anchors=headings.filter(t=>/^(?:2PATIENT|4INSURED|25FEDERAL)/.test(t.text.toUpperCase().replace(/[^A-Z0-9]/g,'')));
  const result=extractAccurate([...anchors,...values],data,{...organized,locatingFields:true});
  const priority=['Patient name','Date of birth','Address'].map(label=>
    result.fields.find(f=>f.group==='Patient'&&f.label===label));
  const fields=allFields?[...priority,...result.fields.filter(f=>!priority.includes(f))]:priority;
  if(fields.some(f=>!f||f.bbox.x0<0||f.bbox.y0<0||f.bbox.x1>page.width||f.bbox.y1>page.height))return null;
  // PDF glyph bounds are tighter than OCR heading boxes. Include a small
  // margin above early crops so ascenders/date digits are not clipped.
  if(embedded)for(const field of fields)if(field.label==='Date of birth')field.bbox={...field.bbox,y0:Math.max(0,field.bbox.y0-page.height*.002)};
  return {...organized,fields,warnings:[],checkboxRequests:allFields?result.checkboxRequests:[],serviceLines:allFields?result.serviceLines:[]};
}

export function tesseractLayoutTokens(data){
  return getLines(data?.blocks).flatMap(line=>[
    ...(/^(?:2PATIENT|4INSURED|25FEDERAL)/.test((line.text||'').toUpperCase().replace(/[^A-Z0-9]/g,''))
      ?[{text:line.text,confidence:line.confidence||0,bbox:line.bbox}]:[]),...(line.words||[])]);
}

// Reliable searchable form geometry can locate fields without another whole-
// page neural reading. These tokens are layout hints, never a RapidOCR vote:
// every resulting text field must still pass the independent crop readers.
export function embeddedCoverageLayout(page){
  if(page.rotationDegrees || !page.embeddedText?.trim() || !page.layoutValueTokens?.length)return null;
  const mapped=locatePriorityFields(page,page.layoutTokens,page.embeddedText,{embedded:true,allFields:true});
  // The legacy coverage mapper probes both PDF geometry and Tesseract for
  // populated service rows. Other form mappers still require page neural OCR.
  if(!mapped||formVersion(mapped)!=='08/05')return null;
  return {mapped,tokens:[...page.layoutTokens,...page.layoutValueTokens]};
}

export function rapidSingleLineField(page,field){
  return page.type==='Professional claim'&&field.group==='Patient'&&field.label==='Address';
}

// A cached page-provider failure will not improve through another crop pass.
// Publish the completed comparison for human review without accepting its value.
export function completedFieldReady(field,model){
  return !field.earlyLocated||!field.ocrComparison.needsReview||
    (model?.source==='page'&&model.state==='unavailable');
}

export function mergeLocatedPage(early,full){
  const identity=f=>JSON.stringify([f.group,f.label]);
  const existing=new Set(early.fields.map(identity));
  // Preserve stable indexes and already published reader evidence.
  const fields=[...early.fields.map(field=>{
    const mapped=full.fields.find(f=>identity(f)===identity(field));
    return mapped&&field.ocrComparison?.needsReview&&field.fieldReady!==true
      ? {...mapped,earlyComparison:field.ocrComparison,recheckEarlyField:true} : Object.assign(field,{fieldReady:field.backgroundVerification==='complete'});
  }),...full.fields.filter(f=>!existing.has(identity(f)))];
  Object.assign(early,full,{fields});
  return early;
}
