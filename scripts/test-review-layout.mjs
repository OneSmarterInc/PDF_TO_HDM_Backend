import './qa-config.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomBytes,randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {createPool} from '../db/index.mjs';
import {passwordHash} from '../security.mjs';

const base='http://127.0.0.1:4318';
const user=randomUUID(), batch=randomUUID(), first=randomUUID(), second=randomUUID();
const username='qa_layout_'+user.slice(0,8), password=randomBytes(24).toString('base64url');
const pool=createPool(), browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const original=JSON.parse(await fs.readFile('output/migration-after/legacy-A-digital.json','utf8')).pages[0];
 const preview=await fs.readFile('test/fixtures/legacy-A-preview.png');
 const field=original.fields.findIndex(item=>item.label==='Patient name');
 assert.ok(field>=0);
 const result={pages:[original,{...original,number:2}],verification:{
  status:'attention',issues:[{page:2,field,message:'Synthetic review issue.'}],
 }};
 await pool.query("INSERT INTO users(id,username,full_name,role,password_hash,must_change_password) VALUES($1,$2,'Review layout QA','user',$3,false)",
  [user,username,await passwordHash(password)]);
 for(const [id,name] of [[first,'Synthetic review A.pdf'],[second,'Synthetic review B.pdf']]){
  await pool.query("INSERT INTO documents(id,owner_id,name,sha256,status,result,batch_id) VALUES($1,$2,$3,repeat('0',64),'complete',$4,$5)",
   [id,user,name,result,batch]);
  for(const page of [1,2]){
   await pool.query('INSERT INTO document_assets(document_id,name,data) VALUES($1,$2,$3)',[id,'page-'+page+'.png',preview]);
  }
 }
 const page=await browser.newPage({viewport:{width:1440,height:950}});
 assert.equal((await page.request.post(base+'/api/auth/login',{headers:{Origin:base},data:{username,password}})).status(),200);
 await page.goto(base+'/portal?document='+first);
 await page.locator('#results').waitFor();
 assert.equal(await page.locator('#verification-result').count(),0);
 assert.equal(await page.getByRole('link',{name:'View batch'}).getAttribute('href'),'/portal?batch='+batch);
 assert.equal(await page.getByRole('button',{name:'Export Excel'}).getAttribute('title'),'Export Excel');
 for(const selector of ['.review-switch summary img','#discard-edits img','summary[aria-label="More exports"] img']){
  await page.locator(selector).evaluate(image=>image.decode());
 }
 await page.locator('.review-switch summary').click();
 const current=page.locator('.review-document-option[aria-current=page]');
 const other=page.getByRole('link',{name:'Synthetic review B.pdf'});
 await current.waitFor();
 assert.equal(await current.getAttribute('class'),await other.getAttribute('class'));
 await other.click();
 await page.getByRole('heading',{name:'Synthetic review B.pdf'}).waitFor();

 await page.locator('.review-issues summary').click();
 await page.getByRole('button',{name:/Page 2: Patient name/}).click();
 const marker=page.locator('#source-marker');
 await marker.waitFor({state:'visible'});
 await page.waitForFunction(()=>parseFloat(document.querySelector('#source-zoom').value)>100);
 assert.match(await page.locator('#source-image').getAttribute('src'),/page-2.png$/);
 const fullPdf=page.getByRole('link',{name:'Open full PDF',exact:true});
 assert.equal(await fullPdf.getAttribute('target'),'_blank');
 assert.equal(await fullPdf.getAttribute('href'),'/api/documents/'+second+'/original.pdf#page=2');
 const chrome=element=>{
  const style=getComputedStyle(element);
  return [style.minHeight,style.color,style.borderColor,style.borderRadius,style.fontSize,style.textDecorationLine];
 };
 assert.deepEqual(await fullPdf.evaluate(chrome),await page.getByRole('button',{name:'Fit width'}).evaluate(chrome));

 const divider=page.getByRole('separator',{name:'Resize extracted fields and PDF panes'});
 const fields=page.locator('.review-fields-pane'), pdf=page.locator('#source-panel');
 assert.ok((await fields.boundingBox()).width>(await pdf.boundingBox()).width);
 await page.locator('#source-zoom').fill('137');
 await page.locator('#source-zoom').press('Enter');
 await divider.scrollIntoViewIfNeeded();
 const handle=await divider.boundingBox(),before=(await fields.boundingBox()).width;
 await page.mouse.move(handle.x+handle.width/2,handle.y+40);
 await page.mouse.down();
 await page.mouse.move(handle.x+handle.width/2+90,handle.y+40,{steps:5});
 await page.mouse.up();
 assert.ok((await fields.boundingBox()).width>before+50);
 assert.equal(await page.locator('#source-zoom').inputValue(),'137%');
 await divider.focus();
 await divider.press('Home');
 assert.equal(await divider.getAttribute('aria-valuenow'),'35');
 await divider.press('End');
 assert.equal(await divider.getAttribute('aria-valuenow'),'65');
 assert.equal(await pdf.evaluate(el=>getComputedStyle(el).position),'sticky');
 if(process.env.REVIEW_SCREENSHOTS==='1'){
  await divider.press('Home');
  await divider.press('Shift+ArrowRight');
  await divider.press('Shift+ArrowRight');
  await divider.evaluate(el=>el.blur());
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:'tmp/review-layout-desktop.png'});
 }

 await page.setViewportSize({width:390,height:844});
 assert.equal(await divider.isVisible(),false);
 await page.getByRole('button',{name:'Extracted fields',exact:true}).click();
 await page.locator('#page-nav button').nth(2).click();
 await page.getByRole('button',{name:/^Patient name:.*Show in original$/}).click();
 await marker.waitFor({state:'visible'});
 assert.match(await page.locator('#source-image').getAttribute('src'),/page-2.png$/);
 assert.ok(await fullPdf.isVisible());
 await page.getByRole('button',{name:'Back to selected field'}).click();
 await page.waitForFunction(()=>document.activeElement?.matches('.selected-field .field-display'));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 if(process.env.REVIEW_SCREENSHOTS==='1'){
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:'tmp/review-layout-mobile.png'});
 }
 console.log('PASS: review toolbar, batch switcher, issue navigation, draggable and keyboard divider, zoom preservation, and mobile return.');
}finally{
 await browser.close();
 try{
  await pool.query('DELETE FROM documents WHERE owner_id=$1',[user]);
  await pool.query('DELETE FROM sessions WHERE user_id=$1',[user]);
  await pool.query("UPDATE users SET active=false,password_hash='!' WHERE id=$1",[user]);
 }finally{await pool.end();}
}
