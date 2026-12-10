import React,{createContext,useContext,useEffect,useRef,useState} from 'react';
export const SessionContext=createContext(null);
export const useSession=()=>useContext(SessionContext);
let csrf='';
export function setCsrf(value){csrf=value;}
export async function apiFetch(url,options={}){
 const headers=new Headers(options.headers);if(!['GET','HEAD'].includes(options.method||'GET'))headers.set('X-CSRF-Token',csrf);
 const response=await fetch(url,{...options,headers});
 if(response.status===401&&!url.endsWith('/login')){sessionStorage.removeItem('documentId');location.assign('/login');}
 if(response.status===403){const data=await response.clone().json().catch(()=>({}));if(data.error==='PASSWORD_CHANGE_REQUIRED')location.assign('/change-password');}
 return response;
}
export async function request(url, options = {}) {
 const response = await apiFetch(url, options);
 const data = await response.json().catch(() => null);
 if (!response.ok || data === null) {
  const error = new Error(data?.error || 'Request failed. Please retry.');
  error.status = response.status;
  throw error;
 }
 return data;
}
export const jsonOptions=(method,body)=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
export function Icon({name,size=20}){return <img src={'/icons/'+name+'.svg'} alt="" width={size} height={size}/>;}
export function Brand({admin=false}){return <a className="brand" href="/portal" aria-label="PDF Extractor HDM home"><span className="logo">H</span> <span className="brand-name">PDF Extractor HDM</span>{admin?<span className="brand-sub">ADMINISTRATION</span>:null}</a>;}
export function Modal({children,className='',id,onClose,labelledBy,describedBy,open=true}){
 const ref=useRef(null);
 useEffect(()=>{if(!open)return;const dialog=ref.current,previous=document.activeElement;dialog.showModal();return()=>{dialog.close();if(previous?.isConnected)previous.focus();};},[open]);
 function trapFocus(e){if(e.key!=='Tab')return;const items=[...ref.current.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].filter(el=>!el.disabled&&el.tabIndex>=0&&el.getClientRects().length);if(!items.length){e.preventDefault();return;}const first=items[0],last=items.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}
 return <dialog ref={ref} id={id} className={className} aria-labelledby={labelledBy} aria-describedby={describedBy} onKeyDown={trapFocus} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===e.currentTarget){const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)onClose();}}}>{children}</dialog>;
}
export function PortalProvider({user,children}){
 const [confirmation,setConfirmation]=useState(null),pending=useRef(null),warning=useRef(()=>''),[drawer,setDrawer]=useState(false),[signingOut,setSigningOut]=useState(false);
 const confirm=options=>{if(pending.current)return Promise.resolve(false);return new Promise(resolve=>{pending.current=resolve;setConfirmation(options);});};
 const finish=value=>{pending.current?.(value);pending.current=null;setConfirmation(null);};
 const canLeave=async()=>!warning.current()||await confirm({title:'Leave this page?',message:warning.current(),confirmLabel:'Leave page',danger:true});
 useEffect(()=>{const listener=async e=>{const a=e.target.closest('a[href]');if(!a||e.defaultPrevented||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||a.target==='_blank'||a.hasAttribute('download'))return;if(new URL(a.href).origin!==location.origin||!warning.current())return;e.preventDefault();if(await canLeave())location.assign(a.href);};document.addEventListener('click',listener);const pageshow=e=>{if(e.persisted)location.reload();};window.addEventListener('pageshow',pageshow);return()=>{document.removeEventListener('click',listener);window.removeEventListener('pageshow',pageshow);pending.current?.(false);};},[]);
 const admin=user.role==='admin';
 const links=user.must_change_password?[]:[...(admin?[['/admin','Overview','layout-dashboard']]:[]),['/portal','Upload PDFs','upload'],['/documents','My documents','files'],...(admin?[['/admin/users','Users','users'],['/admin/audit','Activity','history']]:[]),...(user.localReader?[]:[['/change-password','Password','key-round']])];
 async function signOut(){if(!await confirm({title:'Sign out?',message:'You will need to sign in again to access the portal.'+(warning.current()?' '+warning.current():''),confirmLabel:'Sign out'}))return;setSigningOut(true);try{await request('/api/auth/logout',{method:'POST'});sessionStorage.clear();location.assign('/login');}catch{setSigningOut(false);}}
 return <SessionContext.Provider value={{user,confirm,setLeaveWarning:callback=>{warning.current=callback;}}}><header className="topbar has-drawer"><button className="nav-toggle" type="button" aria-label="Open navigation" aria-expanded={drawer} aria-controls="main-navigation" onClick={()=>setDrawer(true)}><span className="hamburger" aria-hidden="true"><i/><i/><i/></span></button><Brand admin={location.pathname.startsWith('/admin')}/>{!location.pathname.startsWith('/admin')&&location.pathname!='/change-password'?<span className="brand-sub"> / PDF READER</span>:null}</header>{children}
 {<Modal open={drawer} id="main-navigation" className={"navigation-drawer"+(drawer?" is-open":"")} onClose={()=>setDrawer(false)} labelledBy="drawer-title"><div className="drawer-heading"><strong id="drawer-title">Workspace</strong><button className="drawer-close" aria-label="Close navigation" onClick={()=>setDrawer(false)}>×</button></div><p className="drawer-caption">{user.role==='admin'?'Administration & documents':'Your document workspace'}</p><nav className="portal-nav" aria-label="Workspace sections">{links.map(([href,label,icon])=><a key={href} href={href} aria-current={location.pathname===href?'page':undefined} onClick={async e=>{if(e.button!==0||e.ctrlKey||e.metaKey)return;e.preventDefault();if(location.pathname===href&&!location.search)setDrawer(false);else if(await canLeave())location.assign(href);}}><Icon name={icon}/>{label}</a>)}</nav>{!user.localReader&&<div className="drawer-account"><strong>{user.full_name}</strong><span>{user.role==='admin'?'Administrator':'Member'}</span><button type="button" className="drawer-signout" disabled={signingOut} onClick={signOut}><Icon name="log-out" size={18}/>Sign out</button></div>}</Modal>}
 {confirmation&&<Modal className="portal-confirm" labelledBy="portal-confirm-title" onClose={()=>finish(false)}><div className="confirm-symbol" aria-hidden="true">!</div><h2 id="portal-confirm-title">{confirmation.title||'Are you sure?'}</h2><p id="portal-confirm-message">{confirmation.message}</p><div className="form-actions"><button type="button" autoFocus onClick={()=>finish(false)}>Cancel</button><button type="button" className={confirmation.danger?'danger-action':'primary'} onClick={()=>finish(true)}>{confirmation.confirmLabel||'Continue'}</button></div></Modal>}
 </SessionContext.Provider>;
}
export function PasswordInput({id,label,...props}){const [visible,setVisible]=useState(false),input=useRef(null);useEffect(()=>{const form=input.current?.form;const mask=()=>setVisible(false);form?.addEventListener('submit',mask);window.addEventListener('pageshow',mask);return()=>{form?.removeEventListener('submit',mask);window.removeEventListener('pageshow',mask);};},[]);return <><label htmlFor={id}>{label}</label><div className="password-control"><input ref={input} {...props} id={id} name={id} type={visible?'text':'password'} required maxLength={128}/><button type="button" className="password-toggle" aria-controls={id} aria-label={`${visible?'Hide':'Show'} ${label.toLowerCase()}`} aria-pressed={visible} title={`${visible?'Hide':'Show'} ${label.toLowerCase()}`} onClick={()=>setVisible(v=>!v)}><Icon name={visible?'eye-off':'eye'}/></button></div></>;}
export function Table({headers,rows,className=''}){return <table className={'portal-table '+className}><thead><tr>{headers.map(h=><th scope="col" key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table>;}
export function Pagination({page,total,size=20,onPage,loading=false,noun='items',className=''}){
 const pages=Math.max(1,Math.ceil(total/size));
 return <nav className={'pagination documents-pagination '+className} aria-label={noun+' pages'}>
  <span id="page-info">Page {page} of {pages} · {total.toLocaleString()} {noun}</span>
  <button type="button" id="previous" disabled={loading||page<=1} onClick={()=>onPage(page-1)}><Icon name="chevron-left" size={16}/>Previous</button>
  <button type="button" id="next" disabled={loading||page>=pages} onClick={()=>onPage(page+1)}>Next<Icon name="chevron-right" size={16}/></button>
 </nav>;
}
