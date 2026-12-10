import React,{useEffect,useRef,useState} from 'react';
import {request,jsonOptions,useSession,Pagination,Modal,Icon} from './shared.jsx';
import {batchHref} from './batch.jsx';
import {formatDate,formatDateTime,dateFilterToISO} from '../../public/date-format.js';

const primaryIconLayout={display:'inline-flex',alignItems:'center',justifyContent:'center',gap:8};

function Status({active}){return <span className={'badge'+(active?'':' inactive')}>{active?'Active':'Inactive'}</span>;}
const documentInProgress = status => status === 'queued' || status === 'processing';
const documentStatuses = {queued:'Queued',processing:'Processing',complete:'Ready',error:'Failed'};
function DocumentStatus({row}){
 return <span className="document-status" data-status={row.status} role="status" aria-label={'Status for '+row.name}>{documentStatuses[row.status]||row.status}</span>;
}

export function Documents(){
 const {confirm}=useSession(),[page,setPage]=useState(1),[data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(false),[revision,setRevision]=useState(0),[deleting,setDeleting]=useState(false);
 const [filters,setFilters]=useState({}),[sort,setSort]=useState('newest'),[size,setSize]=useState(20);
 const [selection,setSelection]=useState([]),[deleteNotice,setDeleteNotice]=useState(null);
 const filterForm=useRef(null);
 useEffect(()=>{
  const controller=new AbortController();
  const {signal}=controller;
  let timer;
  async function load(refresh=false){
   try{
    const result=await request('/api/documents?'+new URLSearchParams({...filters,page,size,sort}),{signal});
    if(signal.aborted)return;
    const last=Math.max(1,Math.ceil(result.total/result.size));
    if(page>last){setPage(last);return;}
    setData(result);
    const visibleIds=new Set(result.rows.map(row=>row.id));
    setSelection(ids=>ids.filter(id=>visibleIds.has(id)));
    setError('');
    if(result.rows.some(row=>documentInProgress(row.status)))timer=setTimeout(()=>load(true),3000);
   }catch(e){
    if(signal.aborted)return;
    setError(e.message);
    if(refresh)timer=setTimeout(()=>load(true),5000);
    else setData(null);
   }finally{if(!signal.aborted)setLoading(false);}
  }
  setLoading(true);
  void load();
  return()=>{controller.abort();clearTimeout(timer);};
 },[page,revision,filters,size,sort]);
 const visibleRows=data?.rows||[];
 const selectedRows=visibleRows.filter(row=>selection.includes(row.id));
 const allSelected=visibleRows.length>0 && selectedRows.length===visibleRows.length;
 const controlsBusy=loading||deleting;
 function changePage(next){
  setSelection([]);
  setDeleteNotice(null);
  setPage(next);
 }
 function toggleRow(id,checked){
  setSelection(ids=>checked?[...ids,id]:ids.filter(value=>value!==id));
 }
 async function remove(rows,bulk=false){
  if(deleting||!rows.length)return;
  const count=rows.length;
  const label=count===1?'1 document':count+' documents';
  if(!await confirm({
   title:bulk?'Delete '+label+'?':'Delete document?',
   message:(bulk?'This permanently deletes the selected PDFs and their saved results.':'Delete “'+rows[0].name+'” and its saved results?')+' Any processing in progress will stop.',
   confirmLabel:bulk?'Delete '+label:'Delete document',
   danger:true,
  }))return;
  setDeleting(true);
  setDeleteNotice(null);
  const deleted=new Set();
  const failures=[];
  for(let offset=0;offset<count;offset+=4){
   const group=rows.slice(offset,offset+4);
   const results=await Promise.allSettled(group.map(row=>request('/api/documents/'+row.id,{method:'DELETE'})));
   results.forEach((result,index)=>{
    if(result.status==='fulfilled')deleted.add(group[index].id);
    else failures.push(result.reason);
   });
  }
  setSelection(ids=>ids.filter(id=>!deleted.has(id)));
  if(bulk||failures.length){
   const summary='Deleted '+deleted.size+(deleted.size===1?' document.':' documents.');
   let message=summary;
   if(failures.length){
    message=bulk?summary+' Could not delete '+failures.length+(failures.length===1?' document.':' documents.'):failures[0].message;
   }
   setDeleteNotice({message,error:failures.length>0});
  }
  setRevision(value=>value+1);
  setDeleting(false);
 }
 const hasFilters=Object.values(filters).some(Boolean);
 const lastPage=Math.max(1,Math.ceil((data?.total||0)/(data?.size||size)));
 const displayedPage=data?.page||page;
 function applyFilters(event){
  event.preventDefault();
  if(deleting)return;
  changePage(1);
  const values=Object.fromEntries(new FormData(event.currentTarget));
  setFilters({...values,q:values.q.trim()});
 }
 function clearFilters(){
  filterForm.current.reset();
  changePage(1);
  setFilters({});
 }
 return <main className="portal-main documents-main">
  <div className="page-title"><div><h1>My documents</h1><p className="muted">Track processing and open saved results.</p></div><a className="primary" href="/portal" style={primaryIconLayout}><Icon name="upload" size={16}/><span>Upload PDFs</span></a></div>
  <section className="panel documents-panel" aria-label="Document list">
   <form ref={filterForm} className="documents-filters" onSubmit={applyFilters}>
    <label>Search by filename<input type="search" name="q" placeholder="e.g. January claims" maxLength={200}/></label>
    <label>Status<select name="status"><option value="">All statuses</option>{Object.entries(documentStatuses).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
    <label>Upload type<select name="source"><option value="">All uploads</option><option value="single">Single PDF</option><option value="batch">Batch upload</option></select></label>
    <div className="documents-filter-actions"><button type="submit" disabled={controlsBusy}>Apply filters</button><button type="button" disabled={deleting} onClick={clearFilters}>Clear filters</button></div>
   </form>
   <div className="documents-list-tools">
    <span role="status">{loading?'Loading documents…':data?.total
     ? `Showing ${(displayedPage-1)*data.size+1}–${(displayedPage-1)*data.size+data.rows.length} of ${data.total.toLocaleString()} documents`
     : data?'0 documents':''}</span>
    <div className="documents-list-options">
     <label>Sort by<select value={sort} disabled={deleting} onChange={event=>{changePage(1);setSort(event.target.value);}}>
      <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="name-asc">Name A–Z</option><option value="name-desc">Name Z–A</option>
     </select></label>
     <label>Per page<select value={size} disabled={deleting} onChange={event=>{changePage(1);setSize(Number(event.target.value));}}>
      {[20,50,100].map(value=><option key={value}>{value}</option>)}
     </select></label>
     <button type="button" disabled={controlsBusy} onClick={()=>setRevision(value=>value+1)}>Refresh</button>
    </div>
   </div>
   {selectedRows.length>0&&<div className="documents-selection">
    <span role="status">{selectedRows.length} selected on this page</span>
    <button type="button" className="danger-action" disabled={controlsBusy} onClick={()=>remove(selectedRows,true)}>
     <Icon name="trash-2" size={16}/>{deleting?'Deleting…':'Delete selected'}
    </button>
   </div>}
   {deleteNotice&&<p role={deleteNotice.error?'alert':'status'} className={'toast documents-delete-notice'+(deleteNotice.error?' error':'')}>{deleteNotice.message}</p>}
   <p id="notice" role="status" className="toast error" hidden={!error}>{error}</p>
   <div id="documents" className="table-scroll" aria-busy={loading}>{data?data.rows.length?
    <table className="portal-table documents-table"><thead><tr>
     <th scope="col" className="document-select-cell"><label className="document-checkbox" title="Select all on this page">
      <input type="checkbox" aria-label="Select all on this page" disabled={controlsBusy} checked={allSelected}
       ref={input=>{if(input)input.indeterminate=selectedRows.length>0&&!allSelected;}}
       onChange={event=>setSelection(event.target.checked?visibleRows.map(row=>row.id):[])}/>
     </label></th>
     <th scope="col">Document</th><th scope="col" className="document-desktop-meta">Status</th>
     <th scope="col" className="document-desktop-meta">Uploaded</th><th scope="col">Actions</th>
    </tr></thead>
    <tbody>{data.rows.map(row=>{
     const openLabel=documentInProgress(row.status)?'View progress':row.status==='error'?'View error':'Open';
     const checked=selection.includes(row.id);
     return <tr key={row.id} data-selected={checked}>
      <td className="document-select-cell"><label className="document-checkbox">
       <input type="checkbox" aria-label={'Select '+row.name} checked={checked} disabled={controlsBusy}
        onChange={event=>toggleRow(row.id,event.target.checked)}/>
      </label></td>
      <td><div className="document-name"><Icon name="file-text" size={17}/><div><strong>{row.name}</strong><div className="document-mobile-meta"><DocumentStatus row={row}/><small>{formatDateTime(row.created_at)}</small></div></div></div></td>
      <td className="document-desktop-meta"><DocumentStatus row={row}/></td>
      <td className="document-desktop-meta"><time dateTime={row.created_at}>{formatDateTime(row.created_at)}</time></td>
      <td><div className="table-actions">
       <a className="action-button document-icon-action" href={'/portal?document='+row.id} title={openLabel} aria-label={openLabel}><Icon name={documentInProgress(row.status)?'history':'external-link'} size={16}/></a>
       {row.batch_id&&<a className="action-button document-icon-action" href={batchHref(row.batch_id)} title="View batch" aria-label="View batch"><Icon name="files" size={16}/></a>}
       <button type="button" className="danger-action document-icon-action" title="Delete" aria-label="Delete" disabled={controlsBusy} onClick={()=>remove([row])}><Icon name="trash-2" size={16}/></button>
      </div></td>
     </tr>;
    })}</tbody></table>
    :<p className="documents-empty">{hasFilters?'No documents match these filters.':'No saved documents yet. Upload a PDF to get started.'}</p>
    :error?<div className="documents-empty"><p>Unable to load your documents.</p><button type="button" onClick={()=>setRevision(v=>v+1)}>Retry</button></div>:null}</div>
   {data&&<nav className="pagination documents-pagination" aria-label="Document pages">
    <span id="page-info">Page {displayedPage} of {lastPage}</span>
    <button type="button" id="previous" disabled={controlsBusy||page<=1} onClick={()=>changePage(page-1)}><Icon name="chevron-left" size={16}/>Previous</button>
    <button type="button" id="next" disabled={controlsBusy||page>=lastPage} onClick={()=>changePage(page+1)}>Next<Icon name="chevron-right" size={16}/></button>
   </nav>}
  </section>
 </main>;
}
export function Administration(){
 const route=location.pathname,users=route==='/admin/users',activity=route==='/admin/audit';const [notice,setNotice]=useState(''),[isError,setIsError]=useState(false),[creating,setCreating]=useState(0);
 const notify=(message,error=false)=>{if(message===undefined){if(isError){setNotice('');setIsError(false);}return;}setNotice(message);setIsError(error);};
 return <main className="portal-main documents-main"><div className="page-title"><div><h1 id="title">{users?'User management':activity?'Activity history':'Overview'}</h1><p id="subtitle" className="muted">{users?'Create accounts, manage access, and reset passwords.':activity?'Track account changes, sign-ins and document activity in one place.':'Monitor documents, processing, and account activity across the workspace.'}</p></div>{users&&<button id="create-user" className="primary" style={primaryIconLayout} onClick={()=>setCreating(v=>v+1)}><Icon name="plus" size={16}/><span>Create user</span></button>}</div><p id="notice" role="status" className={'toast'+(isError?' error':'')} hidden={!notice}>{notice}</p>{users?<Users createRevision={creating} notify={notify}/>:activity?<Activity notify={notify}/>:<Dashboard/>}</main>;
}
function AccountTable({accounts,onOpen}){
 return <table className="portal-table account-table">
  <thead><tr><th scope="col">Account</th><th scope="col" className="account-meta">Role</th><th scope="col" className="account-meta">Status</th><th scope="col" className="account-meta">{onOpen?'Password':'Created'}</th>{onOpen&&<th scope="col">Actions</th>}</tr></thead>
  <tbody>{accounts.map(account=>{
   const role=account.role==='admin'?'Administrator':'Member';
   const extra=onOpen?(account.must_change_password?'Change required':'Set'):formatDateTime(account.created_at);
   return <tr key={account.id}>
    <td><div className="account-identity"><strong>{account.full_name}</strong><small>{account.username}</small></div>
     <div className="account-mobile-meta"><Status active={account.active}/><span>{role}</span><span>{onOpen?'Password: ':''}{extra}</span></div></td>
    <td className="account-meta">{role}</td><td className="account-meta"><Status active={account.active}/></td>
    <td className="account-meta">{extra}</td>
    {onOpen&&<td><button type="button" className="admin-icon-action" title="View / edit" aria-label="View / edit" onClick={()=>onOpen(account.id)}><Icon name="pencil" size={16}/></button></td>}
   </tr>;
  })}</tbody>
 </table>;
}

function AdminListControls({noun,data,loading,sort,size,onSort,onSize,onRefresh,byName=false}){
 const count=data?.total||0;
 const start=data?(data.page-1)*data.size+1:0;
 const summary=count?'Showing '+start+'–'+(start+data.rows.length-1)+' of '+count.toLocaleString()+' '+noun:'0 '+noun;
 return <div className="documents-list-tools">
  <span role="status">{loading?'Loading '+noun+'…':data?summary:''}</span>
  <div className="documents-list-options">
   <label>Sort by<select value={sort} onChange={e=>onSort(e.target.value)}>
    <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
    {byName&&<><option value="name-asc">Name A–Z</option><option value="name-desc">Name Z–A</option></>}
   </select></label>
   <label>Per page<select value={size} onChange={e=>onSize(Number(e.target.value))}>
    {[20,50,100].map(size=><option key={size}>{size}</option>)}
   </select></label>
   <button type="button" disabled={loading} onClick={onRefresh}>Refresh</button>
  </div>
 </div>;
}

const overviewNumber = new Intl.NumberFormat();
const overviewDay = new Intl.DateTimeFormat(undefined,{weekday:'short',timeZone:'UTC'});
const overviewDate = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',timeZone:'UTC'});

function OverviewBreakdown({items}){
 return <dl className="overview-breakdown">{items.map(([label,value,tone])=>
  <div key={label}><dt>{tone&&<span className="overview-dot" data-tone={tone}/>} {label}</dt><dd>{overviewNumber.format(value)}</dd></div>
 )}</dl>;
}

function DocumentActivity({days}){
 const peak=Math.max(1,...days.flatMap(day=>[day.uploads,day.completed]));
 return <section className="overview-panel overview-chart">
  <h2>Document activity</h2><p className="muted">Last 7 days · UTC</p>
  <div className="overview-chart-legend"><span><i data-series="uploads"/>Uploads</span><span><i data-series="completed"/>Completed runs</span></div>
  <ul className="overview-chart-days" aria-label="Daily document activity">
   {days.map(day=>{
    const date=new Date(day.day+'T00:00:00Z');
    const summary=overviewDate.format(date)+': '+overviewNumber.format(day.uploads)+' uploads, '+overviewNumber.format(day.completed)+' completed runs';
    return <li key={day.day} title={summary}>
     <span className="visually-hidden">{summary}</span>
     <div className="overview-chart-bars" aria-hidden="true">
      <span data-series="uploads" style={{height:(day.uploads*100/peak)+'%'}}/>
      <span data-series="completed" style={{height:(day.completed*100/peak)+'%'}}/>
     </div>
     <span className="overview-chart-day" aria-hidden="true">{overviewDay.format(date)}<small>{overviewDate.format(date)}</small></span>
    </li>;
   })}
  </ul>
  {!days.some(day=>day.uploads||day.completed)&&<p className="overview-empty">No uploads or completed runs this period.</p>}
 </section>;
}

function Dashboard(){
 const [data,setData]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();
  let timer;
  async function load(){
   setLoading(true);
   try{
    const current=await request('/api/admin/stats',{signal:controller.signal});
    if(!controller.signal.aborted){setData(current);setError('');}
   }catch(failure){
    if(!controller.signal.aborted)setError(failure.message);
   }finally{
    if(!controller.signal.aborted){
     setLoading(false);
     timer=setTimeout(load,30000);
    }
   }
  }
  void load();
  return()=>{controller.abort();clearTimeout(timer);};
 },[revision]);
 const documents=data?.documents;
 const metrics=documents?[
  ['Documents in workspace',documents.total,'files','document-total'],
  ['Waiting or processing',documents.queued+documents.processing,'history','work-in-progress'],
  ['Total accounts',data.total,'users','account-total'],
 ]:[];
 return <section id="dashboard" className="overview-dashboard">
  <div className="overview-refresh">
   <span role="status">{loading?'Updating overview…':data?'Updated '+formatDateTime(data.refreshed_at):''}</span>
   <button type="button" disabled={loading} onClick={()=>setRevision(v=>v+1)}>Refresh overview</button>
  </div>
  {error&&<p className="toast error" role="alert">{data?'Could not refresh the overview. Showing the last update. ':'Unable to load the overview. '}{error}</p>}
  {documents&&<>
   <dl className="overview-metrics" id="metrics">{metrics.map(([label,value,icon,key])=>
    <div key={key} className={'overview-metric '+key}><dt><Icon name={icon} size={18}/>{label}</dt><dd>{overviewNumber.format(value)}</dd></div>
   )}</dl>
   <div className="overview-grid">
    <DocumentActivity days={data.documentActivity}/>
    <section className="overview-panel">
     <h2>Document status</h2>
     <OverviewBreakdown items={[
      ['Ready',documents.ready,'ready'],['Processing',documents.processing,'processing'],
      ['Queued',documents.queued,'queued'],['Failed',documents.failed,'failed'],
      ...(documents.cancelled?[['Cancelled',documents.cancelled,'queued']]:[]),
     ]}/>
     <p className="overview-panel-note">{overviewNumber.format(documents.batch_uploads)} documents uploaded in batches</p>
    </section>
    <section className="overview-panel">
     <h2>Account summary</h2>
     <OverviewBreakdown items={[
      ['Active',data.active,'ready'],['Inactive',data.inactive,'queued'],
      ['Administrators',data.administrators],['Members',data.members],
      ['Created in the last 7 days',data.recent],['Active accounts requiring a password change',data.password_changes],
     ]}/>
    </section>
    <section className="overview-panel">
     <h2>Recent activity</h2><p className="muted">{overviewNumber.format(data.events_today)} events today · UTC</p>
     {data.recentActivity.length?<ul className="overview-events">{data.recentActivity.map(event=><li key={event.id}>
      <span><strong>{labels[event.action]||words(event.action)}</strong><small>{event.actor_username||'System'}</small></span>
      <time dateTime={event.created_at}>{formatDateTime(event.created_at)}</time>
     </li>)}</ul>:<p className="overview-empty">No activity recorded yet.</p>}
    </section>
   </div>
   <section className="panel documents-panel recent-accounts-panel">
    <div className="recent-accounts-heading">
     <h2>Recently created accounts</h2>
     <div className="recent-accounts-actions">
      <a className="action-button" href="/admin/users"><Icon name="users" size={16}/>Manage all users</a>
      <a className="action-button" href="/admin/audit"><Icon name="history" size={16}/>View activity history</a>
     </div>
    </div>
    <div id="recent" className="table-scroll">{data.recentUsers.length?<AccountTable accounts={data.recentUsers}/>:<p className="overview-empty">No accounts to show.</p>}</div>
   </section>
  </>}
 </section>;
}

