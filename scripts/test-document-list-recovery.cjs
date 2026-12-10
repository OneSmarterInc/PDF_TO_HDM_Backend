require('./qa-config.cjs');
const {chromium} = require('playwright');
const {Pool} = require('pg');
const assert = require('node:assert/strict');
const {randomBytes, randomUUID} = require('node:crypto');
const {hash} = require('argon2');

const base = 'http://127.0.0.1:4318';
const pool = new Pool({connectionString:process.env.DATABASE_URL});
const users = [];

async function member() {
  const id = randomUUID(), username = 'qa_pages_'+randomBytes(5).toString('hex');
  const password = randomBytes(30).toString('base64url');
  await pool.query("INSERT INTO users(id,username,full_name,role,password_hash,must_change_password) VALUES($1,$2,'Documents QA','user',$3,false)",
    [id,username,await hash(password)]);
  users.push(id);
  return {id,username,password};
}

async function main() {
  const owner = await member(), other = await member(), batch = randomUUID();
  const fixture = (index) => {
    const special = [3,20,21,22,23,43].includes(index);
    const prefix = special ? (index===20 ? 'Special X' : 'Special %') : 'Claims';
    return {name:prefix+' '+String(index).padStart(2,'0')+'.pdf',status:index===21?'error':'complete',
      batch_id:special&&index!==22?batch:null};
  };
  await pool.query(`INSERT INTO documents(id,owner_id,name,sha256,status,result,created_at,batch_id)
    SELECT gen_random_uuid(),$1,name,repeat('0',64),status,'{}'::jsonb,now()-ord*interval '1 second',batch_id
    FROM jsonb_to_recordset($2) AS rows(name text,status text,ord integer,batch_id uuid)`,
    [owner.id,JSON.stringify(Array.from({length:61},(_,ord)=>({...fixture(ord),ord})))]);
  await pool.query("INSERT INTO documents(id,owner_id,name,sha256,status,result,batch_id) VALUES($1,$2,'Special % private.pdf',repeat('0',64),'complete','{}',$3)",
    [randomUUID(),other.id,batch]);
  const browser = await chromium.launch({channel:'msedge',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    await page.goto(base+'/login');
    await page.locator('#username').fill(owner.username);
    await page.locator('#password').fill(owner.password);
    await page.locator('#submit').click();
    await page.waitForURL('**/portal');
    await page.route('**/api/documents?*',route=>route.fulfill({
      status:503,contentType:'application/json',body:JSON.stringify({error:'Temporary list failure'}),
    }),{times:1});
    await page.goto(base+'/documents');
    await page.getByText('Temporary list failure',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Retry',exact:true}).click();
    const waitPage = (number,total) => page.getByText(`Page ${number} of ${total}`,{exact:true}).waitFor();
    await waitPage(1,4);
    assert.equal(await page.locator('#notice').isVisible(),false);
    for (const number of [2,3,4]){
      await page.getByRole('button',{name:'Next',exact:true}).click();
      await waitPage(number,4);
    }
    assert.equal(await page.locator('tbody tr').count(),1);
    const trash=page.getByRole('button',{name:'Delete',exact:true});
    assert.equal(await trash.locator('img').getAttribute('src'),'/icons/trash-2.svg');
    await trash.click();
    await page.getByRole('dialog').getByRole('button',{name:'Delete document',exact:true}).click();
    await waitPage(3,3);
    assert.equal(await page.locator('tbody tr').count(),20);
    assert.ok(await page.getByRole('button',{name:'Next',exact:true}).isDisabled());
    await page.getByLabel('Per page').selectOption('50');
    await waitPage(1,2);
    assert.equal(await page.locator('tbody tr').count(),50);

    await page.getByLabel('Search by filename').fill('special %');
    const filters = page.locator('.documents-filters');
    await filters.getByLabel('Status').selectOption('complete');
    await filters.getByLabel('Upload type').selectOption('batch');
    await page.getByRole('button',{name:'Apply filters',exact:true}).click();
    await page.getByText('Showing 1–3 of 3 documents',{exact:true}).waitFor();
    await page.getByLabel('Sort by').selectOption('name-desc');
    await page.waitForFunction(()=>document.querySelector('tbody strong')?.textContent==='Special % 43.pdf');
    assert.deepEqual(await page.locator('tbody strong').allTextContents(),['Special % 43.pdf','Special % 23.pdf','Special % 03.pdf']);
    assert.equal((await page.request.get(base+'/api/documents?sort=unknown')).status(),400);
    for(const width of [1440,768,390,320]) {
      await page.setViewportSize({width,height:900});
      const upload=page.getByRole('link',{name:'Upload PDFs',exact:true});
      const icon=await upload.locator('img').boundingBox(), label=await upload.locator('span').boundingBox();
      assert.equal(label.x-icon.x-icon.width,8);
      assert.ok(Math.abs(icon.y+icon.height/2-label.y-label.height/2)<1);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.ok(await page.locator('#documents').evaluate(table=>table.scrollWidth<=table.clientWidth));
      assert.ok(await page.getByRole('link',{name:'View batch',exact:true}).first().isVisible());
      if(process.env.DOCUMENTS_SCREENSHOTS==='1' && [1440,390].includes(width)){
        await page.screenshot({path:'tmp/documents-qa-'+width+'.png'});
      }
    }
    await page.getByLabel('Search by filename').fill('no-match');
    await page.getByRole('button',{name:'Apply filters',exact:true}).click();
    await page.getByText('No documents match these filters.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Clear filters',exact:true}).click();
    await waitPage(1,2);
    assert.equal(await page.locator('tbody tr').count(),50);
    const selectPage = page.getByRole('checkbox',{name:'Select all on this page'});
    const rowChecks = page.locator('tbody input[type=checkbox]');
    await rowChecks.nth(0).check();
    await rowChecks.nth(1).check();
    await page.getByText('2 selected on this page',{exact:true}).waitFor();
    assert.ok(await selectPage.evaluate(input=>input.indeterminate));
    const deleteSelected = page.getByRole('button',{name:'Delete selected',exact:true});
    await deleteSelected.click();
    const cancelled = page.getByRole('dialog',{name:'Delete 2 documents?'});
    await cancelled.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await page.locator('tbody tr').count(),50);
    await page.getByRole('button',{name:'Next',exact:true}).click();
    await waitPage(2,2);
    assert.equal(await rowChecks.count(),10);
    assert.equal(await page.locator('tbody input:checked').count(),0);
    await selectPage.check();
    await page.getByText('10 selected on this page',{exact:true}).waitFor();
    assert.equal(await page.locator('tbody input:checked').count(),10);

    const rowHref=await page.locator('tbody tr').first().getByRole('link',{name:'Open',exact:true}).getAttribute('href');
    const failedId=new URL(rowHref,base).searchParams.get('document');
    await page.route('**/api/documents/'+failedId,route=>route.fulfill({
      status:503,contentType:'application/json',body:JSON.stringify({error:'Temporary delete failure'}),
    }),{times:1});
    await deleteSelected.click();
    await page.getByRole('dialog',{name:'Delete 10 documents?'}).getByRole('button',{name:'Delete 10 documents',exact:true}).click();
    await page.getByText('Deleted 9 documents. Could not delete 1 document.',{exact:true}).waitFor();
    await page.getByText('Showing 51–51 of 51 documents',{exact:true}).waitFor();
    assert.equal(await page.locator('tbody input:checked').count(),1);
    await deleteSelected.click();
    await page.getByRole('dialog',{name:'Delete 1 document?'}).getByRole('button',{name:'Delete 1 document',exact:true}).click();
    await waitPage(1,1);
    assert.equal(await page.locator('tbody tr').count(),50);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM documents WHERE owner_id=$1',[other.id])).rows[0].count,1);
    console.log('PASS: document list filters, pagination, mobile actions, page-scoped bulk selection, confirmation and partial-failure recovery.');
  } finally { await browser.close(); }
}

main().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(async()=>{
  try {
    for(const user of users) {
      await pool.query('DELETE FROM documents WHERE owner_id=$1',[user]);
      await pool.query('DELETE FROM sessions WHERE user_id=$1',[user]);
      await pool.query("UPDATE users SET active=false,password_hash='!' WHERE id=$1",[user]);
    }
  } finally {await pool.end();}
}).catch(error=>{console.error(error.message);process.exitCode=1;});
