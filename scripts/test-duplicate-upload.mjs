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

  console.log('PASS: exact duplicate detection ignores filename, saved copy opened in '+reopenMs+' ms, force-new creates independent OCR, and another account sees its own upload only.');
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
