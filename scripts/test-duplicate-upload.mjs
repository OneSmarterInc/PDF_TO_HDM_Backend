import './qa-config.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {createPool} from '../db/index.mjs';
import {passwordHash} from '../security.mjs';

const base = 'http://127.0.0.1:4318';
const filename = 'test/fixtures/legacy-blank.pdf';
const pdf = await fs.readFile(filename);
const sha256 = createHash('sha256').update(pdf).digest('hex');
const password = randomBytes(30).toString('base64url');
const users = Array.from({length:2}, () => {
  const id = randomUUID();
  return {id, username:'qa_duplicate_'+id.slice(0,8)};
});
const saved = randomUUID();
const pool = createPool();
const browser = await chromium.launch({channel:'msedge',headless:true});
try {
  for (const user of users) {
    await pool.query("INSERT INTO users(id,username,full_name,role,password_hash,must_change_password) VALUES($1,$2,'Duplicate QA','user',$3,false)", [user.id,user.username,await passwordHash(password)]);
  }
  await pool.query("INSERT INTO documents(id,owner_id,name,sha256,status,result) VALUES($1,$2,'Previously reviewed.pdf',$3,'complete',$4)", [saved,users[0].id,sha256,{pages:[],verification:{status:'passed',passedFields:0,checkedFields:0,issues:[]}}]);

  async function signIn(user) {
    const page = await browser.newPage();
    await page.goto(base+'/login');
    await page.locator('#username').fill(user.username);
    await page.locator('#password').fill(password);
    await page.locator('#submit').click();
    await page.waitForURL('**/portal');
    return page;
  }
  async function upload(page) {
    await page.locator('#file').setInputFiles({name:'Renamed duplicate.pdf',mimeType:'application/pdf',buffer:pdf});
    await page.locator('#confirm-process').click();
  }
  const owner = await signIn(users[0]);
  await upload(owner);
  const dialog = owner.getByRole('dialog',{name:'This PDF is already in My documents'});
  await dialog.waitFor();
  await dialog.getByText(/Previously reviewed/).waitFor();
  const started = Date.now();
  await dialog.getByRole('button',{name:'Open saved copy'}).click();
  await owner.locator('#results').waitFor();
  const reopenMs = Date.now()-started;
  assert.equal(await owner.evaluate(()=>sessionStorage.getItem('documentId')),saved);
  const list=await owner.request.get(base+'/api/documents');
  assert.equal(list.status(),200);
  assert.equal((await list.json()).total,1);
  await owner.locator('#reset').click();
  await owner.getByRole('button',{name:'Close document',exact:true}).click();
  await upload(owner);
  await dialog.getByRole('button',{name:'Process a new copy'}).click();
  await owner.waitForFunction(saved=>sessionStorage.getItem('documentId') && sessionStorage.getItem('documentId')!==saved,saved);
  const newId = await owner.evaluate(()=>sessionStorage.getItem('documentId'));
  const copy = await pool.query('SELECT result,sha256 FROM documents WHERE id=$1',[newId]);
  assert.equal(copy.rows[0].sha256,sha256);
  assert.equal(copy.rows[0].result.forceFreshOcr,true);
  await owner.getByRole('link',{name:'Continue in background'}).click();
  await owner.getByRole('heading',{name:'My documents',exact:true}).waitFor();
  await owner.getByRole('row',{name:/Previously reviewed/}).getByRole('link',{name:'Open',exact:true}).waitFor();
  const newRow = owner.getByRole('row',{name:/Renamed duplicate/});
  await newRow.getByText('Processing',{exact:true}).waitFor();
  await newRow.getByRole('link',{name:'View progress'}).click();
  await owner.waitForURL(`**/portal?document=${newId}`);
  await owner.locator('#cancel-job').click();
  await owner.getByRole('dialog').getByRole('button',{name:'Cancel processing',exact:true}).click();
  await owner.locator('#welcome').waitFor();

  const other = await signIn(users[1]);
  await upload(other);
  await other.waitForFunction(()=>Boolean(sessionStorage.getItem('documentId')));
  assert.equal(await other.getByRole('dialog',{name:'This PDF is already in My documents'}).count(),0);
  assert.equal((await other.request.get(base+'/api/documents/'+saved)).status(),404);
  await other.locator('#cancel-job').click();
  await other.getByRole('dialog').getByRole('button',{name:'Cancel processing',exact:true}).click();
  await other.locator('#welcome').waitFor();

  const editedPages = [{number:1,fields:[{label:'Patient name',value:'Saved synthetic edit',userEdited:true}]}];
  await pool.query("UPDATE documents SET result=jsonb_set(result,'{pages}',$2) WHERE id=$1",[saved,JSON.stringify(editedPages)]);
  const {rows:[savedBefore]} = await pool.query('SELECT status,result,version FROM documents WHERE id=$1',[saved]);
  await owner.setViewportSize({width:390,height:844});
  const names = ['First batch duplicate.pdf','Second batch duplicate.pdf','Third batch duplicate.pdf'];
  await owner.locator('#file').setInputFiles(names.map(name=>({name,mimeType:'application/pdf',buffer:pdf})));
  await owner.getByRole('button',{name:'Process 3 PDFs',exact:true}).click();
  const first = owner.locator('.batch-files li').filter({hasText:'First batch duplicate.pdf'});
  const second = owner.locator('.batch-files li').filter({hasText:'Second batch duplicate.pdf'});
  const third = owner.locator('.batch-files li').filter({hasText:'Third batch duplicate.pdf'});
  for (const row of [first,second,third]) {
    await row.getByRole('button',{name:'Process again',exact:true}).waitFor();
    assert.equal(await row.getByRole('link',{name:'Open saved copy'}).getAttribute('href'),'/portal?document='+saved);
  }
  assert.equal(await owner.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  const batchId = new URL(owner.url()).searchParams.get('batch');
  const expectFreshUpload = name => owner.waitForResponse(response=>response.url()===base+'/api/documents' &&
    response.request().method()==='POST' && response.status()===202 &&
    response.request().headers()['x-file-name']===encodeURIComponent(name) &&
    response.request().headers()['x-process-new-copy']==='1');
  const firstAccepted = expectFreshUpload(names[0]);
  await first.getByRole('button',{name:'Process again',exact:true}).click();
  const firstId = (await (await firstAccepted).json()).id;
  const bulkAccepted = Promise.all(names.slice(1).map(expectFreshUpload));
  const processAll = owner.getByRole('button',{name:'Process all duplicates',exact:true});
  await processAll.click();
  await bulkAccepted;
  await processAll.waitFor({state:'hidden'});
  const copies = await pool.query('SELECT id,name,sha256,result FROM documents WHERE owner_id=$1 AND batch_id=$2',[users[0].id,batchId]);
  assert.deepEqual(copies.rows.map(copy=>copy.name).sort(),names);
  assert.equal(copies.rows.find(copy=>copy.name===names[0]).id,firstId);
  assert.ok(copies.rows.every(copy=>copy.id!==saved && copy.sha256===sha256 && copy.result.forceFreshOcr===true));
  assert.deepEqual((await pool.query('SELECT status,result,version FROM documents WHERE id=$1',[saved])).rows[0],savedBefore);
  await owner.reload();
  await first.waitFor();
  await second.waitFor();
  await third.waitFor();
  await owner.getByRole('button',{name:'Cancel batch',exact:true}).click();
  await owner.getByRole('dialog').getByRole('button',{name:'Cancel batch',exact:true}).click();
  await owner.getByText('Cancelled',{exact:true}).first().waitFor();

  console.log('PASS: single and bulk duplicate actions in the same batch, with the original saved result and edits preserved.');
} finally {
  await browser.close();
  try {
    for (const user of users) {
      await pool.query('DELETE FROM documents WHERE owner_id=$1',[user.id]);
      await pool.query('DELETE FROM sessions WHERE user_id=$1',[user.id]);
      await pool.query('UPDATE users SET active=false WHERE id=$1',[user.id]);
    }
  } finally { await pool.end(); }
}