function Users({createRevision,notify}){
 const [page,setPage]=useState(1),[size,setSize]=useState(20),[sort,setSort]=useState('newest'),[filters,setFilters]=useState({});
 const [data,setData]=useState(null),[loading,setLoading]=useState(false),[revision,setRevision]=useState(0),[editor,setEditor]=useState(null);
 const form=useRef(null);
 useEffect(()=>{if(createRevision)setEditor({username:'',full_name:'',email:'',role:'user',active:true});},[createRevision]);
 useEffect(()=>{
  let live=true;
  setLoading(true);
  request('/api/admin/users?'+new URLSearchParams({...filters,page,size,sort})).then(result=>{
   if(!live)return;
   const last=Math.max(1,Math.ceil(result.total/result.size));
   if(page>last){setPage(last);return;}
   setData(result);
   notify();
  }).catch(error=>{if(live)notify(error.message,true);}).finally(()=>{if(live)setLoading(false);});
  return()=>{live=false;};
 },[page,size,sort,filters,revision]);
 async function open(id){try{setEditor((await request('/api/admin/users/'+id)).user);}catch(e){notify(e.message,true);}}
 return <>
  <section id="users" className="panel documents-panel">
   <form id="filters" className="documents-filters" ref={form} onSubmit={e=>{e.preventDefault();setPage(1);setFilters(Object.fromEntries(new FormData(e.currentTarget)));}}>
    <label>Search users<input name="q" type="search" placeholder="Name, username or email" maxLength={120}/></label>
    <label>Role<select name="role"><option value="">All roles</option><option value="user">Member</option><option value="admin">Administrator</option></select></label>
    <label>Status<select name="active"><option value="">All statuses</option><option value="true">Active</option><option value="false">Inactive</option></select></label>
    <div className="documents-filter-actions"><button type="submit" disabled={loading}>Apply filters</button><button type="button" onClick={()=>{form.current.reset();setPage(1);setFilters({});}}>Clear filters</button></div>
   </form>
   <AdminListControls noun="users" data={data} loading={loading} sort={sort} size={size} byName
    onSort={value=>{setPage(1);setSort(value);}} onSize={value=>{setPage(1);setSize(value);}} onRefresh={()=>setRevision(value=>value+1)}/>
   <div id="user-list" className="table-scroll" aria-busy={loading}>{data?.rows.length?<AccountTable accounts={data.rows} onOpen={open}/>
    :data&&<p className="documents-empty">No users match these filters.</p>}</div>
   {data&&<Pagination page={data.page} size={data.size} total={data.total} onPage={setPage} loading={loading} noun="users"/>}
  </section>
  {editor&&<UserEditor key={editor.id||'new'} original={editor} onClose={()=>setEditor(null)} onSaved={message=>{setEditor(null);notify(message);setRevision(v=>v+1);}}/>}
 </>;
}

