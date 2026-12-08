import React,{useEffect,useRef,useState} from 'react';
import {apiFetch,request,jsonOptions,useSession,Icon,Modal} from './shared.jsx';
import {formatFieldDate} from '../../public/date-format.js';

const needsReview=f=>!f.manuallyConfirmed&&(f.verification?f.verification.status==='attention':!f.value&&!f.reviewed);
function Highlight({text='',query=''}){if(!query.trim())return text;const result=[],lower=text.toLowerCase(),q=query.trim().toLowerCase();let start=0,index;while((index=lower.indexOf(q,start))>=0){result.push(text.slice(start,index),<mark key={index}>{text.slice(index,index+q.length)}</mark>);start=index+q.length;}result.push(text.slice(start));return result;}
function FileInput({id,label,onFile,primary=false,disabled=false}){return <label className={(primary?'primary ':'')+'file-button'}>{label}<input id={id} type="file" accept="application/pdf,.pdf" disabled={disabled} onChange={e=>{onFile(e.target.files[0]);e.target.value='';}}/></label>;}
function Welcome({onFile}){const [drag,setDrag]=useState(false);return <section id="welcome"><div className="eyebrow">LESS PAPERWORK. MORE CLARITY.</div><h1>Clear data.<br/><em>Less paperwork.</em></h1><p className="intro">Turn scanned claims and payment statements into an organized reading view. Every page, with the original close at hand.</p><div id="dropzone" className={'upload'+(drag?' drag':'')} onDragOver={e=>{e.preventDefault();setDrag(true);}} onDragLeave={()=>setDrag(false)} onDrop={e=>{e.preventDefault();setDrag(false);onFile(e.dataTransfer.files[0]);}}><div className="file-icon">↥</div><h2>Drop your PDF here</h2><p>or select a document from your computer</p><FileInput id="file" label="Choose PDF" primary onFile={onFile}/><small>PDF files · Up to 30 MB · Up to 30 pages · English OCR</small></div><div className="features">{[['Read every page','Scans and text PDFs, in one simple workflow.'],['Find what matters','Separate patient, service and payment sections.'],['Check the source','Compare extracted content with the original.']].map(([title,text],i)=><div key={title}><b>0{i+1} <span>{title}</span></b><p>{text}</p></div>)}</div><p className="privacy">Documents are processed on this server and stay in My documents until you delete them. Document content is not sent to an external AI service.</p></section>;}
function Confirmation({file,onFile,onProcess,onCancel}){const [url,setUrl]=useState('');useEffect(()=>{const value=URL.createObjectURL(file);setUrl(value);return()=>URL.revokeObjectURL(value);},[file]);return <section id="confirmation" aria-labelledby="confirm-title"><div className="eyebrow">CHECK YOUR DOCUMENT</div><h1 id="confirm-title">Confirm your PDF</h1><p className="muted">Review the selected document below. Extraction starts only when you confirm.</p><div className="confirmation-file"><strong id="confirm-name">{file.name}</strong><span id="confirm-size">{(file.size/1024/1024).toFixed(2)} MB</span><a id="confirm-open" href={url||undefined} target="_blank" rel="noopener">Open PDF in a new tab ↗</a></div><iframe id="confirm-preview" src={url||undefined} title="Selected PDF preview"/><p className="muted">If the preview is unavailable, use Open PDF above to check your document.</p><div className="processing-actions"><button id="confirm-process" className="primary" autoFocus onClick={()=>onProcess(file)}>Confirm and process</button><FileInput id="confirm-file" label="Choose a different PDF" onFile={onFile}/><button id="confirm-back" onClick={onCancel}>Cancel</button></div></section>;}
function Processing({job,started,lastChange,onCancel,onReplace,onRetry}){const [now,setNow]=useState(Date.now());useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);const failed=job.status==='error',seconds=Math.max(0,Math.floor((now-started)/1000)),verifying=job.verifyTotal&&job.message?.startsWith('Zooming');const value=verifying?70+25*(job.verified||0)/job.verifyTotal:job.total?Math.min(95,10+(job.completed||0)/job.total*60+(job.pageProgress||0)/100*20/job.total):undefined;return <section id="processing" aria-live="polite"><div className="spinner" hidden={failed}/><div className="eyebrow">{failed?'DOCUMENT PROCESSING FAILED':'READING YOUR DOCUMENT'}</div><h1 id="processing-name">{job.name}</h1><p id="progress-label">{verifying?`Checking extracted fields: ${job.verified||0} of ${job.verifyTotal}`:job.message}</p><progress id="progress" hidden={failed} aria-label="Document processing progress" max="100" value={value}/><p className="muted"><span id="elapsed" aria-live="off">{Math.floor(seconds/60)}m {seconds%60}s elapsed</span> · Processing on this server</p><p id="slow-note" className="notice" hidden={failed||now-lastChange<45000}>This step is taking longer. Detailed checks can take time; you can cancel or choose another PDF at any point.</p><div className="processing-actions"><button id="cancel-job" disabled={!job.id} onClick={onCancel}>Cancel processing</button><FileInput id="replace-file" label="Use another PDF" primary disabled={!job.id} onFile={onReplace}/><button id="retry-job" hidden={failed} className="text-button" onClick={onRetry}>Retry status</button></div></section>;}
export default function Reader(){
 const {confirm}=useSession(),[stage,setStage]=useState('welcome'),[pending,setPending]=useState(null),[doc,setDoc]=useState(null),[error,setError]=useState(''),[started,setStarted]=useState(Date.now()),[lastChange,setLastChange]=useState(Date.now());
 const [duplicate,setDuplicate] = useState(null);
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
    setDoc(doc => ({...doc,id,message:'Unable to update progress. You can retry or cancel.'}));
    setStage('processing');
   }
   setError(error.message);
  }
 }
 useEffect(()=>{alive.current=true;const previous=new URLSearchParams(location.search).get('document')||sessionStorage.getItem('documentId');if(previous){active.current=previous;setDoc({id:previous,message:'Loading document…'});setStage('processing');void poll(previous);}return()=>{alive.current=false;clearTimeout(timer.current);};},[]);
 function choose(file){if(!file||uploading.current)return;if(!/\.pdf$/i.test(file.name)||file.size>30*1024*1024||!file.size){setError('Choose a non-empty PDF under 30 MB.');return;}setError('');setPending(file);setStage('confirmation');}
 function openDocument(id) {
  setDuplicate(null);
  setPending(null);
  active.current = id;
  sessionStorage.setItem('documentId',id);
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
 async function clear(){if(!await confirm({title:'Cancel processing?',message:'Processing will stop and this upload will be removed. You can upload another PDF afterward.',confirmLabel:'Cancel processing',danger:true}))return false;try{if(active.current){const r=await apiFetch('/api/documents/'+active.current,{method:'DELETE'});if(!r.ok&&r.status!==404)throw Error((await r.json()).error||'Could not cancel. Please retry.');}forgetDocument();setError('');return true;}catch(e){setError(e.message);return false;}}
 return <><main>{stage==='welcome'&&<Welcome onFile={choose}/>} {stage==='confirmation'&&pending&&<Confirmation file={pending} onFile={choose} onProcess={process} onCancel={()=>{setPending(null);setStage('welcome');}}/>}{stage==='processing'&&<Processing job={doc||{}} started={started} lastChange={lastChange} onCancel={()=>clear()} onRetry={()=>{setError('');if(active.current)void poll(active.current);}} onReplace={async file=>{if(!file)return;if(!/\.pdf$/i.test(file.name)||file.size>30*1024*1024||!file.size){setError('Choose a non-empty PDF under 30 MB.');return;}if(await clear())choose(file);}}/>}<div id="error" role="alert" hidden={!error}>{error}</div>{stage==='results'&&doc&&<Results key={doc.id} doc={doc} setDoc={setDoc} error={setError} onClose={closeDocument}/>}</main><footer>PDF Extractor HDM <span>Read the details. Keep the context.</span></footer>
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
 const label=value||(field.blankConfirmed?'Blank (optional)':'Not reliably read'),status=draft?'Unsaved change':needsReview(field)?'Needs attention':field.reviewed?'Reviewed':field.blankConfirmed?'Blank (optional)':field.value?'Extracted':'Needs review';
 const canConfirm=needsReview(field)&&(Boolean(field.value)||field.blankConfirmed)&&!draft&&!editing;
 const confirmedWarning=field.manuallyConfirmed&&field.verification?.status==='attention';
 const props={ref:input,id:'entry-'+key,value,hidden:!editing,disabled:saving,placeholder:'Not reliably read',onFocus:onSelect,onChange:e=>onChange(e.target.value)};
 return <div className={'edit-field'+(selected?' selected-field':'')+(needsReview(field)?' verification-issue':'')}><label htmlFor={'entry-'+key}>{field.label}</label><div className={'field-control'+(canConfirm?' with-confirm':'')}><button type="button" className="field-display" hidden={editing} onClick={onSelect} aria-label={`${field.label}: ${label}. Show in original`}>{label}</button>{field.kind==='checkbox'?<select {...props}><option value="">Choose an option</option><option>None selected</option>{(field.options||[]).map(o=><option key={o.label}>{o.label}</option>)}</select>:field.value?.includes('\n')||/address|facility/i.test(field.label)?<textarea {...props} rows={2} maxLength={4000}/>:<input {...props} type="text" maxLength={4000}/>}<button type="button" className="field-edit-button" disabled={saving||!onEdit} aria-label={`${editing?'Finish editing':'Edit'} ${field.label}`} title={editing?'Finish editing':'Edit field'} onClick={onEdit}><Icon name={editing?'check':'pencil'} size={16}/></button>{canConfirm&&<button type="button" className="field-edit-button field-confirm-button" disabled={saving} title="Confirm as correct" aria-label={`Confirm ${field.label} as correct`} onClick={onConfirm}><Icon name="check" size={16}/></button>}</div><small title={field.verification?.messages?.join(' ')}>{status}{confirmedWarning&&<span className="field-confirm-warning"> · Automatic warning</span>}</small></div>;
}
function Results({doc,setDoc,error,onClose}){
 const {confirm,setLeaveWarning}=useSession(),[selected,setSelected]=useState(-1),[mode,setMode]=useState('organized'),[query,setQuery]=useState(''),[reviewOnly,setReviewOnly]=useState(false),[drafts,setDrafts]=useState({}),[editing,setEditing]=useState(null),[editAll,setEditAll]=useState(false),[saving,setSaving]=useState(false),[exporting,setExporting]=useState(false),[raw,setRaw]=useState(false),[sourceIndex,setSourceIndex]=useState(0),[sourceOpen,setSourceOpen]=useState(true),[marker,setMarker]=useState(null),[selectedField,setSelectedField]=useState(null),[zoom,setZoom]=useState(100);
 const menu=useRef(null),operation=useRef(false),count=Object.keys(drafts).length;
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
 useEffect(()=>{const close=e=>{if(menu.current&&!menu.current.contains(e.target))menu.current.open=false;};document.addEventListener('click',close);return()=>document.removeEventListener('click',close);},[]);
 function choosePage(index){setSelected(index);setReviewOnly(false);if(index>=0)setSourceIndex(index);setMarker(null);setSourceOpen(true);}
 function selectField(pi,fi,field){setSelectedField(pi+':'+fi);setSourceIndex(pi);setMarker(field.bbox||null);setSourceOpen(true);}
 function change(pi,fi,value){const key=pi+':'+fi;setDrafts(old=>{const next={...old};if(value===formatFieldDate(doc.pages[pi].fields[fi].value??'',doc.pages[pi].fields[fi].label))delete next[key];else next[key]={page:pi,field:fi,value};return next;});}
 async function save(){if(operation.current||!count)return;operation.current=true;setSaving(true);let current=doc;try{for(const [key,change] of Object.entries(drafts)){const result=await request('/api/documents/'+doc.id,jsonOptions('PATCH',{...change,version:current.version||0}));current={...current,version:result.version,pages:result.pages,verification:result.verification};setDoc(current);setDrafts(old=>{const next={...old};delete next[key];return next;});}setEditAll(false);setEditing(null);error('');}catch(e){error(e.message+' Unsaved changes have been kept.');}finally{setSaving(false);operation.current=false;}}
 async function confirmField(pi, fi, field) {
  if (operation.current) return;
  operation.current = true;
  selectField(pi, fi, field);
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
 const fields=doc.pages.flatMap(p=>p.fields||[]),v=doc.verification,source=doc.pages[sourceIndex],q=query.trim().toLowerCase();
 const shown=doc.pages.map((page,pi)=>({page,pi,fields:(page.fields||[]).map((field,fi)=>({field,fi})).filter(({field:f})=>(!reviewOnly||needsReview(f))&&(!q||[f.group,f.label,f.value,formatFieldDate(f.value,f.label)].join(' ').toLowerCase().includes(q))),explanation:page.explanations&&!reviewOnly&&(!q||page.explanations.toLowerCase().includes(q))})).filter(p=>(selected<0||p.pi===selected)&&((!q&&!reviewOnly)||p.fields.length||p.explanation));
 const disabled=!!count||saving||exporting;
 return <section id="results"><div className="result-heading"><div><div className="eyebrow">YOUR DOCUMENT, ORGANIZED</div><h1 id="filename">{doc.name}</h1><p id="document-meta">{doc.pages.length} pages · {doc.reviewApplied?'Saved review of this exact PDF · Checked against original':'English OCR · All original pages included'}</p></div><div className="actions"><button id="download-excel" className="primary" disabled={disabled} onClick={()=>download('xlsx')}>{exporting?'Preparing…':'Export Excel'}</button><details ref={menu} className="export-menu" onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();menu.current.open=false;menu.current.querySelector('summary').focus();}}}><summary>More exports</summary><div><button id="download-text" disabled={disabled} onClick={()=>download('txt')}>Text file</button><button id="download-json" disabled={disabled} onClick={()=>download('json')}>JSON file</button><label><input type="checkbox" id="include-raw" checked={raw} onChange={e=>setRaw(e.target.checked)}/> Include raw OCR</label></div></details><button id="reset" disabled={saving||exporting} onClick={()=>onClose(!!count)}>New document</button></div></div>
 <div className="summary-strip" aria-label="Document summary">{[['Pages','pages',doc.pages.length],['Extracted fields','fields',fields.length],['Service lines','services',doc.pages.reduce((n,p)=>n+(p.serviceLines?.length||0),0)],['Needs review','review',fields.filter(needsReview).length]].map(([label,id,value])=><div key={id}><span>{label}</span><strong id={'stat-'+id}>{value}</strong></div>)}</div><p className="result-hint">Edit extracted values in the form below. Save changes before exporting. Open a page to compare with the original.</p>
 <section id="verification-result" aria-live="polite">{v&&<><strong>{v.status==='passed'?'Automatic checks passed':'Automatic checks: needs attention'}</strong><p>{v.passedFields} of {v.checkedFields} fields passed. {v.issues.length} issues found. Automatic warnings remain visible after you confirm a field.</p>{v.issues.length>0&&<details><summary>Show issues</summary><ul>{v.issues.map((issue,i)=><li key={i}><button onClick={()=>{const pi=doc.pages.findIndex(p=>p.number===issue.page);choosePage(pi);setMode('organized');if(issue.field!==null)selectField(pi,issue.field,doc.pages[pi].fields[issue.field]);}}>{`Page ${issue.page}: ${issue.field===null?'Page check':doc.pages.find(p=>p.number===issue.page)?.fields[issue.field]?.label} — ${issue.message}`}</button></li>)}</ul></details>}<small>Checks passed means the configured checks passed; it does not guarantee every value matches the source. Corrections are rechecked when saved.</small></>}</section>
 <div className="edit-toolbar"><span id="edit-status" role="status">{saving?'Saving changes…':count?`${count} unsaved changes`:'All changes saved'}</span><button id="edit-all" disabled={saving} onClick={()=>{setEditAll(!editAll);setEditing(null);}}>{editAll?'Finish editing':'Edit all'}</button><button id="discard-edits" disabled={!count||saving} onClick={discard}>Discard changes</button><button id="save-edits" className="primary" disabled={!count||saving} onClick={save}>Save changes</button></div>
 <div className={'workspace'+(sourceOpen?' with-source':'')}><aside><label className="search-label" htmlFor="search">Search this document</label><input id="search" type="search" placeholder="Name, code, amount…" value={query} onChange={e=>{setQuery(e.target.value);setSelected(-1);}}/><label className="review-filter"><input id="review-only" type="checkbox" checked={reviewOnly} onChange={e=>{setReviewOnly(e.target.checked);setSelected(-1);}}/> Needs attention only</label><p id="search-count" aria-live="polite">{shown.reduce((n,p)=>n+p.fields.length,0)} fields shown</p><div className="eyebrow">PAGES</div><nav id="page-nav" aria-label="Document pages"><button className={selected===-1?'active':''} aria-current={selected===-1?'page':undefined} onClick={()=>choosePage(-1)}>All pages</button>{doc.pages.map((page,i)=><button key={page.number} className={selected===i?'active':''} aria-current={selected===i?'page':undefined} onClick={()=>choosePage(i)}>Page {page.number}<small>{page.type}</small>{q&&[page.text,...(page.fields||[]).map(f=>f.label+' '+f.value),page.explanations||''].join(' ').toLowerCase().includes(q)&&<small>Matching text</small>}</button>)}</nav></aside>
 <article><div className="page-heading"><div><span id="page-label" className="eyebrow">{selected<0?'DOCUMENT OVERVIEW':`PAGE ${selected+1} OF ${doc.pages.length}`}</span><h2 id="page-type">{mode==='text'&&selected>=0?doc.pages[selected].type:'Editable extracted data'}</h2></div><button id="source-toggle" hidden={sourceOpen} onClick={()=>setSourceOpen(true)}>Show original ↗</button></div><div className="tabs" role="tablist" aria-label="Reading mode" hidden={selected<0}><button role="tab" aria-selected={mode==='organized'} id="organized-tab" onClick={()=>setMode('organized')}>Organized view</button><button role="tab" aria-selected={mode==='text'} id="text-tab" onClick={()=>setMode('text')}>Page text</button></div>
 <div id="page-content">{selected>=0&&mode==='text'?<><p className="notice">Raw OCR is retained for reference. Use the organized view for reviewed values.</p><pre><Highlight query={query} text={doc.pages[selected].text||'No readable text detected. Please check the original page.'}/></pre></>:shown.length?shown.map(({page,pi,fields:entries,explanation})=><section className="overview-page" key={pi}><div className="overview-heading"><h3>Page {page.number} · {page.type}</h3></div>{(page.warnings||[]).map((w,i)=><p className="notice" key={i}>{w}</p>)}{entries.length?[...new Set(entries.map(({field})=>field.group))].map(group=><fieldset className="edit-group" key={group}><legend>{group}</legend><div className="edit-grid">{entries.filter(({field})=>field.group===group).map(({field,fi})=>{const key=pi+':'+fi;return <Field key={key} field={field} pi={pi} fi={fi} draft={drafts[key]} editing={editAll||editing===key} saving={saving} selected={selectedField===key} onSelect={()=>selectField(pi,fi,field)} onEdit={editAll?null:()=>setEditing(editing===key?null:key)} onChange={value=>change(pi,fi,value)} onConfirm={()=>confirmField(pi,fi,field)}/>;})}</div></fieldset>):<p className="muted">No structured fields on this page. Open the page to read its full text.</p>}{explanation&&<details className="content-section"><summary>Payment explanations</summary><pre><Highlight query={query} text={page.explanations}/></pre></details>}</section>):<p className="empty">No fields match your filters.</p>}</div>
 {selected>=0&&mode==='text'&&<details id="review"><summary id="review-label">Advanced: low-confidence words in full-page OCR</summary><p>These words had low OCR confidence. Select one to locate it in the original.</p><div id="review-words">{(doc.pages[selected].uncertain||[]).map((word,i)=><button key={i} title={`OCR confidence: ${word.confidence}%`} onClick={()=>{setSourceIndex(selected);setSourceOpen(true);setMarker(word.bbox);}}>{word.text}</button>)}</div></details>}</article>
 <section id="source-panel" hidden={!sourceOpen}><div className="source-heading"><h3>Original · <span id="source-page">{source?.number}</span></h3><button id="source-close" aria-label="Close original preview" onClick={()=>setSourceOpen(false)}>✕</button></div><a id="original-link" href={`/api/documents/${doc.id}/original.pdf#page=${source?.number}`} target="_blank" rel="noopener">Open full PDF ↗</a><div className="compare-controls"><label htmlFor="source-select">Original page</label><select id="source-select" value={sourceIndex} onChange={e=>{choosePage(Number(e.target.value));setMode('organized');}}>{doc.pages.map((p,i)=><option value={i} key={i}>Page {p.number} · {p.type}</option>)}</select><label htmlFor="source-zoom">Zoom <span id="zoom-value">{zoom}%</span></label><input id="source-zoom" type="range" min="100" max="250" step="25" value={zoom} onChange={e=>setZoom(Number(e.target.value))}/></div><p className="compare-hint">Select a field to highlight its location in the original.</p><div className="source-image" style={{width:zoom+'%'}}><img id="source-image" src={`/api/documents/${doc.id}/page-${source?.number}.png`} alt={`Original page ${source?.number}`}/><div id="source-marker" hidden={!marker} style={marker&&source?{left:marker.x0/source.width*100+'%',top:marker.y0/source.height*100+'%',width:(marker.x1-marker.x0)/source.width*100+'%',height:(marker.y1-marker.y0)/source.height*100+'%'}:{}}/></div></section></div></section>;
}
