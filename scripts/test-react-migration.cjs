require('./qa-config.cjs');
const {chromium}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{
 const qa=JSON.parse(fs.readFileSync('tmp/qa-account.json')),context=await browser.newContext({viewport:{width:1440,height:950}});
 await context.addCookies([{name:'clarity_session',value:qa.adminCookie.split('=')[1],url:'http://127.0.0.1:4318'}]);
 const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/documents',r=>r.request().method()==='POST'?r.continue({headers:{...r.request().headers(),'x-process-new-copy':'1'}}):r.continue());await page.goto('http://127.0.0.1:4318/portal');await page.locator('#file').waitFor();
 let uploads=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/api/documents'))uploads++;});
 await page.locator('#file').setInputFiles('test/fixtures/legacy-A-digital.pdf');await page.locator('#confirmation').waitFor({state:'visible'});assert.equal(uploads,0);
 await page.locator('#confirm-process').click();await page.locator('#results').waitFor({state:'visible',timeout:300000});assert.equal(uploads,1);
 const id=await page.evaluate(()=>sessionStorage.getItem('documentId'));let doc=await(await page.request.get('http://127.0.0.1:4318/api/documents/'+id)).json();
 assert.ok(doc.pages[0].fields.length>30);await page.getByRole('button',{name:/Patient name:.*Show in original/}).first().click();assert.ok(await page.locator('#source-marker').isVisible());
 await page.getByRole('button',{name:'Edit Patient name',exact:true}).first().click();const index=doc.pages[0].fields.findIndex(f=>f.label==='Patient name');
 await page.locator('[id="entry-0:'+index+'"]').fill('REACT DJANGO REVIEW');assert.equal(await page.locator('#download-excel').isDisabled(),true);
 await page.locator('#save-edits').click();await page.waitForFunction(()=>document.querySelector('#edit-status').textContent==='All changes saved');
 doc=await(await page.request.get('http://127.0.0.1:4318/api/documents/'+id)).json();assert.equal(doc.pages[0].fields[index].value,'REACT DJANGO REVIEW');assert.ok(doc.verification.issues.some(i=>i.code==='source_difference'));
 await page.locator('#edit-all').click();const account=doc.pages[0].fields.findIndex(f=>f.label==='Patient account'),address=doc.pages[0].fields.findIndex(f=>f.label==='Address'),check=doc.pages[0].fields.findIndex(f=>f.label==='Outside laboratory');
 await page.locator('[id="entry-0:'+account+'"]').fill('00123456789');await page.locator('[id="entry-0:'+address+'"]').fill('');await page.locator('[id="entry-0:'+check+'"]').selectOption('None selected');await page.locator('#save-edits').click();await page.waitForFunction(()=>document.querySelector('#edit-status').textContent==='All changes saved');
 fs.mkdirSync('tmp/migration-downloads',{recursive:true});
 for(const [button,ext] of [['download-excel','xlsx'],['download-text','txt'],['download-json','json']]){if(ext!=='xlsx')await page.locator('.export-menu summary').click();const download=page.waitForEvent('download');await page.locator('#'+button).click();await(await download).saveAs('tmp/migration-downloads/review.'+ext);}
 const exported=JSON.parse(fs.readFileSync('tmp/migration-downloads/review.json'));assert.equal(exported.pages[0].fields[index].value,'REACT DJANGO REVIEW');assert.equal(exported.pages[0].fields[address].value,'');assert.equal(exported.pages[0].fields[account].value,'00123456789');assert.equal(exported.pages[0].fields[check].value,'None selected');
 const ExcelJS=require('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.readFile('tmp/migration-downloads/review.xlsx');assert.ok(JSON.stringify(book.getWorksheet('Results').getSheetValues()).includes('REACT DJANGO REVIEW'));
 await page.reload();await page.locator('#results').waitFor();assert.ok(await page.getByRole('button',{name:/Patient name: REACT DJANGO REVIEW/}).count());
 await page.locator('#search').fill('Patient name');assert.equal(await page.locator('.edit-field').count(),1);await page.locator('#search').fill('');await page.locator('#page-nav').getByRole('button',{name:/Page 1/}).click();await page.locator('#text-tab').click();await page.locator('#review').waitFor();await page.locator('#organized-tab').click();
 await page.getByRole('button',{name:'Edit Patient name',exact:true}).click();await page.locator('[id="entry-0:'+index+'"]').fill('UNSAVED');await page.getByRole('button',{name:'Open navigation',exact:true}).click();await page.getByRole('link',{name:'My documents',exact:true}).click();await page.locator('.portal-confirm').getByRole('button',{name:'Cancel',exact:true}).click();await page.getByRole('button',{name:'Close navigation',exact:true}).click();await page.locator('#discard-edits').click();await page.locator('.portal-confirm').getByRole('button',{name:'Discard changes',exact:true}).click();
 if(!process.argv.includes('--check-retention')){
  fs.writeFileSync('tmp/migration-document.json',JSON.stringify({id}));fs.writeFileSync('tmp/persisted-document.json',JSON.stringify({id}));
 }
 for(const width of [1440,390]){await page.setViewportSize({width,height:950});for(const route of ['/login','/change-password','/portal?document='+id,'/documents','/admin','/admin/users','/admin/audit']){await page.goto('http://127.0.0.1:4318'+route);if(route.includes('document='))await page.locator('#results').waitFor();else if(route==='/admin')await page.locator('.metric').first().waitFor();else if(route==='/admin/users')await page.getByRole('button',{name:'View / edit'}).first().waitFor();else if(route==='/admin/audit')await page.getByRole('button',{name:'View details'}).first().waitFor();else await page.locator('form, .portal-table').first().waitFor();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'Overflow '+route+' '+width);}}
 if(process.argv.includes('--check-retention')){
 // Closing the reader keeps the saved PDF. A fresh sign-in can reopen it.
 await page.goto('http://127.0.0.1:4318/portal?document='+id);
 await page.locator('#reset').click();
 await page.locator('.portal-confirm').getByRole('button',{name:'Close document',exact:true}).click();
 await page.locator('#welcome').waitFor();
 await page.getByRole('button',{name:'Open navigation'}).click();
 await page.getByRole('button',{name:'Sign out',exact:true}).click();
 await page.locator('.portal-confirm').getByRole('button',{name:'Sign out',exact:true}).click();
 await page.waitForURL('**/login');
 await page.locator('#username').fill(qa.username);
 await page.locator('#password').fill(qa.password);
 await page.locator('#submit').click();
 await page.waitForURL('**/portal');
 await page.goto('http://127.0.0.1:4318/documents');
 const saved=page.locator('a[href="/portal?document='+id+'"]');
 await saved.waitFor();
 assert.equal(await page.getByRole('columnheader',{name:'Expires',exact:true}).count(),0);
 await saved.click();
 await page.locator('#results').waitFor();
 assert.equal((await page.request.get('http://127.0.0.1:4318/api/documents/'+id+'/original.pdf')).status(),200);
 await page.goto('http://127.0.0.1:4318/documents');
 const row=page.locator('tr').filter({has:page.locator('a[href="/portal?document='+id+'"]')});
 await row.getByRole('button',{name:'Delete',exact:true}).click();
 await page.locator('.portal-confirm').getByRole('button',{name:'Delete document',exact:true}).click();
 await row.waitFor({state:'hidden'});
 assert.equal((await page.request.get('http://127.0.0.1:4318/api/documents/'+id+'/original.pdf')).status(),404);
 console.log('PASS retention: close keeps the PDF, sign-out/sign-in preserves access, and explicit deletion removes it.');
 }
 assert.deepEqual(errors,[]);console.log('PASS React → Django → OCR: upload confirmation, source highlighting, edits, blanks/IDs/checkboxes, verification, three exports, reload, search, raw text, unsaved-navigation protection, 14 route/viewport checks.');
 }finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1)});