function UserEditor({original,onClose,onSaved}){
 const {user,confirm}=useSession(),[form,setForm]=useState({username:original.username,full_name:original.full_name,email:original.email,role:original.role,active:String(original.active)}),[error,setError]=useState(''),[busy,setBusy]=useState(false),[credential,setCredential]=useState(null),initial=useRef(JSON.stringify(form));
 const update=e=>setForm({...form,[e.target.name]:e.target.value});
 async function close(){if(busy)return;if(credential){onSaved(credential.message);return;}if(JSON.stringify(form)!==initial.current&&!await confirm({title:'Discard account changes?',message:'Your unsaved account changes will be lost.',confirmLabel:'Discard changes',danger:true}))return;onClose();}
 async function submit(e){e.preventDefault();if(busy)return;setBusy(true);try{const data={...form,active:form.active==='true'};if(original.id&&(data.active!==original.active||data.role!==original.role)&&!await confirm({title:'Change account access?',message:'Update access for '+original.username+'? '+(!data.active?'Deactivating this account prevents sign-in. ':'')+'Role or status changes can revoke existing sessions.',confirmLabel:'Update access',danger:!data.active}))return;const result=await request('/api/admin/users'+(original.id?'/'+original.id:''),jsonOptions(original.id?'PATCH':'POST',data));if(original.id)onSaved('User updated.');else setCredential({password:result.temporaryPassword,message:'User created.'});}catch(e){setError(e.message);}finally{setBusy(false);}}
 async function reset(){if(busy||!await confirm({title:'Reset password?',message:'Generate a new temporary password for this account? All existing sessions will be revoked and a password change will be required at the next sign-in.',confirmLabel:'Reset password',danger:true}))return;setBusy(true);try{const result=await request('/api/admin/users/'+original.id+'/reset-password',{method:'POST'});setCredential({password:result.temporaryPassword,message:'Password reset.'});}catch(e){setError(e.message);}finally{setBusy(false);}}
 if (credential) return <Modal id="temporary-password-dialog" labelledBy="temporary-password-title" onClose={close}>
  <h2 id="temporary-password-title">Temporary password</h2>
  <p>Share this password with the account holder through your approved secure channel. They must change it at first sign-in.</p>
  <label htmlFor="issued-password">Password</label>
  <input id="issued-password" type="text" readOnly value={credential.password} onFocus={event=>event.target.select()}/>
  <div className="form-actions"><button type="button" autoFocus onClick={close}>Done</button></div>
 </Modal>;
 return <Modal id="user-dialog" labelledBy="dialog-title" onClose={close}><h2 id="dialog-title">{original.id?'User details':'Create user'}</h2><p id="user-details" className="muted">{original.id?`Created ${formatDateTime(original.created_at)} · ${original.must_change_password?'Password change required':'Password set'}`:''}</p><form id="user-form" onSubmit={submit}><div className="form-grid"><label>Username<input name="username" required pattern="[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}" maxLength={64} value={form.username} onChange={update}/></label><label>Full name<input name="full_name" required maxLength={120} value={form.full_name} onChange={update}/></label><label>Email (optional)<input name="email" type="email" maxLength={254} value={form.email} onChange={update}/></label><label>Role<select name="role" value={form.role} onChange={update}><option value="user">User</option><option value="admin">Admin</option></select></label><label>Status<select name="active" value={form.active} onChange={update}><option value="true">Active</option><option value="false">Inactive</option></select></label></div><p className="muted">New accounts receive a unique temporary password and must change it before accessing documents.</p><p id="form-error" role="alert">{error}</p><div className="form-actions"><button id="save-user" className="primary" disabled={busy}>Save user</button><button type="button" id="close-dialog" disabled={busy} onClick={close}>Cancel</button><button type="button" id="reset-password" hidden={!original.id||original.id===user.id} disabled={busy} onClick={reset}>Reset password</button></div></form></Modal>;
}
const words=v=>String(v||'').replaceAll('_',' ').replace(/^./,c=>c.toUpperCase());
const labels={admin_login:'Administrator signed in',user_login:'User signed in',login_failed:'Sign-in failed',logout:'Signed out',password_changed:'Password changed',password_reset:'Password reset',user_created:'Account created',user_updated:'Account updated',user_activated:'Account activated',user_deactivated:'Account deactivated',role_changed:'Role changed',document_created:'Document uploaded',document_processed:'Document processed',document_updated:'Document edited',document_field_confirmed:'Field confirmed',document_exported:'Document exported',document_deleted:'Document deleted',document_expired:'Document expired',document_failed:'Processing failed',document_retried:'Processing retried',document_interrupted:'Processing interrupted',document_resumed:'Processing resumed'};
const areas={authentication:'Authentication',users:'Accounts',documents:'Documents'};
const time=value=>new Date(value).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});
function DetailList({items}){return <dl className="activity-detail-grid">{items.map(([label,value])=><React.Fragment key={label}><dt>{label}</dt><dd>{value===null||value===undefined||value===''?'Not recorded':Array.isArray(value)?value.map(words).join(', '):typeof value==='object'?JSON.stringify(value):String(value)}</dd></React.Fragment>)}</dl>;}
function Activity({notify}){
 const [page,setPage]=useState(1),[size,setSize]=useState(20),[sort,setSort]=useState('newest'),[filters,setFilters]=useState({});
 const [data,setData]=useState(null),[loading,setLoading]=useState(false),[revision,setRevision]=useState(0),[detail,setDetail]=useState(null);
 const form=useRef(null);
 useEffect(()=>{
  let live=true;
  setLoading(true);
  request('/api/admin/audit?'+new URLSearchParams({...filters,page,size,sort})).then(result=>{
   if(!live)return;
   const last=Math.max(1,Math.ceil(result.total/result.size));
   if(page>last){setPage(last);return;}
   setData(result);
   notify('');
  }).catch(error=>{if(live)notify(error.message,true);}).finally(()=>{if(live)setLoading(false);});
  return()=>{live=false;};
 },[page,size,sort,filters,revision]);
 function apply(event){
  event.preventDefault();
  try{
   const values=Object.fromEntries(new FormData(event.currentTarget));
   for(const key of ['from','to'])values[key]=dateFilterToISO(values[key]||'');
   setPage(1);
   setFilters(values);
  }catch(error){notify(error.message,true);}
 }
 return <section id="audit" className="panel documents-panel activity-panel" aria-label="Activity history">
  <form ref={form} className="activity-filters" id="audit-filters" noValidate onSubmit={apply}>
   <label className="activity-search">Search activity<input name="q" type="search" placeholder="Events, usernames or record IDs" maxLength={120}/></label>
   <label>Area<select name="module"><option value="">All areas</option>{Object.entries(areas).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
   {[['from','From (UTC)'],['to','Through (UTC)']].map(([name,label])=><label key={name}>{label}<input name={name} type="text" placeholder="MM-DD-YYYY" inputMode="numeric" maxLength={10}/></label>)}
   <div className="documents-filter-actions"><button type="submit" disabled={loading}>Apply filters</button>
    <button type="button" onClick={()=>{form.current.reset();setPage(1);setFilters({});}}>Clear filters</button></div>
  </form>
  <AdminListControls noun="events" data={data} loading={loading} sort={sort} size={size}
   onSort={value=>{setPage(1);setSort(value);}} onSize={value=>{setPage(1);setSize(value);}} onRefresh={()=>setRevision(value=>value+1)}/>
  <div id="audit-list" className="table-scroll" aria-busy={loading}>
  {data?.rows.length?<table className="portal-table activity-table"><thead><tr>
   <th scope="col">Event</th><th scope="col" className="activity-desktop-meta">Performed by</th><th scope="col" className="activity-desktop-meta">Area</th>
   <th scope="col" className="activity-desktop-meta">When</th><th scope="col">Details</th>
  </tr></thead><tbody>{data.rows.map(event=>{
   const actor=event.actor_username||'System', area=areas[event.module]||words(event.module);
   return <tr key={event.id}>
    <td><div className="activity-event"><span className={'activity-event-icon'+(/failed|interrupted/.test(event.action)?' warning':'')}><Icon name={event.module==='users'?'users':event.module==='documents'?'file-text':'key-round'}/></span>
     <div><strong>{labels[event.action]||words(event.action)}</strong>
      {event.metadata?.format?<span className="activity-event-code">{event.metadata.format.toUpperCase()} file</span>:Array.isArray(event.metadata?.fields)?<span className="activity-event-code">{event.metadata.fields.map(words).join(', ')}</span>:null}
      <div className="activity-mobile-meta"><span>{actor} · {area}</span><time dateTime={event.created_at}>{formatDateTime(event.created_at)}</time></div>
     </div></div></td>
    <td className="activity-desktop-meta"><span className="activity-actor">{actor}</span><small>{words(event.actor_role)||'System'}</small></td>
    <td className="activity-desktop-meta"><span className="activity-area">{area}</span></td>
    <td className="activity-desktop-meta"><time dateTime={event.created_at}>{formatDate(event.created_at)}<small>{time(event.created_at)}</small></time></td>
    <td className="activity-row-action"><button type="button" className="admin-icon-action" title="View details" aria-label="View details" onClick={()=>setDetail(event)}><Icon name="eye" size={16}/></button></td>
   </tr>;
  })}</tbody></table>:data&&<div className="activity-empty"><h3>No activity found</h3><p>Try a different search or clear your filters.</p></div>}
  </div>
  {data&&<Pagination page={data.page} size={data.size} total={data.total} onPage={setPage} loading={loading} noun="events" className="activity-pagination"/>}
  {detail&&<Modal className="activity-dialog" labelledBy="activity-detail-title" onClose={()=>setDetail(null)}>
   <h2 id="activity-detail-title">{labels[detail.action]||words(detail.action)}</h2>
   <p className="activity-detail-intro">{areas[detail.module]||words(detail.module)} · {formatDateTime(detail.created_at)}</p>
   <DetailList items={[['Performed by',detail.actor_username||'System'],['Role',words(detail.actor_role)||'System'],...Object.entries(detail.metadata||{}).map(([k,v])=>[words(k),v])]}/>
   <details className="activity-technical"><summary>Record & request information</summary><DetailList items={[['Event ID',detail.id],['Record ID',detail.record_id],['Request ID',detail.request_id],['IP address',detail.ip_address],['Timestamp (UTC)',formatDateTime(detail.created_at,{utc:true})]]}/></details>
   <div className="form-actions"><button className="primary" onClick={()=>setDetail(null)}>Close</button></div>
  </Modal>}
 </section>;
}
