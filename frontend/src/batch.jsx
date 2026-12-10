import React, {useEffect, useRef, useState} from 'react';
import {apiFetch, Icon, Modal, request, useSession} from './shared.jsx';

const maxFiles = 20;
const processing = status => ['queued', 'processing'].includes(status);
const statusLabels = {
 ready: 'Ready to upload', uploading: 'Uploading', waiting: 'Waiting for queue space',
 queued: 'Queued', processing: 'Processing', complete: 'Ready', error: 'Failed',
 rejected: 'Rejected', duplicate: 'Duplicate', cancelled: 'Cancelled', uploadError: 'Upload failed',
};

export function fileIssue(file) {
 if (!/\.pdf$/i.test(file.name) || !file.size) return 'Choose a non-empty PDF.';
 if (file.size > 30 * 1024 * 1024) return 'Maximum file size is 30 MB.';
 return '';
}

function batchId() {
 const bytes = crypto.getRandomValues(new Uint8Array(16));
 bytes[6] = (bytes[6] & 15) | 64;
 bytes[8] = (bytes[8] & 63) | 128;
 const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
 return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function batchHref(id) {
 return '/portal?batch=' + encodeURIComponent(id);
}

function Preview({file, onClose}) {
 const [url, setUrl] = useState('');
 useEffect(() => {
  const objectUrl = URL.createObjectURL(file);
  setUrl(objectUrl);
  return () => URL.revokeObjectURL(objectUrl);
 }, [file]);
 return <Modal className="batch-preview" labelledBy="batch-preview-title" onClose={onClose}>
  <h2 id="batch-preview-title">{file.name}</h2>
  {url && <iframe title="Selected PDF preview" src={url}/>}
  <div className="form-actions"><button type="button" onClick={onClose}>Close preview</button></div>
 </Modal>;
}

export default function Batch({files, savedId, onBack}) {
 const {confirm, setLeaveWarning} = useSession();
 const [id] = useState(() => savedId || batchId());
 const nextKey = useRef(0);
 const [staged, setStaged] = useState(() => files.slice(0, maxFiles).map((file, key) => {
  const message = fileIssue(file);
  return {key, file, name:file.name, message, status:message ? 'rejected' : 'ready'};
 }));
 const [submitted, setSubmitted] = useState(Boolean(savedId));
 const [remote, setRemote] = useState([]);
 const [loaded, setLoaded] = useState(false);
 const [preview, setPreview] = useState(null);
 const [error, setError] = useState(files.length > maxFiles ? 'You can add up to 20 PDFs per batch.' : '');
 const [busy, setBusy] = useState(false);
 const [cancelling, setCancelling] = useState(false);
 const stopped = useRef(false);
 const cancelledKeys = useRef(new Set());
 const mounted = useRef(true);
 const pollRevision = useRef(0);
 const [cancelled, setCancelled] = useState([]);
 const [statusError, setStatusError] = useState('');
 const remotePending = remote.some(row => processing(row.status));

 useEffect(() => {
  mounted.current = true;
  return () => { mounted.current = false; };
 }, []);

 useEffect(() => {
  if (!busy) return;
  const warning = 'Some PDFs are still uploading. Leaving now will stop the remaining uploads.';
  setLeaveWarning(() => warning);
  const beforeUnload = event => {event.preventDefault(); event.returnValue = '';};
  window.addEventListener('beforeunload', beforeUnload);
  return () => {
   setLeaveWarning(() => '');
   window.removeEventListener('beforeunload', beforeUnload);
  };
 }, [busy, setLeaveWarning]);

 async function refresh(signal) {
  const revision = ++pollRevision.current;
  try {
   const data = await request('/api/documents?batch=' + encodeURIComponent(id), {signal});
   if (mounted.current && revision === pollRevision.current && !signal?.aborted) {
    setRemote(data.rows);
    setStatusError('');
    setLoaded(true);
   }
   return data.rows;
  } catch (failure) {
   if (mounted.current && !signal?.aborted && revision === pollRevision.current) setStatusError(failure.message);
   return null;
  }
 }

 useEffect(() => {
  if (!submitted) return;
  const controller = new AbortController();
  let timer;
  async function poll() {
   const result = await refresh(controller.signal);
   if (!controller.signal.aborted && (busy || !result || result.some(row => processing(row.status)))) {
    timer = setTimeout(poll, 2500);
   }
  }
  void poll();
  return () => {controller.abort(); clearTimeout(timer);};
 }, [submitted, busy, remotePending]);

 function addFiles(fileList) {
  const available = maxFiles - staged.length;
  if (fileList.length > available) setError('You can add up to 20 PDFs per batch.');
  else setError('');
  const added = fileList.slice(0, available).map(file => {
   const message = fileIssue(file);
   return {key: 'extra-' + ++nextKey.current, file, name:file.name, message, status:message ? 'rejected' : 'ready'};
  });
  setStaged(previous => [...previous, ...added]);
 }

 function setRow(key, updates) {
  setStaged(rows => rows.map(row => row.key === key ? {...row, ...updates} : row));
 }

 async function upload(rows) {
  if (busy || !rows.length) return;
  setError('');
  stopped.current = false;
  setBusy(true);
  setSubmitted(true);
  history.replaceState(history.state, '', batchHref(id));
  for (const row of rows) {
   while (mounted.current && !stopped.current && !cancelledKeys.current.has(row.key)) {
    setRow(row.key, {status:'uploading', message:'', newCopy:row.newCopy});
    try {
     const response = await apiFetch('/api/documents', {
      method:'POST', body:row.file, headers:{
       'Content-Type':'application/pdf', 'X-File-Name':encodeURIComponent(row.name), 'X-Batch-Id':id,
       ...(row.newCopy ? {'X-Process-New-Copy':'1'} : {}),
      },
     });
     const data = await response.json().catch(() => null);
     if (!mounted.current) return;
     if (response.status === 429) {
      setRow(row.key, {status:'waiting', message:'Uploads resume automatically when a queue slot opens.'});
      await new Promise(resolve => setTimeout(resolve, 2500));
      continue;
     }
     if (response.status === 409 && data?.duplicate) {
      setRow(row.key, {status:'duplicate', existingId:data.duplicate.id, message:'This PDF is already in My documents.'});
     } else if (response.ok && data?.id) {
      setRow(row.key, {status:'queued', id:data.id, existingId:null});
      if (stopped.current) await cancelDocument({...row, id:data.id});
     } else {
      const status = [400, 413, 415].includes(response.status) ? 'rejected' : 'uploadError';
      setRow(row.key, {status, message:data?.error || 'Could not upload this PDF.'});
     }
    } catch (failure) {
     if (mounted.current) setRow(row.key, {status:'uploadError', message:failure.message});
    }
    break;
   }
  }
  if (mounted.current) {setBusy(false); void refresh();}
 }

 async function cancelDocument(row) {
  try {
   await request('/api/documents/' + row.id + '?pending=1', {method:'DELETE'});
   setCancelled(rows => [...rows.filter(item => item.id !== row.id), {...row, status:'cancelled'}]);
   setStaged(rows => rows.map(item => item.id === row.id ? {...item, status:'cancelled', message:''} : item));
  } catch (failure) {
   if (failure.status !== 404) setError(failure.message);
   if (failure.status === 404 && row.key !== undefined) setRow(row.key, {status:'cancelled', message:''});
  }
 }

 async function cancelRow(row) {
  if (cancelling || !await confirm({
   title:'Cancel this PDF?', message:row.name, confirmLabel:'Cancel processing', danger:true,
  })) return;
  setCancelling(true);
  setError('');
  if (row.id) await cancelDocument(row);
  else {
   cancelledKeys.current.add(row.key);
   setRow(row.key, {status:'cancelled', message:''});
  }
  await refresh();
  setCancelling(false);
 }

 async function cancelBatch() {
  if (cancelling || !await confirm({
   title:'Cancel pending PDFs?', message:'This stops uploads and processing still pending in this batch. Completed PDFs stay in My documents.',
   confirmLabel:'Cancel batch', danger:true,
  })) return;
  setCancelling(true);
  setError('');
  stopped.current = true;
  setStaged(rows => rows.map(row => ['ready','waiting'].includes(row.status) ? {...row, status:'cancelled', message:''} : row));
  const latest = await refresh();
  if (latest) {
   for (const row of latest.filter(item => processing(item.status))) await cancelDocument(row);
  }
  await refresh();
  setCancelling(false);
 }

 async function retry(row) {
  setError('');
  if (!row.id) {void upload([row]); return;}
  setCancelling(true);
  try {await request('/api/documents/' + row.id + '/retry', {method:'POST'});}
  catch (failure) {setError(failure.message);}
  await refresh();
  setCancelling(false);
 }

 function processAgain(rows) {
  void upload(rows.map(row => ({...row, newCopy:true})));
 }

 const stagedById = new Map(staged.filter(row => row.id).map(row => [row.id, row]));
 const reported = new Set([...remote, ...cancelled].map(row => row.id));
 const rows = [
  ...remote.filter(row => !cancelled.some(item => item.id === row.id)).map(row => ({...stagedById.get(row.id), ...row})),
  ...cancelled,
  ...staged.filter(row => !reported.has(row.id)),
 ];
 const eligible = staged.filter(row => row.status === 'ready');
 const duplicates = staged.filter(row => row.status === 'duplicate' && row.file);
 const count = status => rows.filter(row => row.status === status).length;
 const pending = busy || rows.some(row => processing(row.status));
 const back = savedId ? '/documents' : '/portal';

 return <section className="batch-panel panel" aria-labelledby="batch-title">
  <div className="page-title">
   <div><h1 id="batch-title">{submitted ? 'Batch progress' : 'Review your PDFs'}</h1>
    <p className="muted" role="status">{submitted
     ? `${count('complete')} ready · ${count('processing')} processing · ${count('queued')} queued${count('waiting') ? ' · waiting to upload' : ''}`
     : `${eligible.length} ready to upload · ${count('rejected')} rejected`}</p></div>
   <div className="batch-actions">
    {submitted ? <>
     {duplicates.length > 0 &&
      <button type="button" className="primary" disabled={busy || cancelling} onClick={()=>processAgain(duplicates)}>Process all duplicates</button>}
     {pending && <button type="button" disabled={cancelling} onClick={cancelBatch}>Cancel batch</button>}
     {!busy && <a className="action-button" href="/documents">{pending ? 'Continue in background' : 'My documents'}</a>}
    </> : <>
     <label className="file-button"><Icon name="plus" size={16}/>Add files
      <input aria-label="Add more PDFs" type="file" multiple accept="application/pdf,.pdf" onChange={event=>{
       addFiles(Array.from(event.target.files)); event.target.value='';
      }}/></label>
     <button type="button" className="primary" disabled={!eligible.length} onClick={()=>upload(eligible)}>
      <Icon name="upload" size={16}/>Process {eligible.length} {eligible.length === 1 ? 'PDF' : 'PDFs'}</button>
    </>}
   </div>
  </div>
  {!submitted && <p className="muted">Up to 30 MB and 30 pages per PDF. Extraction starts when you confirm.</p>}
  {busy && <p className="muted">Keep this page open while files upload. Uploaded PDFs continue processing in the background.</p>}
  {error && <p className="toast error" role="alert">{error}</p>}
  {statusError && <p className="toast error" role="alert">{statusError} <button type="button" onClick={()=>refresh()}>Retry status</button></p>}
  <ul className="batch-files">
   {rows.map(row => <li key={row.key ?? row.id}>
    <Icon name="file-text" size={20}/>
    <div className="batch-file-name"><strong>{row.name}</strong>
     {row.file && !submitted && <small>{(row.file.size / (1024 * 1024)).toFixed(2)} MB</small>}
     {row.message && <small>{row.message}</small>}</div>
    <span className="batch-status" data-status={row.status}>{statusLabels[row.status]}</span>
    <div className="batch-actions">
     {!submitted && <>
      {row.status === 'ready' && <button type="button" onClick={()=>setPreview(row.file)}>Preview</button>}
      <button type="button" onClick={()=>setStaged(items=>items.filter(item=>item.key!==row.key))}>
       <Icon name="trash-2" size={16}/>Remove</button>
     </>}
     {submitted && row.status === 'complete' && <a className="action-button" href={'/portal?document=' + row.id}>Open</a>}
     {submitted && (processing(row.status) || ['ready','waiting'].includes(row.status)) &&
      <button type="button" disabled={cancelling} onClick={()=>cancelRow(row)}>Cancel</button>}
     {row.existingId && <a className="action-button" href={'/portal?document=' + row.existingId}>Open saved copy</a>}
     {row.status === 'duplicate' && row.file &&
      <button type="button" disabled={busy || cancelling} onClick={()=>processAgain([row])}>Process again</button>}
     {['error','uploadError'].includes(row.status) &&
      <button type="button" disabled={busy || cancelling} onClick={()=>retry(row)}>Retry</button>}
    </div>
   </li>)}
  </ul>
  {!rows.length && <p className="muted">{!submitted || loaded ? 'No documents in this batch.' : 'Loading batch…'}</p>}
  {!busy && (onBack && !submitted
   ? <button type="button" onClick={onBack}>Back to upload</button>
   : <a className="action-button" href={back}>{savedId ? 'Back to My documents' : 'Upload more PDFs'}</a>)}
  {preview && <Preview file={preview} onClose={()=>setPreview(null)}/>}
 </section>;
}
