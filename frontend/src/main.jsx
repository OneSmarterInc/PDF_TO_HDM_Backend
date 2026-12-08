import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {PortalProvider,PasswordInput,Brand,request,jsonOptions,setCsrf} from './shared.jsx';
import {Documents,Administration} from './management.jsx';
import Reader from './reader.jsx';

function Login(){const [error,setError]=useState(''),[busy,setBusy]=useState(false);useEffect(()=>{document.body.className='auth-page';return()=>{document.body.className='';};},[]);async function submit(e){e.preventDefault();if(busy)return;setBusy(true);setError('');try{const data=await request('/api/auth/login',jsonOptions('POST',Object.fromEntries(new FormData(e.currentTarget))));sessionStorage.removeItem('documentId');location.assign(data.user.must_change_password?'/change-password':'/portal');}catch(e){setError(e.message);setBusy(false);}}return <main className="auth-card"><Brand/><p className="eyebrow">DOCUMENT OPERATIONS</p><h1>Welcome back</h1><p className="muted">Sign in to securely process and review your documents.</p><form id="login-form" onSubmit={submit}><label htmlFor="username">Username</label><input id="username" name="username" autoComplete="username" required maxLength={64} autoFocus/><PasswordInput id="password" label="Password" autoComplete="current-password"/><p id="message" role="alert">{error}</p><button className="primary" id="submit" disabled={busy}>{busy?'Signing in…':'Sign in'}</button></form><p className="muted">Need an account or password reset? Contact your portal administrator.</p></main>;}
function Password(){const [error,setError]=useState(''),[busy,setBusy]=useState(false);async function submit(e){e.preventDefault();if(busy)return;setBusy(true);setError('');try{await request('/api/auth/password',jsonOptions('POST',Object.fromEntries(new FormData(e.currentTarget))));location.assign('/portal');}catch(e){setError(e.message);setBusy(false);}}return <main className="auth-card"><p className="eyebrow">ACCOUNT SECURITY</p><h1>Set your password</h1><p className="muted">Choose a password of 6–128 characters. Avoid common passwords and your username.</p><form id="password-form" onSubmit={submit}><PasswordInput id="currentPassword" label="Current password" autoComplete="current-password"/><PasswordInput id="newPassword" label="New password" autoComplete="new-password" minLength={6}/><PasswordInput id="confirmPassword" label="Confirm new password" autoComplete="new-password" minLength={6}/><p id="message" role="alert">{error}</p><button className="primary" id="submit" disabled={busy}>Save password</button></form></main>;}
function App(){const [user,setUser]=useState(null),[error,setError]=useState('');const path=location.pathname;useEffect(()=>{if(path==='/login')return;let live=true;request('/api/auth/me').then(data=>{if(!live)return;setCsrf(data.csrf);if(data.user.must_change_password&&path!='/change-password'){location.replace('/change-password');return;}if(path.startsWith('/admin')&&data.user.role!=='admin'){location.replace('/portal');return;}setUser({...data.user,localReader:data.localReader===true});}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[path]);if(path==='/login')return <Login/>;if(!user)return <main role="status">{error||'Loading workspace…'}{error&&<button onClick={()=>location.reload()}>Retry</button>}</main>;return <PortalProvider user={user}>{path==='/change-password'?<Password/>:path==='/documents'?<Documents/>:path.startsWith('/admin')?<Administration/>:<Reader/>}</PortalProvider>;}
class PortalErrorBoundary extends React.Component {
 state = {failed: false};

 static getDerivedStateFromError() {
  return {failed: true};
 }

 render() {
  if (!this.state.failed) return this.props.children;
  return <main className="portal-main">
   <h1>The workspace could not be displayed</h1>
   <p>Reload the page to try again.</p>
   <button type="button" onClick={() => location.reload()}>Reload</button>
  </main>;
 }
}

createRoot(document.getElementById('root')).render(<PortalErrorBoundary><App/></PortalErrorBoundary>);
