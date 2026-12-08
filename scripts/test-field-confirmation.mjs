import './qa-config.cjs';
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {createPool} from '../db/index.mjs';
import {passwordHash} from '../security.mjs';

const base='http://127.0.0.1:4318';
const owner=randomUUID(), id=randomUUID(), username='qa_confirm_'+owner.slice(0,8);
const password=randomBytes(24).toString('base64url'), pool=createPool();
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 await pool.query("INSERT INTO users(id,username,full_name,role,password_hash,must_change_password) VALUES($1,$2,'Confirm QA','user',$3,false)",[owner,username,await passwordHash(password)]);
 const field={group:'Financial',label:'Total charge',value:'200.00',status:'format-checked',rawValue:'200.00',verification:{status:'attention',messages:['Service charges do not match the printed total.']}};
 const result={pages:[{number:1,type:'Professional claim',fields:[field],serviceLines:[{values:['','','','','','','','100.00']}]}]};
 await pool.query("INSERT INTO documents(id,owner_id,name,sha256,status,result) VALUES($1,$2,'Synthetic review.pdf',$3,'complete',$4)",[id,owner,'a'.repeat(64),result]);
 const page=await browser.newPage({viewport:{width:390,height:850}});
 const login=await page.request.post(base+'/api/auth/login',{headers:{Origin:base},data:{username,password}});
 assert.equal(login.status(),200);
 const {csrf}=await login.json();
 const headers={Origin:base,'X-CSRF-Token':csrf};
 const endpoint=base+'/api/documents/'+id;
 await page.goto(base+'/portal?document='+id);
 await page.locator('#review-only').check();
 const icon=page.getByRole('button',{name:'Confirm Total charge as correct'});
 const pencil=page.getByRole('button',{name:'Edit Total charge',exact:true});
 const display=page.locator('.field-display').first();
 for(const width of [390,1440]){
  await page.setViewportSize({width,height:900});
  const [check,edit,box]=await Promise.all([icon.boundingBox(),pencil.boundingBox(),display.boundingBox()]);
  assert.ok(check.x>=box.x&&check.x+check.width<=edit.x&&edit.x+edit.width<=box.x+box.width);
 }
 await icon.click();
 await page.getByRole('button',{name:'Confirm as correct',exact:true}).click();
 await icon.waitFor({state:'hidden'});
 await page.getByText('No fields match your filters.',{exact:true}).waitFor();
 const saved=await (await page.request.get(endpoint)).json();
 assert.equal(saved.pages[0].fields[0].value,'200.00');
 assert.equal(saved.pages[0].fields[0].rawValue,'200.00');
 assert.equal(saved.pages[0].fields[0].userEdited,undefined);
 assert.equal(saved.pages[0].fields[0].manuallyConfirmed,true);
 assert.ok(saved.verification.issues.some(issue=>issue.code==='total'));
 assert.equal((await page.request.patch(endpoint,{headers,data:{page:0,field:0,confirm:true,version:0}})).status(),409);
 await page.reload();
 await page.getByText(/Reviewed.*Automatic warning/).waitFor();
 console.log('PASS: check icon fits on mobile and desktop, confirmation persists, value is untouched, warning remains and stale writes are rejected.');
} finally {
 await browser.close();
 try {
  await pool.query('DELETE FROM documents WHERE id=$1 AND owner_id=$2',[id,owner]);
  await pool.query('DELETE FROM sessions WHERE user_id=$1',[owner]);
  await pool.query('UPDATE users SET active=false WHERE id=$1',[owner]);
 } finally {await pool.end();}
}
