require('./qa-config.cjs');
const {chromium} = require('playwright');
const {Pool} = require('pg');
const {hash} = require('argon2');
const {randomBytes,randomUUID} = require('node:crypto');
const assert = require('node:assert/strict');

const base = 'http://127.0.0.1:4318';
const pool = new Pool({connectionString:process.env.DATABASE_URL});
const prefix = 'qa_tables_'+randomBytes(4).toString('hex');
const admin = randomUUID(), password = randomBytes(25).toString('base64url');
const documentId = randomUUID();

async function main(){
  const passwordHash = await hash(password);
  await pool.query("INSERT INTO users(id,username,full_name,role,password_hash,must_change_password) VALUES($1,$2,'Table QA administrator','admin',$3,false)",
    [admin,prefix,passwordHash]);
  await pool.query(`INSERT INTO users(id,username,full_name,role,password_hash,must_change_password,created_at)
    SELECT gen_random_uuid(),$1||'_'||i,'Table fixture '||lpad(i::text,2,'0'),'user','!',false,now()-i*interval '1 second'
    FROM generate_series(1,24) i`,[prefix]);
  await pool.query(`INSERT INTO audit_logs(actor_username,actor_role,action,module,record_id,created_at)
    SELECT $1,'admin','user_created','users',$1||'_'||i,now()-i*interval '1 minute'
    FROM generate_series(1,24) i`,[prefix]);
  await pool.query(`INSERT INTO documents(id,owner_id,name,sha256,status,result,batch_id)
    VALUES($1,$2,'Synthetic overview.pdf',repeat('0',64),'error','{}',$3)`,[documentId,admin,randomUUID()]);

  const browser = await chromium.launch({channel:'msedge',headless:true});
  try{
    const page = await browser.newPage({viewport:{width:1440,height:950}});
    await page.goto(base+'/login');
    await page.locator('#username').fill(prefix);
    await page.locator('#password').fill(password);
    await page.locator('#submit').click();
    await page.waitForURL('**/portal');
    await page.getByRole('heading',{name:'Upload PDFs',exact:true}).waitFor();
    await page.getByRole('button',{name:'Open navigation'}).click();
    const links = page.getByRole('navigation',{name:'Workspace sections'}).getByRole('link');
    assert.deepEqual((await links.allTextContents()).slice(0,3),['Overview','Upload PDFs','My documents']);
    const loaded = page.waitForResponse(response=>response.url()===base+'/api/admin/stats');
    await links.first().click();
    const stats = await loaded;
    assert.equal(stats.status(),200);
    const initial = await stats.json();
    const {rows:[expected]} = await pool.query(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE status='error')::int AS failed,
      count(*) FILTER (WHERE batch_id IS NOT NULL)::int AS batch_uploads FROM documents`);
    for (const key of Object.keys(expected)) assert.equal(initial.documents[key],expected[key]);
    assert.equal(initial.documentActivity.length,7);
    await pool.query("UPDATE documents SET status='complete' WHERE id=$1",[documentId]);
    const refreshed = page.waitForResponse(response=>response.url()===base+'/api/admin/stats');
    await page.getByRole('button',{name:'Refresh overview'}).click();
    const updated = await (await refreshed).json();
    assert.equal(updated.documents.ready,initial.documents.ready+1);
    assert.equal(updated.documents.failed,initial.documents.failed-1);
    const ready = page.locator('.overview-breakdown div').filter({has:page.getByText('Ready',{exact:true})}).locator('dd');
    await page.waitForFunction(({value})=>[...document.querySelectorAll('.overview-breakdown div')]
      .some(row=>row.querySelector('dt')?.textContent.trim()==='Ready' && row.querySelector('dd')?.textContent===value),
    {value:String(updated.documents.ready)});
    assert.equal(await ready.textContent(),String(updated.documents.ready));
    await responsive(page,'overview','#dashboard');
    await page.setViewportSize({width:1440,height:950});
    await page.locator('#recent tbody tr').first().waitFor();
    assert.equal(await page.locator('#recent tbody tr').count(),5);
    const overviewActions=page.locator('.recent-accounts-actions');
    const manage=overviewActions.getByRole('link',{name:'Manage all users'});
    const history=overviewActions.getByRole('link',{name:'View activity history'});
    assert.equal(await history.getAttribute('href'),'/admin/audit');
    assert.equal(await manage.getAttribute('class'),await history.getAttribute('class'));
    const usersBox=await manage.boundingBox(),historyBox=await history.boundingBox();
    assert.equal(usersBox.y,historyBox.y);
    assert.equal(usersBox.height,historyBox.height);
    await page.setViewportSize({width:320,height:950});
    assert.ok(await overviewActions.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.setViewportSize({width:1440,height:950});
    await page.getByRole('link',{name:'Manage all users'}).click();
    const create = page.getByRole('button',{name:'Create user',exact:true});
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:950});
      const icon = await create.locator('img').boundingBox(), label = await create.locator('span').boundingBox();
      assert.equal(label.x-(icon.x+icon.width),8);
      assert.ok(Math.abs(icon.y+icon.height/2-label.y-label.height/2)<1);
    }
    await page.setViewportSize({width:1440,height:950});
    await page.locator('#filters [name=q]').fill(prefix);
    await page.locator('#filters [name=role]').selectOption('user');
    await page.getByRole('button',{name:'Apply filters',exact:true}).click();
    const users = page.locator('#user-list');
    await page.getByText('Showing 1–20 of 24 users',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Next',exact:true}).click();
    await page.getByText('Showing 21–24 of 24 users',{exact:true}).waitFor();
    assert.equal(await users.locator('tbody tr').count(),4);
    await page.getByLabel('Sort by').selectOption('name-desc');
    await page.getByText('Showing 1–20 of 24 users',{exact:true}).waitFor();
    assert.equal(await users.locator('tbody strong').first().textContent(),'Table fixture 24');
    await page.getByLabel('Per page').selectOption('50');
    await page.getByText('Showing 1–24 of 24 users',{exact:true}).waitFor();
    assert.equal(await users.locator('tbody tr').count(),24);
    const edit = users.getByRole('button',{name:'View / edit',exact:true}).first();
    assert.equal(await edit.locator('img').getAttribute('src'),'/icons/pencil.svg');
    await edit.click();
    await page.getByRole('dialog',{name:'User details'}).waitFor();
    await page.locator('#close-dialog').click();
    assert.equal((await page.request.get(base+'/api/admin/users?sort=invalid')).status(),400);
    await responsive(page,'users','#user-list');

    await page.goto(base+'/admin/audit');
    await page.locator('#audit-filters [name=q]').fill(prefix);
    await page.locator('#audit-filters [name=module]').selectOption('users');
    await page.getByRole('button',{name:'Apply filters',exact:true}).click();
    await page.getByText('Showing 1–20 of 24 events',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Next',exact:true}).click();
    await page.getByText('Showing 21–24 of 24 events',{exact:true}).waitFor();
    await page.getByLabel('Sort by').selectOption('oldest');
    await page.getByText('Showing 1–20 of 24 events',{exact:true}).waitFor();
    await page.getByLabel('Per page').selectOption('50');
    await page.getByText('Showing 1–24 of 24 events',{exact:true}).waitFor();
    const details = page.getByRole('button',{name:'View details',exact:true}).first();
    assert.equal(await details.locator('img').getAttribute('src'),'/icons/eye.svg');
    await details.click();
    const dialog = page.getByRole('dialog',{name:'Account created'});
    await dialog.getByText('Record & request information').click();
    await dialog.getByText(prefix+'_24',{exact:true}).waitFor();
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:/delete/i}).count(),0);
    assert.equal((await page.request.get(base+'/api/admin/audit?sort=invalid')).status(),400);
    await responsive(page,'activity','#audit-list');
    console.log('PASS: sign-in landing, admin menu order, live overview refresh, responsive layout, and user and audit table workflows.');
  } finally {await browser.close();}
}

async function responsive(page,label,selector){
  for(const width of [1440,768,390,320]){
    await page.setViewportSize({width,height:950});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' page overflows at '+width);
    assert.ok(await page.locator(selector).evaluate(el=>el.scrollWidth<=el.clientWidth),label+' table overflows at '+width);
    if(process.env.ADMIN_TABLE_SCREENSHOTS==='1' && [1440,390].includes(width)){
      await page.screenshot({path:'tmp/admin-'+label+'-qa-'+width+'.png'});
    }
  }
}

main().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(async()=>{
  try{
    await pool.query('DELETE FROM documents WHERE id=$1',[documentId]);
    await pool.query('DELETE FROM sessions WHERE user_id=$1',[admin]);
    await pool.query("UPDATE users SET active=false,password_hash='!' WHERE id=$1",[admin]);
    await pool.query('DELETE FROM users WHERE left(username,length($1)+1)=$1||\'_\'',[prefix]);
  }finally{await pool.end();}
}).catch(error=>{console.error(error.message);process.exitCode=1;});
