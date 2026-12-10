import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {apiFetch,request,jsonOptions,useSession,Icon,Modal} from './shared.jsx';
import PdfViewer from './pdf-viewer.jsx';
import Batch, {batchHref} from './batch.jsx';
import {formatFieldDate} from '../../public/date-format.js';
import ellipsisIcon from '../../public/icons/ellipsis.svg?no-inline';
import switchIcon from '../../public/icons/repeat-2.svg?no-inline';
import undoIcon from '../../public/icons/undo-2.svg?no-inline';

const needsReview=f=>!f.manuallyConfirmed&&(f.verification?f.verification.status==='attention':!f.value&&!f.reviewed);
function Highlight({text='',query=''}){if(!query.trim())return text;const result=[],lower=text.toLowerCase(),q=query.trim().toLowerCase();let start=0,index;while((index=lower.indexOf(q,start))>=0){result.push(text.slice(start,index),<mark key={index}>{text.slice(index,index+q.length)}</mark>);start=index+q.length;}result.push(text.slice(start));return result;}
function FileInput({id,label,onFile,primary=false,disabled=false,multiple=false}){
 return <label className={(primary?'primary ':'')+'file-button'}><Icon name="upload" size={16}/>{label}
  <input id={id} type="file" aria-label={label} accept="application/pdf,.pdf" disabled={disabled} multiple={multiple}
   onChange={event=>{
    const files=Array.from(event.target.files);
    event.target.value='';
    onFile(multiple ? files : files[0]);
   }}/></label>;
}
function Welcome({onFiles}){
 const [drag,setDrag]=useState(false);
 return <section id="welcome"><h1>Upload PDFs</h1>
  <p className="intro">Extract claims and payment details, then review them beside the original PDF.</p>
  <div id="dropzone" className={'upload'+(drag?' drag':'')} onDragOver={event=>{event.preventDefault();setDrag(true);}}
   onDragLeave={()=>setDrag(false)} onDrop={event=>{event.preventDefault();setDrag(false);onFiles(Array.from(event.dataTransfer.files));}}>
   <div className="file-icon"><Icon name="files" size={24}/></div>
   <h2>Drop one or more PDFs here</h2><p>or select files from your computer</p>
   <FileInput id="file" label="Choose PDFs" primary multiple onFile={onFiles}/>
   <small>Up to 30 MB and 30 pages per PDF · English OCR</small>
  </div>
  <p className="privacy">Files are processed on this server and stay in My documents until you delete them.</p>
 </section>;
}
function Confirmation({file,onFile,onProcess,onCancel}){const [url,setUrl]=useState('');useEffect(()=>{const value=URL.createObjectURL(file);setUrl(value);return()=>URL.revokeObjectURL(value);},[file]);return <section id="confirmation" aria-labelledby="confirm-title"><div className="eyebrow">CHECK YOUR DOCUMENT</div><h1 id="confirm-title">Confirm your PDF</h1><p className="muted">Review the selected document below. Extraction starts only when you confirm.</p><div className="confirmation-file"><strong id="confirm-name">{file.name}</strong><span id="confirm-size">{(file.size/1024/1024).toFixed(2)} MB</span><a id="confirm-open" href={url||undefined} target="_blank" rel="noopener">Open PDF in a new tab ↗</a></div><iframe id="confirm-preview" src={url||undefined} title="Selected PDF preview"/><p className="muted">If the preview is unavailable, use Open PDF above to check your document.</p><div className="processing-actions"><button id="confirm-process" className="primary" autoFocus onClick={()=>onProcess(file)}>Confirm and process</button><FileInput id="confirm-file" label="Choose a different PDF" onFile={onFile}/><button id="confirm-back" onClick={onCancel}>Cancel</button></div></section>;}
function Processing({job,started,lastChange,statusUnavailable,onCancel,onReplace,onRetry}){
 const [now,setNow]=useState(Date.now());
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
 const failed=job.status==='error',queued=job.status==='queued';
 const seconds=Math.max(0,Math.floor((now-(Date.parse(job.created_at)||started))/1000));
 const verifying=job.verifyTotal&&job.message?.startsWith('Zooming');
 const modelReading=job.verifyTotal&&job.message?.match(/^Reading the field crops with (.+)…$/)?.[1];
 const fieldProgress=(verifying||modelReading)?(job.verified||0)/job.verifyTotal:0;
 const value=modelReading?95+4*fieldProgress:verifying?70+25*fieldProgress:job.total?Math.min(95,10+(job.completed||0)/job.total*60+(job.pageProgress||0)/100*20/job.total):undefined;
 const progressLabel=modelReading?`${modelReading} reading fields: ${job.verified||0} of ${job.verifyTotal}`:verifying?`Checking extracted fields: ${job.verified||0} of ${job.verifyTotal}`:job.message;
 return <section id="processing" aria-labelledby="processing-name">
  <div className="spinner" aria-hidden="true" hidden={failed||statusUnavailable}/>
  <div className="eyebrow">{failed?'DOCUMENT PROCESSING FAILED':queued?'IN THE PROCESSING QUEUE':job.id?'READING YOUR DOCUMENT':'UPLOADING YOUR PDF'}</div>
  <h1 id="processing-name">{job.name||'Document progress'}</h1>
  <p id="progress-label" role="status">{progressLabel}</p>
  <progress id="progress" hidden={failed||statusUnavailable} aria-label="Document processing progress" max="100" value={value}/>
  {!failed&&<p className="muted"><span id="elapsed">{Math.floor(seconds/60)}m {seconds%60}s elapsed</span> · {job.id?'Processing on this server':'Keep this page open until the upload finishes.'}</p>}
  {job.id&&!failed&&<p className="muted">You can keep using the portal and reopen this PDF from My documents.</p>}
  <p id="slow-note" className="notice" hidden={failed||statusUnavailable||now-lastChange<45000}>This step is taking longer than usual.</p>
  <div className="processing-actions">
   {job.id&&<a id="background-job" className="primary" href="/documents">{failed?'Back to My documents':'Continue in background'}</a>}
   <FileInput id="replace-file" label="Use another PDF" disabled={!job.id} onFile={onReplace}/>
   <button id="cancel-job" disabled={!job.id} onClick={onCancel}>{failed?'Remove failed upload':'Cancel processing'}</button>
   <button id="retry-job" hidden={!statusUnavailable} className="text-button" onClick={onRetry}>Retry status</button>
  </div>
 </section>;
}
export default function Reader(){
 const {confirm}=useSession(),[stage,setStage]=useState('welcome'),[pending,setPending]=useState(null),[doc,setDoc]=useState(null),[error,setError]=useState(''),[started,setStarted]=useState(Date.now()),[lastChange,setLastChange]=useState(Date.now());
 const [duplicate,setDuplicate] = useState(null);
 const [batch,setBatch] = useState(()=>new URLSearchParams(location.search).get('batch'));
 const [batchFiles,setBatchFiles] = useState([]);
 const [statusUnavailable,setStatusUnavailable] = useState(false);
 const active=useRef(null),timer=useRef(null),alive=useRef(true),lastStage=useRef(''),uploading=useRef(false),pollAttempt=useRef(0);
 function forgetDocument() {
  active.current = null;
  clearTimeout(timer.current);
  sessionStorage.removeItem('documentId');
  const url = new URL(location.href);
  if (url.searchParams.has('document')) {
   url.searchParams.delete('document');
   history.replaceState(history.state, '', url);
  }
  setDoc(null);
  setStatusUnavailable(false);
  setStage('welcome');
 }
 async function poll(id) {
  clearTimeout(timer.current);
  const check = ++pollAttempt.current;
  const isCurrent = () => alive.current && active.current === id && pollAttempt.current === check;
  try {
   const data = await request('/api/documents/'+id);
   if (!isCurrent()) return;
   setDoc(data);
   setStatusUnavailable(false);
   setError(data.status === 'error' ? data.message : '');
   if (data.status === 'complete') {
    setStage('results');
    return;
   }
   setStage('processing');
   if (data.status === 'error') return;
   const next = [data.message,data.completed,data.pageProgress,data.verified].join('|');
   if (next !== lastStage.current) {
    lastStage.current = next;
    setLastChange(Date.now());
   }
   timer.current = setTimeout(() => poll(id), 1000);
  } catch (error) {
   if (!isCurrent()) return;
   if (error.status === 404) forgetDocument();
   else {
    setDoc(doc => ({...doc,id,message:'Progress is temporarily unavailable. Retry status or check My documents.'}));
    setStatusUnavailable(true);
    setStage('processing');
    timer.current = setTimeout(() => poll(id), 5000);
   }
   setError(error.message);
  }
 }
 useEffect(()=>{alive.current=true;const previous=new URLSearchParams(location.search).get('document');if(previous){active.current=previous;sessionStorage.setItem('documentId',previous);setDoc({id:previous,message:'Loading document…'});setStage('processing');void poll(previous);}else sessionStorage.removeItem('documentId');return()=>{alive.current=false;clearTimeout(timer.current);};},[]);
 const uploadInProgress=stage==='processing'&&!doc?.id;
 useEffect(()=>{
  if(!uploadInProgress)return;
  const warn=event=>{if(uploading.current&&!active.current){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',warn);
  return()=>window.removeEventListener('beforeunload',warn);
 },[uploadInProgress]);
 function choose(file){if(!file||uploading.current)return;if(!/\.pdf$/i.test(file.name)||file.size>30*1024*1024||!file.size){setError('Choose a non-empty PDF under 30 MB.');return;}setError('');setPending(file);setStage('confirmation');}
 function chooseFiles(files) {
  if (files.length<2) {choose(files[0]);return;}
  setError('');
  setBatchFiles(files);
  setStage('batch');
 }
 function openDocument(id) {
  setDuplicate(null);
  setPending(null);
  active.current = id;
  sessionStorage.setItem('documentId',id);
  const url = new URL(location.href);
  url.searchParams.set('document',id);
  history.replaceState(history.state,'',url);
  setDoc(doc=>({...doc,id,message:'Loading document…'}));
  setStage('processing');
  return poll(id);
 }
 async function process(file, newCopy = false) {
  if (uploading.current) return;
  uploading.current = true;
  setDuplicate(null);
  setPending(null);
  setError('');
  setStarted(Date.now());
  setLastChange(Date.now());
  setDoc({name:file.name,message:'Uploading to the local reader…'});
  setStage('processing');
  try {
   const headers = {'Content-Type':'application/pdf','X-File-Name':encodeURIComponent(file.name)};
   if (newCopy) headers['X-Process-New-Copy'] = '1';
   const response = await apiFetch('/api/documents',{method:'POST',headers,body:file});
   const data = await response.json().catch(()=>null);
   if (response.status === 409 && data?.duplicate) {
    setDuplicate({file, saved:data.duplicate});
    setStage('welcome');
    return;
   }
   if (!response.ok || !data?.id) throw Error(data?.error || 'Could not upload the PDF. Please retry.');
   await openDocument(data.id);
  } catch (error) {
   setError(error.message);
   setStage('welcome');
  } finally {
   uploading.current = false;
  }
 }
 async function closeDocument(dirty) {
  const close = await confirm({
   title: 'Close this document?',
   message: 'You can reopen the saved document from My documents.'+(dirty?' Unsaved edits will be lost.':''),
   confirmLabel: 'Close document',
  });
  if (!close) return;
  forgetDocument();
  setError('');
 }
 async function clear(){const failed=doc?.status==='error';if(!await confirm({title:failed?'Remove failed upload?':'Cancel processing?',message:failed?'This upload will be removed from My documents.':'Processing will stop and this upload will be removed. You can upload another PDF afterward.',confirmLabel:failed?'Remove upload':'Cancel processing',danger:true}))return false;try{if(active.current){const r=await apiFetch('/api/documents/'+active.current,{method:'DELETE'});if(!r.ok&&r.status!==404)throw Error((await r.json()).error||'Could not cancel. Please retry.');}forgetDocument();setError('');return true;}catch(e){setError(e.message);return false;}}
 if (batch || stage==='batch') return <main className="portal-main">
  <Batch files={batchFiles} savedId={batch} onBack={()=>{setBatch(null);setBatchFiles([]);setStage('welcome');}}/>
 </main>;
 return <><main>{stage==='welcome'&&<Welcome onFiles={chooseFiles}/>} {stage==='confirmation'&&pending&&<Confirmation file={pending} onFile={choose} onProcess={process} onCancel={()=>{setPending(null);setStage('welcome');}}/>}{stage==='processing'&&<Processing job={doc||{}} started={started} lastChange={lastChange} statusUnavailable={statusUnavailable} onCancel={()=>clear()} onRetry={()=>{setError('');if(active.current)void poll(active.current);}} onReplace={async file=>{if(!file)return;if(!/\.pdf$/i.test(file.name)||file.size>30*1024*1024||!file.size){setError('Choose a non-empty PDF under 30 MB.');return;}if(await clear())choose(file);}}/>}<div id="error" role="alert" hidden={!error}>{error}</div>{stage==='results'&&doc&&<Results key={doc.id} doc={doc} setDoc={setDoc} error={setError} onClose={closeDocument}/>}</main><footer>PDF Extractor HDM <span>Read the details. Keep the context.</span></footer>
 {duplicate&&<Modal className="portal-confirm duplicate-dialog" labelledBy="duplicate-title" describedBy="duplicate-description" onClose={()=>setDuplicate(null)}>
  <h2 id="duplicate-title">This PDF is already in My documents</h2>
  <p className="duplicate-filename">{duplicate.saved.name}</p>
  <p id="duplicate-description">Open the saved copy to keep your results and edits, or run OCR again on a separate copy.</p>
  <div className="duplicate-actions">
   <button type="button" className="primary" autoFocus onClick={()=>openDocument(duplicate.saved.id)}>Open saved copy</button>
   <button type="button" onClick={()=>process(duplicate.file,true)}>Process a new copy</button>
   <button type="button" className="duplicate-cancel" onClick={()=>setDuplicate(null)}>Cancel</button>
  </div>
 </Modal>}</>;
}
function Field({field,pi,fi,draft,editing,saving,selected,onSelect,onEdit,onChange,onConfirm}){
 const key=pi+':'+fi,value=draft?.value??formatFieldDate(field.value??'',field.label),input=useRef(null),wasEditing=useRef(false);
 useEffect(()=>{if(editing&&!wasEditing.current)input.current?.focus();wasEditing.current=editing;},[editing]);
 const label=value||(field.blankConfirmed?'Blank (optional)':'Not reliably read');
 const status=draft?'Unsaved change':needsReview(field)?(field.ocrComparison?.agreed===false?'Needs review':'Needs attention'):field.reviewed?'Reviewed':field.blankConfirmed?'Blank (optional)':field.value?'Extracted':'Needs review';
 const canConfirm=needsReview(field)&&(Boolean(field.value)||field.blankConfirmed)&&!draft&&!editing;
 const confirmedWarning=field.manuallyConfirmed&&field.verification?.status==='attention';
 const props={ref:input,id:'entry-'+key,value,hidden:!editing,disabled:saving,placeholder:'Not reliably read',onFocus:()=>onSelect(false),onChange:e=>onChange(e.target.value)};
 return <div className={'edit-field'+(selected?' selected-field':'')+(needsReview(field)?' verification-issue':'')}><label htmlFor={'entry-'+key}>{field.label}</label><div className={'field-control'+(canConfirm?' with-confirm':'')}><button type="button" className="field-display" hidden={editing} onClick={()=>onSelect()} aria-label={`${field.label}: ${label}. Show in original`}>{label}</button>{field.kind==='checkbox'?<select {...props}><option value="">Choose an option</option><option>None selected</option>{(field.options||[]).map(o=><option key={o.label}>{o.label}</option>)}</select>:field.value?.includes('\n')||/address|facility/i.test(field.label)?<textarea {...props} rows={2} maxLength={4000}/>:<input {...props} type="text" maxLength={4000}/>}<button type="button" className="field-edit-button" disabled={saving||!onEdit} aria-label={`${editing?'Finish editing':'Edit'} ${field.label}`} title={editing?'Finish editing':'Edit field'} onClick={onEdit}><Icon name={editing?'check':'pencil'} size={16}/></button>{canConfirm&&<button type="button" className="field-edit-button field-confirm-button" disabled={saving} title="Confirm as correct" aria-label={`Confirm ${field.label} as correct`} onClick={onConfirm}><Icon name="check" size={16}/></button>}</div><small title={field.verification?.messages?.join(' ')}>{status}{confirmedWarning&&<span className="field-confirm-warning"> · Automatic warning</span>}</small>{field.ocrComparison?.agreed===false&&<details><summary>Compare OCR readings</summary><ul>{field.ocrComparison.readings.map(reading=><li key={reading.reader}><strong>{reading.reader}</strong> <span>{reading.state==='read'?(reading.text||'Blank'):reading.state==='unreadable'?'Unreadable':'Unavailable'}</span></li>)}</ul></details>}</div>;
}
function ReviewIconButton({label,icon,iconUrl,className='',...props}){
 return <button type="button" className={'review-icon '+className} title={label} aria-label={label} {...props}>
  {iconUrl?<img src={iconUrl} width="18" height="18" alt=""/>:<Icon name={icon} size={18}/>}
 </button>;
}

function ReviewDivider({value,onChange,onFinish}){
 const drag=useRef(null);
 const resize=value=>onChange(Math.round(Math.min(65,Math.max(35,value))));
 return <div className="review-divider" role="separator" tabIndex={0} aria-orientation="vertical"
  aria-label="Resize extracted fields and PDF panes" aria-valuemin={35} aria-valuemax={65} aria-valuenow={value}
  aria-valuetext={value+'% extracted fields'} title="Drag to resize panes"
  onPointerDown={event=>{
   if(event.button!==0||drag.current)return;
   const handle=event.currentTarget;
   drag.current={id:event.pointerId,x:event.clientX,value,width:handle.parentElement.clientWidth};
   handle.setPointerCapture(event.pointerId);
  }}
  onPointerMove={event=>{
   const start=drag.current;
   if(start?.id===event.pointerId)resize(start.value+(event.clientX-start.x)*100/start.width);
  }}
  onLostPointerCapture={()=>{drag.current=null;onFinish();}}
  onKeyDown={event=>{
   const step=event.shiftKey?10:2;
   const target={ArrowLeft:value-step,ArrowRight:value+step,Home:35,End:65}[event.key];
   if(target===undefined)return;
   event.preventDefault();
   resize(target);
   onFinish();
  }}><span/></div>;
}

function Results({doc,setDoc,error,onClose}){
 const {confirm,setLeaveWarning}=useSession(),[selected,setSelected]=useState(-1),[mode,setMode]=useState('organized'),[query,setQuery]=useState(''),[reviewOnly,setReviewOnly]=useState(false),[drafts,setDrafts]=useState({}),[editing,setEditing]=useState(null),[editAll,setEditAll]=useState(false),[saving,setSaving]=useState(false),[exporting,setExporting]=useState(false),[raw,setRaw]=useState(false),[sourceIndex,setSourceIndex]=useState(0),[sourceOpen,setSourceOpen]=useState(true),[sourceSelection,setSourceSelection]=useState(null),[selectedField,setSelectedField]=useState(null),[mobileSource,setMobileSource]=useState(false);
 const menu=useRef(null),operation=useRef(false),count=Object.keys(drafts).length;
 const fieldsPane=useRef(null),mobileScroll=useRef(null);
 const [batchDocuments,setBatchDocuments]=useState([]);
 const [fieldsShare,setFieldsShare]=useState(52),[resizeRevision,setResizeRevision]=useState(0);
 useLayoutEffect(()=>{
  if(mobileSource||mobileScroll.current===null||!fieldsPane.current)return;
  const {top,focus}=mobileScroll.current;
  fieldsPane.current.scrollTop=top;
  if(focus)fieldsPane.current.querySelector('.selected-field .field-display:not([hidden])')?.focus({preventScroll:true});
  mobileScroll.current=null;
 },[mobileSource]);
 function openMobileSource(){
  if(!mobileSource&&window.matchMedia('(max-width: 760px)').matches){
   mobileScroll.current={top:fieldsPane.current?.scrollTop||0,focus:false};
  }
  setMobileSource(true);
 }
 useEffect(()=>{
  if(!doc.batch_id)return;
  const controller=new AbortController();
  let timer;
  async function loadBatch(){
   try{
    const result=await request('/api/documents?batch='+encodeURIComponent(doc.batch_id),{signal:controller.signal});
    if(controller.signal.aborted)return;
    setBatchDocuments(result.rows);
    if(result.rows.some(row=>['queued','processing'].includes(row.status)))timer=setTimeout(loadBatch,3000);
   }catch{
    if(!controller.signal.aborted)timer=setTimeout(loadBatch,5000);
   }
  }
  void loadBatch();
  return()=>{controller.abort();clearTimeout(timer);};
 },[doc.batch_id]);
 useEffect(() => {
  if (!count && !saving) return;
  const warnOnUnload = event => {
   event.preventDefault();
   event.returnValue = '';
  };
  window.addEventListener('beforeunload', warnOnUnload);
  return () => window.removeEventListener('beforeunload', warnOnUnload);
 }, [count, saving]);
 useEffect(()=>{setLeaveWarning(()=>saving?'Changes are still being saved. Wait for saving to finish before leaving.':count?'Your unsaved document edits will be lost. Save them first if you want to keep them.':'');return()=>setLeaveWarning(()=>'');},[count,saving]);
 useEffect(()=>{
  const close=e=>{
   document.querySelectorAll('#results .review-popover[open]').forEach(details=>{
    if(!details.contains(e.target))details.open=false;
   });
  };
  document.addEventListener('click',close);
  return()=>document.removeEventListener('click',close);
 },[]);
 function escapePopover(event){
  if(event.key!=='Escape'||!event.currentTarget.open)return;
  event.preventDefault();
  event.currentTarget.open=false;
  event.currentTarget.querySelector('summary').focus();
 }
 function choosePage(index){setSelected(index);setReviewOnly(false);if(index>=0)setSourceIndex(index);setSourceSelection(null);setSourceOpen(true);}
 function revealSource(pi,label,box,showMobile=true){
  setSourceIndex(pi);
  const page=doc.pages[pi];
  const validBox=page?.width>0&&page.height>0&&box&&[box.x0,box.y0,box.x1,box.y1].every(Number.isFinite)&&box.x1>box.x0&&box.y1>box.y0;
  setSourceSelection({page:pi,label,box:validBox?box:null});
  setSourceOpen(true);
  if(showMobile)openMobileSource();
 }
 function selectField(pi,fi,field,showMobile=true){
  setSelectedField(pi+':'+fi);
  revealSource(pi,field.label,field.bbox,showMobile);
 }
 function change(pi,fi,value){const key=pi+':'+fi;setDrafts(old=>{const next={...old};if(value===formatFieldDate(doc.pages[pi].fields[fi].value??'',doc.pages[pi].fields[fi].label))delete next[key];else next[key]={page:pi,field:fi,value};return next;});}
 async function save(){if(operation.current||!count)return;operation.current=true;setSaving(true);let current=doc;try{for(const [key,change] of Object.entries(drafts)){const result=await request('/api/documents/'+doc.id,jsonOptions('PATCH',{...change,version:current.version||0}));current={...current,version:result.version,pages:result.pages,verification:result.verification};setDoc(current);setDrafts(old=>{const next={...old};delete next[key];return next;});}setEditAll(false);setEditing(null);error('');}catch(e){error(e.message+' Unsaved changes have been kept.');}finally{setSaving(false);operation.current=false;}}
 async function confirmField(pi, fi, field) {
  if (operation.current) return;
  operation.current = true;
  selectField(pi, fi, field, false);
  try {
   if (!await confirm({
    title: 'Confirm this field?',
    message: field.label + ': ' + (field.value || 'Blank') + '. Confirm that it matches the original PDF.',
    confirmLabel: 'Confirm as correct',
   })) return;
   setSaving(true);
   const result = await request('/api/documents/'+doc.id,jsonOptions('PATCH',{
    page:pi, field:fi, confirm:true, version:doc.version,
   }));
   setDoc({...doc,version:result.version,pages:result.pages,verification:result.verification});
   error('');
  } catch (failure) {
   error(failure.message);
  } finally {
   setSaving(false);
   operation.current = false;
  }
 }
 async function discard(){if(saving||!await confirm({title:'Discard changes?',message:'Your unsaved edits will be lost. Saved document information will remain unchanged.',confirmLabel:'Discard changes',danger:true}))return;setDrafts({});setEditing(null);setEditAll(false);}
 async function download(format){if(operation.current||count)return;operation.current=true;setExporting(true);error('');if(menu.current)menu.current.open=false;try{let blob;if(format==='xlsx'){const response=await apiFetch(`/api/documents/${doc.id}/export.xlsx?raw=${raw?'1':'0'}`);if(!response.ok)throw Error((await response.json()).error);blob=await response.blob();}else{await request(`/api/documents/${doc.id}/exports/${format}`,{method:'POST'});const pages=raw?doc.pages:doc.pages.map(p=>({number:p.number,type:p.type,fields:(p.fields||[]).map(f=>({group:f.group,label:f.label,value:f.value,status:f.status})),serviceLines:p.serviceLines,explanations:p.explanations,warnings:p.warnings}));const text=format==='json'?JSON.stringify({filename:doc.name,pages},null,2):`${doc.name}\n\n`+doc.pages.map(p=>`PAGE ${p.number} — ${p.type}\n${(p.fields||[]).map(f=>`${f.label}: ${f.value||(f.reviewed||f.blankConfirmed?'':'Needs review')}`).join('\n')}\n${raw?'\nPAGE TEXT\n'+p.text:''}\n`).join('\n');blob=new Blob([text],{type:format==='json'?'application/json':'text/plain;charset=utf-8'});}const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=doc.name.replace(/\.pdf$/i,'')+'.'+format;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){error(e.message||'Export failed. Please try again.');}finally{setExporting(false);operation.current=false;}}
 const fields=doc.pages.flatMap(p=>p.fields||[]),v=doc.verification,q=query.trim().toLowerCase();
 const shown=doc.pages.map((page,pi)=>({page,pi,fields:(page.fields||[]).map((field,fi)=>({field,fi})).filter(({field:f})=>(!reviewOnly||needsReview(f))&&(!q||[f.group,f.label,f.value,formatFieldDate(f.value,f.label)].join(' ').toLowerCase().includes(q))),explanation:page.explanations&&!reviewOnly&&(!q||page.explanations.toLowerCase().includes(q))})).filter(p=>(selected<0||p.pi===selected)&&((!q&&!reviewOnly)||p.fields.length||p.explanation));
 const disabled=!!count||saving||exporting;
 return <section id="results">
  <div className="result-heading review-heading">
   <div className="review-document-info">
    <h1 id="filename">{doc.name}</h1>
    <p id="document-meta">{doc.pages.length} pages · {doc.reviewApplied?'Saved review of this exact PDF · Checked against original':'English OCR · All original pages included'}</p>
    <div className="review-context">
     {doc.batch_id&&<nav className="review-batch-navigation" aria-label="Batch documents">
      <a className="action-button" href={batchHref(doc.batch_id)}><Icon name="files" size={16}/>View batch</a>
      <details className="export-menu review-popover review-switch" onKeyDown={escapePopover}>
       <summary aria-label="Switch document"><img src={switchIcon} width="16" height="16" alt=""/>Switch document</summary>
       <ul>{batchDocuments.map(row=>{
        const current=row.id===doc.id;
        return <li key={row.id}>
         {current?<span className="review-document-option" aria-current="page"><Icon name="file-text" size={16}/><span>{row.name}</span><small>Current</small></span>
          :row.status==='complete'?<a className="review-document-option" href={'/portal?document='+row.id}><Icon name="file-text" size={16}/><span>{row.name}</span></a>
          :<span className="review-document-option"><Icon name="file-text" size={16}/><span>{row.name}</span><small>{row.status==='error'?'Failed':row.status==='processing'?'Processing':'Queued'}</small></span>}
        </li>;
       })}</ul>
      </details>
     </nav>}
     <span id="edit-status" role="status">{saving?'Saving changes…':count?count+' unsaved changes':'All changes saved'}</span>
    </div>
   </div>
   <div className="review-actions" aria-label="Document actions">
    <div className="review-action-group" aria-label="Editing actions" role="group">
     <ReviewIconButton id="edit-all" label={editAll?'Finish editing':'Edit all'} icon={editAll?'check':'pencil'} disabled={saving} onClick={()=>{setEditAll(!editAll);setEditing(null);}}/>
     <ReviewIconButton id="discard-edits" label="Discard changes" iconUrl={undoIcon} disabled={!count||saving} onClick={discard}/>
     <ReviewIconButton id="save-edits" label="Save changes" icon="save" disabled={!count||saving} onClick={save}/>
    </div>
    <div className="review-action-group" aria-label="Export and document actions" role="group">
     <ReviewIconButton id="download-excel" className="primary" label={exporting?'Preparing export':'Export Excel'} icon="download" disabled={disabled} onClick={()=>download('xlsx')}/>
     <details ref={menu} className="export-menu review-popover" onKeyDown={escapePopover}>
      <summary className="review-icon" aria-label="More exports" title="More exports"><img src={ellipsisIcon} width="18" height="18" alt=""/></summary>
      <div><button id="download-text" disabled={disabled} onClick={()=>download('txt')}>Text file</button><button id="download-json" disabled={disabled} onClick={()=>download('json')}>JSON file</button><label><input type="checkbox" id="include-raw" checked={raw} onChange={e=>setRaw(e.target.checked)}/> Include raw OCR</label></div>
     </details>
     <ReviewIconButton id="reset" label="New document" icon="plus" disabled={saving||exporting} onClick={()=>onClose(!!count)}/>
    </div>
   </div>
  </div>
  <div className="summary-strip" aria-label="Document summary">
   {[['Pages','pages',doc.pages.length],['Extracted fields','fields',fields.length],['Service lines','services',doc.pages.reduce((n,p)=>n+(p.serviceLines?.length||0),0)]].map(([label,id,value])=><div key={id}><span>{label}</span><strong id={'stat-'+id}>{value}</strong></div>)}
   {v?.issues?.length?<details className="review-issues review-popover" onKeyDown={escapePopover}>
    <summary title="Show issues"><span>Needs review</span><strong id="stat-review">{fields.filter(needsReview).length}</strong><Icon name="chevron-down" size={14}/></summary>
    <ul>{v.issues.map((issue,i)=>{
     const pi=doc.pages.findIndex(p=>p.number===issue.page);
     const field=doc.pages[pi]?.fields[issue.field];
     return <li key={i}><button type="button" onClick={event=>{
      event.currentTarget.closest('details').open=false;
      if(pi<0)return;
      choosePage(pi);
      setMode('organized');
      if(field)selectField(pi,issue.field,field);
     }}>Page {issue.page}: {field?.label||'Page check'} — {issue.message}</button></li>;
    })}</ul>
   </details>:<div><span>Needs review</span><strong id="stat-review">{fields.filter(needsReview).length}</strong></div>}
  </div>

 <div className="review-mobile-switch" aria-label="Review pane">
  <button type="button" aria-pressed={!mobileSource} onClick={()=>setMobileSource(false)}>Extracted fields</button>
  <button type="button" aria-pressed={mobileSource} onClick={()=>{setSourceOpen(true);openMobileSource();}}>Original PDF</button>
 </div>
 <div className={'workspace'+(sourceOpen&&doc.pages.length?' with-source':'')+(mobileSource?' mobile-source-active':'')} style={{'--fields-share':fieldsShare+'%'}}><div className="review-fields-pane" ref={fieldsPane}><div className="review-fields-controls"><div className="review-fields-heading"><h2>Extracted fields</h2></div><aside><label className="search-label" htmlFor="search">Search this document</label><input id="search" type="search" placeholder="Name, code, amount…" value={query} onChange={e=>{setQuery(e.target.value);setSelected(-1);}}/><label className="review-filter"><input id="review-only" type="checkbox" checked={reviewOnly} onChange={e=>{setReviewOnly(e.target.checked);setSelected(-1);}}/> Needs attention only</label><p id="search-count" aria-live="polite">{shown.reduce((n,p)=>n+p.fields.length,0)} fields shown</p><div className="eyebrow">PAGES</div><nav id="page-nav" aria-label="Document pages"><button className={selected===-1?'active':''} aria-current={selected===-1?'page':undefined} onClick={()=>choosePage(-1)}>All pages</button>{doc.pages.map((page,i)=><button key={page.number} className={selected===i?'active':''} aria-current={selected===i?'page':undefined} onClick={()=>choosePage(i)}>Page {page.number}<small>{page.type}</small>{q&&[page.text,...(page.fields||[]).map(f=>f.label+' '+f.value),page.explanations||''].join(' ').toLowerCase().includes(q)&&<small>Matching text</small>}</button>)}</nav></aside></div>
 <article><div className="page-heading"><div><span id="page-label" className="eyebrow">{selected<0?'DOCUMENT OVERVIEW':`PAGE ${selected+1} OF ${doc.pages.length}`}</span><h2 id="page-type">{mode==='text'&&selected>=0?doc.pages[selected].type:'Editable extracted data'}</h2></div><button id="source-toggle" hidden={sourceOpen} onClick={()=>{setSourceOpen(true);openMobileSource();}}>Show original ↗</button></div><div className="tabs" role="tablist" aria-label="Reading mode" hidden={selected<0}><button role="tab" aria-selected={mode==='organized'} id="organized-tab" onClick={()=>setMode('organized')}>Organized view</button><button role="tab" aria-selected={mode==='text'} id="text-tab" onClick={()=>setMode('text')}>Page text</button></div>
 <div id="page-content">{selected>=0&&mode==='text'?<><p className="notice">Raw OCR is retained for reference. Use the organized view for reviewed values.</p><pre><Highlight query={query} text={doc.pages[selected].text||'No readable text detected. Please check the original page.'}/></pre></>:shown.length?shown.map(({page,pi,fields:entries,explanation})=><section className="overview-page" key={pi}><div className="overview-heading"><h3>Page {page.number} · {page.type}</h3></div>{(page.warnings||[]).map((w,i)=><p className="notice" key={i}>{w}</p>)}{entries.length?[...new Set(entries.map(({field})=>field.group))].map(group=><fieldset className="edit-group" key={group}><legend>{group}</legend><div className="edit-grid">{entries.filter(({field})=>field.group===group).map(({field,fi})=>{const key=pi+':'+fi;return <Field key={key} field={field} pi={pi} fi={fi} draft={drafts[key]} editing={editAll||editing===key} saving={saving} selected={selectedField===key} onSelect={showMobile=>selectField(pi,fi,field,showMobile)} onEdit={editAll?null:()=>setEditing(editing===key?null:key)} onChange={value=>change(pi,fi,value)} onConfirm={()=>confirmField(pi,fi,field)}/>;})}</div></fieldset>):<p className="muted">No structured fields on this page. Open the page to read its full text.</p>}{explanation&&<details className="content-section"><summary>Payment explanations</summary><pre><Highlight query={query} text={page.explanations}/></pre></details>}</section>):<p className="empty">No fields match your filters.</p>}</div>
 {selected>=0&&mode==='text'&&<details id="review"><summary id="review-label">Advanced: low-confidence words in full-page OCR</summary><p>These words had low OCR confidence. Select one to locate it in the original.</p><div id="review-words">{(doc.pages[selected].uncertain||[]).map((word,i)=><button key={i} title={`OCR confidence: ${word.confidence}%`} onClick={()=>revealSource(selected,word.text,word.bbox)}>{word.text}</button>)}</div></details>}</article></div>
 {sourceOpen&&doc.pages.length>0&&<ReviewDivider value={fieldsShare} onChange={setFieldsShare} onFinish={()=>setResizeRevision(value=>value+1)}/>}
 <PdfViewer doc={doc} sourceIndex={sourceIndex} selection={sourceSelection} open={sourceOpen} mobileSource={mobileSource} onPage={choosePage} resizeRevision={resizeRevision}
  onBackToFields={()=>{if(mobileScroll.current)mobileScroll.current.focus=true;setMobileSource(false);}}
  onClose={()=>{setSourceOpen(false);setMobileSource(false);}}/></div></section>;
}
