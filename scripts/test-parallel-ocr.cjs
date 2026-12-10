require('./qa-config.cjs');
const assert = require('node:assert/strict');
const {spawn, spawnSync} = require('node:child_process');
const {createHash, randomBytes, randomUUID} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const {isDeepStrictEqual} = require('node:util');
const ExcelJS = require('exceljs');
const {setTimeout: delay} = require('node:timers/promises');
const argon2 = require('argon2');
const {Pool} = require('pg');

const origin = process.env.APP_ORIGIN;
const db = new Pool({connectionString:process.env.DATABASE_URL});
const maintenanceDb = new Pool({connectionString:process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL});
const platformPython = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const python = process.env.PYTHON_PATH || (fs.existsSync(platformPython) ? platformPython : 'python');
const digital = {label:'short-digital',pages:1,bytes:fs.readFileSync('test/fixtures/legacy-A-digital.pdf')};
const scan = {label:'short-scan',pages:1,bytes:fs.readFileSync('test/fixtures/legacy-B-scan.pdf')};
const combined = spawnSync(python,['-c',[
  'import io,sys,pypdfium2 as pdf',
  'out=pdf.PdfDocument.new()',
  'for path in sys.argv[1:]:',
  '    doc=pdf.PdfDocument(path)',
  '    out.import_pages(doc)',
  '    doc.close()',
  'buf=io.BytesIO(); out.save(buf); sys.stdout.buffer.write(buf.getvalue())',
].join('\n'),'test/fixtures/legacy-A-digital.pdf','test/fixtures/legacy-B-digital.pdf',
  'test/fixtures/legacy-A-digital.pdf','test/fixtures/legacy-B-digital.pdf'],
{windowsHide:true,maxBuffer:20*1024*1024});
assert.equal(combined.status,0,'Could not create the synthetic multi-page fixture');
const longer = {label:'four-page-digital',pages:4,bytes:combined.stdout};
const localDefaults = fs.existsSync('.env') ? require('dotenv').parse(fs.readFileSync('.env')) : {};
const configuredSlots = Number(process.env.OCR_JOB_CONCURRENCY ?? localDefaults.OCR_JOB_CONCURRENCY ?? 1);
const resume = process.argv.includes('--resume-after-mixed');
const threadMatrix = process.argv.includes('--thread-matrix');
const rapidScaling = process.argv.includes('--rapid-scaling');
const ovisBenchmark = process.argv.includes('--ovis');
const ovisOnly = process.argv.includes('--ovis-only');
const ovisMatrix = process.argv.includes('--ovis-matrix');
const selectedOvisMode = process.argv.find(arg=>arg.startsWith('--ovis-mode='))?.slice('--ovis-mode='.length);
if(selectedOvisMode&&!['single','composite','engine','independent'].includes(selectedOvisMode))throw Error('Invalid Ovis benchmark mode');
const loadPhase=process.argv.find(arg=>arg.startsWith('--independent-load='))?.split('=')[1];
const reportPath = process.argv.find(arg => arg.startsWith('--report='))?.slice(9) ??
  (ovisMatrix?'tmp/field-crop-batching-benchmark.json':ovisOnly?'tmp/ovis-ocr-overlap-timing.json':ovisBenchmark?'tmp/ovis-ocr-timing.json':rapidScaling?'tmp/rapidocr-scaling.json':threadMatrix?'tmp/ocr-thread-matrix.json':'tmp/ocr-phase1-report.json');
const report = resume ? JSON.parse(fs.readFileSync(reportPath,'utf8')) : {
  environment:{platform:process.platform,logicalCpus:os.availableParallelism(),configuredSlots,
  hostMemoryBytes:os.totalmem(),readyPollIntervalMs:200}, cases:{}, preservation:{}};
const accounts = [];
const started = [];

async function startPortal(concurrency, profile, overrides={}) {
  const previous = await fetch(origin + '/healthz', {signal:AbortSignal.timeout(1000)}).catch(() => null);
  assert.equal(previous, null, 'Stop the existing isolated QA portal before running the benchmark.');
  const launched = performance.now();
  const profileDir = profile ? fs.mkdtempSync(path.resolve('tmp/phase1-profile-')) : null;
  const profileFile = profileDir ? path.join(profileDir,'worker.ndjson') : '';
  const workerToken=randomBytes(32).toString('hex');
  const launchArgs=process.env.OCR_SOAK_JOB?['scripts/ocr-soak-join.py','run_portal.py']:['run_portal.py'];
  const child = spawn(python, launchArgs, {
    env:{...process.env, OCR_JOB_CONCURRENCY:String(concurrency), OCR_PROFILE:profile?'1':'0',
      OCR_PROFILE_FILE:profileFile,
      OCR_WORKER_PORT:String(Number(new URL(origin).port)+2), OCR_WORKER_TOKEN:workerToken,
      MAX_QUEUED_DOCUMENTS:'12', MAX_PENDING_DOCUMENTS_PER_USER:'6', ...overrides},
    stdio:['ignore','pipe','pipe'], windowsHide:true,
  });
  child.profile = profile;
  child.workerToken=workerToken;
  child.profileDir = profileDir;
  child.profileFile = profileFile;
  child.accepted = new Map();
  child.attempts = new Map();
  const lines = createInterface({input:child.stdout});
  lines.on('line', line => {
    const match = /^(OCR_PROFILE_UPLOAD|OCR_PROFILE_JOB):({.*})$/.exec(line);
    if (!match) return;
    try {
      const item = JSON.parse(match[2]);
      if (!/^[a-f0-9-]{36}$/i.test(item.id)) return;
      if (match[1] === 'OCR_PROFILE_UPLOAD') child.accepted.set(item.id,item);
      else child.attempts.set(item.id,[...(child.attempts.get(item.id) ?? []),item]);
    } catch {}
  });
  if(process.env.OCR_SOAK_JOB){
    createInterface({input:child.stderr}).on('line',line=>{
      if(line.startsWith('OCR_SOAK_JOIN ')) child.soakJoin=line;
      console.error(line);
    });
  }else child.stderr.resume();
  started.push(child);
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw Error('QA portal exited before becoming healthy');
    const response = await fetch(origin + '/healthz', {signal:AbortSignal.timeout(1000)}).catch(() => null);
    if (response?.ok) {
      const health = await response.json();
      if (health.status === 'ok') {
        if(process.env.OCR_SOAK_JOB)assert.ok(child.soakJoin,'QA portal did not confirm resource limits');
        child.launchToHealthMs = performance.now() - launched;
        child.monitor = monitorResources(child.pid);
        return child;
      }
    }
    await delay(500);
  }
  throw Error('QA portal did not become healthy');
}

async function stopPortal(child) {
  child.monitor?.stop();
  if (!child.pid || child.exitCode !== null || child.signalCode) return;
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/PID',String(child.pid),'/T','/F'], {windowsHide:true,encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
  } else child.kill('SIGTERM');
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null || child.signalCode) return;
    await delay(200);
  }
  throw Error('QA benchmark portal did not exit');
}

async function removeProfile(child) {
  if (!child.profileDir) return;
  for (let attempt=0;attempt<10;attempt++) {
    try {
      await fs.promises.rm(child.profileFile,{force:true});
      await fs.promises.rmdir(child.profileDir);
      return;
    } catch (error) {
      if (!['EBUSY','EPERM'].includes(error.code) || attempt===9) throw error;
      await delay(250);
    }
  }
}

async function createMember() {
  const id = randomUUID();
  const username = 'pool-test-' + randomBytes(8).toString('hex');
  const password = randomBytes(32).toString('base64url');
  const hash = await argon2.hash(password,{type:argon2.argon2id,timeCost:3,memoryCost:65536,parallelism:1});
  await db.query("INSERT INTO users(id,username,full_name,role,active,password_hash,must_change_password) VALUES($1,$2,'OCR benchmark member','user',true,$3,false)", [id,username,hash]);
  accounts.push(id);
  const response = await fetch(origin + '/api/auth/login', {
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({username,password}),
  });
  assert.equal(response.status,200);
  const state = await response.json();
  assert.equal(state.user.id,id);
  assert.equal(state.user.role,'user');
  return {id, headers:{Cookie:response.headers.get('set-cookie').split(';')[0],Origin:origin,'X-CSRF-Token':state.csrf}};
}

function hostTicks() {
  return os.cpus().reduce((totals, cpu) => {
    totals.idle += cpu.times.idle;
    totals.all += Object.values(cpu.times).reduce((sum, time) => sum + time,0);
    return totals;
  }, {idle:0,all:0});
}

function monitorResources(rootPid) {
  const modelPid=Number(process.env.OVIS_BENCH_SERVER_PID)||0;
  const host = [];
  let previous = hostTicks();
  const timer = setInterval(() => {
    const current = hostTicks();
    const total = current.all - previous.all;
    if (total > 0) host.push({at:Date.now(), busy:100*(1-(current.idle-previous.idle)/total)});
    previous = current;
  },1000).unref();
  const tree = [];
  let sampler;
  if (process.platform === 'win32' && !process.env.OCR_SOAK_JOB) {
    const command = [
      `$rootPid=${rootPid}`,
      'while (Get-Process -Id $rootPid -ErrorAction SilentlyContinue) {',
      '  $all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId)',
      '  $ids = @($rootPid)',
      '  do { $count = $ids.Count; $ids += @($all | Where-Object { ($ids -contains $_.ParentProcessId) -and ($ids -notcontains $_.ProcessId) } | ForEach-Object ProcessId) } while ($ids.Count -gt $count)',
      ...(modelPid?[ `  $ids += ${modelPid}` ]:[]),
      '  $procs = @(Get-Process -Id $ids -ErrorAction SilentlyContinue | ForEach-Object { @{id=$_.Id; cpu=[double]$_.CPU; rss=$_.WorkingSet64} })',
      '  @{ at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); procs=$procs } | ConvertTo-Json -Compress -Depth 3',
      '  Start-Sleep -Seconds 2',
      '}',
    ].join('\n');
    sampler=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
      {stdio:['ignore','pipe','ignore'],windowsHide:true});
    sampler.on('error',()=>{});
    createInterface({input:sampler.stdout}).on('line', line => {
      try {const row=JSON.parse(line);if(Array.isArray(row.procs))tree.push(row);} catch {}
    });
  }
  return {
    stop(){clearInterval(timer);sampler?.kill();},
    summary(from,to){
      const hostSamples=host.filter(row=>row.at>=from&&row.at<=to);
      const treeSamples=tree.filter(row=>row.at>=from&&row.at<=to);
      let cpuSeconds=0;
      const processCpu = new Map();
      for(let i=1;i<treeSamples.length;i++){
        const prev=new Map(treeSamples[i-1].procs.map(proc=>[proc.id,proc.cpu]));
        for(const proc of treeSamples[i].procs) {
          const delta = Math.max(0,proc.cpu-(prev.get(proc.id)??0));
          cpuSeconds+=delta;
          processCpu.set(proc.id,(processCpu.get(proc.id)??0)+delta);
        }
      }
      const span=treeSamples.at(-1)?.at-treeSamples[0]?.at;
      return {
        hostCpuPercent:hostSamples.length?hostSamples.reduce((sum,row)=>sum+row.busy,0)/hostSamples.length:null,
        sampledProcessTreeCpuSeconds:span>0?cpuSeconds:null,
        sampledCpuSecondsByProcess:[...processCpu].map(([pid,cpuSeconds])=>({pid,cpuSeconds})),
        estimatedProcessTreeCpuCores:span>0?cpuSeconds/(span/1000):null,
        sampledPeakTreeRssBytes:treeSamples.length?Math.max(...treeSamples.map(row=>row.procs.reduce((sum,proc)=>sum+proc.rss,0))):null,
        sampledPeakModelRssBytes:modelPid&&treeSamples.length?Math.max(...treeSamples.map(row=>row.procs.find(proc=>proc.id===modelPid)?.rss??0)):null,
        processTreeSamples:treeSamples.length,
      };
    },
  };
}

function readWorkerProfiles(portal) {
  if (!portal.profileFile || !fs.existsSync(portal.profileFile)) return;
  const attempts = new Map();
  for (const line of fs.readFileSync(portal.profileFile,'utf8').split('\n')) {
    if (!line.startsWith('OCR_PROFILE_JOB:')) continue;
    try {
      const entry = JSON.parse(line.slice('OCR_PROFILE_JOB:'.length));
      if (/^[a-f0-9-]{36}$/i.test(entry.id)) attempts.set(entry.id,[...(attempts.get(entry.id)??[]),entry]);
    } catch { /* A record can still be arriving as the benchmark reads it. */ }
  }
  portal.attempts = attempts;
}

async function submit(member, batch, fixture, fresh = true) {
  const queuedAt = Date.now();
  const response = await fetch(origin + '/api/documents', {
    method:'POST',headers:{...member.headers,'Content-Type':'application/pdf',
      'X-File-Name':encodeURIComponent(fixture.label+'.pdf'),...(batch?{'X-Batch-Id':batch}:{}),
      ...(fresh ? {'X-Process-New-Copy':'1'} : {})},
    body:fixture.bytes,
  });
  assert.equal(response.status,202,'Synthetic upload was not accepted');
  const data = await response.json();
  return {id:data.id, queuedAt, uploadMs:Date.now()-queuedAt, member, batch, fixture};
}

async function collect(portal, jobs, mustOverlap = false, timeoutMs = 600000) {
  const ids = jobs.map(job => job.id);
  let observedOverlap = false;
  const observed = new Map();
  const processing = new Map();
  const docs = new Map();
  let peakRunning=0,peakQueued=0;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && observed.size < ids.length) {
    const {rows} = await db.query('SELECT id,owner_id,status FROM documents WHERE id=ANY($1)',[ids]);
    assert.equal(rows.length,jobs.length);
    peakRunning=Math.max(peakRunning,rows.filter(row=>row.status==='processing').length);
    peakQueued=Math.max(peakQueued,rows.filter(row=>row.status==='queued').length);
    const tick = Date.now();
    if (new Set(rows.filter(row=>row.status==='processing').map(row=>row.owner_id)).size>=2) observedOverlap=true;
    for (const row of rows) {
      const job = jobs.find(entry=>entry.id===row.id);
      assert.equal(row.owner_id,job.member.id);
      if (row.status === 'processing' && !processing.has(row.id)) processing.set(row.id,tick);
      if (row.status === 'error') {
        observed.set(row.id,{failed:true, observedAt:tick});
        continue;
      }
      if (row.status !== 'complete' || observed.has(row.id)) continue;
      const response = await fetch(origin+'/api/documents/'+job.id,{headers:job.member.headers});
      assert.equal(response.status,200);
      const doc = await response.json();
      assert.equal(doc.status,'complete');
      assert.equal(doc.pages.length,job.fixture.pages);
      const ready = Date.now();
      const preview = await fetch(origin+'/api/documents/'+job.id+'/page-1.png',{headers:job.member.headers});
      assert.equal(preview.status,200);
      const previewBytes = Buffer.from(await preview.arrayBuffer());
      assert.ok(previewBytes.length > 0);
      observed.set(row.id,{observedAt:ready,previewAt:Date.now()});
      docs.set(row.id,{doc,previewBytes});
    }
    if(observed.size < ids.length) await delay(200);
  }
  if (mustOverlap) assert.ok(observedOverlap,'Expected distinct owners to process concurrently');
  if (portal.profile) {
    for(let attempt=0;attempt<25;attempt++){
      readWorkerProfiles(portal);
      if (jobs.every(job=>!observed.has(job.id)||portal.attempts.has(job.id))) break;
      await delay(200);
    }
  }
  const entries=jobs.map(job=>{
    const attempts=portal.attempts.get(job.id)??[];
    const stage=attempts.at(-1);
    const accepted=portal.accepted.get(job.id);
    const result=observed.get(job.id);
    const data=docs.get(job.id);
    return {fixture:job.fixture.label,pages:job.fixture.pages,id:job.id,
      status:!result?'timeout':result.failed?'error':'complete',uploadMs:job.uploadMs,
      queueWaitMs:accepted&&attempts[0]?attempts[0].assignedAtMs-accepted.acceptedAtMs:null,
      uploadToCommitMs:stage?.assetsReadyAtMs?stage.assetsReadyAtMs-job.queuedAt:null,
      acceptedToCommitMs:accepted&&stage?.assetsReadyAtMs?stage.assetsReadyAtMs-accepted.acceptedAtMs:null,
      observedStartMs:processing.has(job.id)?processing.get(job.id)-job.queuedAt:null,
      observedReadyMs:result&&!result.failed?result.observedAt-job.queuedAt:null,
      observedFirstPreviewMs:result?.previewAt?result.previewAt-job.queuedAt:null,
      legacyProcessingMs:data?.doc.timings.totalMs??null,
      attempts:portal.profile?attempts.length:null,
      processingRetries:portal.profile?attempts.filter(attempt=>attempt.outcome==='retry').length:null,
      acceptance:accepted??null,stages:stage??null};
  });
  const from=Math.min(...jobs.map(job=>job.queuedAt));
  const to=Math.max(...jobs.map(job=>observed.get(job.id)?.observedAt??Date.now()));
  return {entries,docs,resources:portal.monitor.summary(from,to),observedOverlap,peakRunning,peakQueued,
    startup:{launchToHealthMs:portal.launchToHealthMs,coordinatorSetupMs:entries[0]?.stages?.coordinatorSetupMs??null},
    wallMs:to-from,throughputPerMinute:entries.filter(item=>item.status==='complete').length*60000/(to-from)};
}

function recordCase(label,result){
  const {docs,...summary}=result;
  report.cases[label]=summary;
  fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
  console.log(label+': '+JSON.stringify({wallMs:summary.wallMs,resources:summary.resources,jobs:summary.entries.map(entry=>({
    fixture:entry.fixture,status:entry.status,readyMs:entry.observedReadyMs,
    rapidMs:entry.stages?.rapidPageInferenceMs,tesseractMs:entry.stages?.tesseractPageInferenceMs}))}));
  assert.ok(summary.entries.every(entry=>entry.status==='complete'), 'A benchmark document failed or timed out');
  assert.ok(summary.entries.every(entry=>!entry.stages||entry.stages.outcome==='complete'), 'Unexpected profiling outcome');
  return docs;
}

async function workbook(job,raw){
  const response = await fetch(origin+'/api/documents/'+job.id+'/export.xlsx'+(raw?'?raw=1':''),
    {headers:job.member.headers});
  assert.equal(response.status,200,'Public workbook download failed');
  const bytes = Buffer.from(await response.arrayBuffer());
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  assert.ok(book.worksheets.length);
  const xml = spawnSync(python,['-c',[
    'import hashlib, io, json, sys, zipfile',
    'with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as workbook:',
    '    assert workbook.testzip() is None',
    "    print(json.dumps({name: hashlib.sha256(workbook.read(name)).hexdigest() for name in sorted(workbook.namelist()) if name.startswith('xl/') and name.endswith('.xml')}))",
  ].join('\n')],{input:bytes,encoding:'utf8',windowsHide:true});
  assert.equal(xml.status,0,'Could not validate workbook XML');
  const parts = JSON.parse(xml.stdout);
  assert.ok(parts['xl/styles.xml'] && parts['xl/workbook.xml']);
  return parts;
}

async function workbooks(job) {
  const standard = await workbook(job,false);
  return [standard,await workbook(job,true)];
}

async function saveCorrection(job,doc){
  const field=doc.pages[0].fields.findIndex(item=>item.label==='Patient name');
  assert.ok(field>=0,'Missing synthetic field for parity edit');
  const endpoint=origin+'/api/documents/'+job.id;
  const response=await fetch(endpoint,{method:'PATCH',headers:{...job.member.headers,'Content-Type':'application/json'},
    body:JSON.stringify({page:0,field,value:'SYNTHETIC QA EDIT',version:doc.version})});
  assert.equal(response.status,200,'Public correction save failed');
  const saved=await response.json();
  const reload=await fetch(endpoint,{headers:job.member.headers});
  assert.equal(reload.status,200);
  const readback=await reload.json();
  const {rows:[row]}=await db.query('SELECT result,version FROM documents WHERE id=$1',[job.id]);
  for (const result of [saved,readback,row.result]) {
    assert.equal(result.pages[0].fields[field].value,'SYNTHETIC QA EDIT');
    assert.deepEqual(result.pages[0].fields[field].bbox,doc.pages[0].fields[field].bbox);
  }
  assert.equal(readback.version,doc.version+1);
  assert.equal(saved.version,readback.version);
  assert.equal(row.version,readback.version);
  assert.equal(readback.created_at,doc.created_at);
  assert.ok(!Number.isNaN(Date.parse(saved.verification.checkedAt)));
  return readback;
}
function stableResult(doc){
  const {checkedAt,...verification}=doc.verification;
  return {pages:doc.pages,verification,version:doc.version};
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const digestJson = value => digest(JSON.stringify(value));

async function threadParity(job,output) {
  const {pages,verification}=stableResult(output.doc);
  const [standard,raw]=await workbooks(job);
  return {
    values:digestJson(pages.map(page=>page.fields.map(field=>[field.label,field.value]))),
    validation:digestJson(verification),
    sourceCoordinates:digestJson(pages.map(page=>[page.width,page.height,page.rotationDegrees,
      page.fields.map(field=>[field.bbox,field.options?.map(option=>option.bbox)])])),
    extraction:digestJson(pages),
    preview:digest(output.previewBytes),
    standardWorkbookXml:digestJson(standard),
    rawWorkbookXml:digestJson(raw),
  };
}

async function scalingParity(job,output) {
  const hashes = await threadParity(job,output);
  hashes.previewPages = [hashes.preview];
  for (const page of output.doc.pages.slice(1)) {
    const asset=await fetch(origin+'/api/documents/'+job.id+'/page-'+page.number+'.png',{headers:job.member.headers});
    assert.equal(asset.status,200);
    hashes.previewPages.push(digest(Buffer.from(await asset.arrayBuffer())));
  }
  return hashes;
}

async function processedAuditCounts(ids) {
  const {rows}=await db.query(
    "SELECT record_id,count(*)::int AS count FROM audit_logs WHERE action='document_processed' AND record_id=ANY($1) GROUP BY record_id",
    [ids]);
  return new Map(rows.map(row=>[row.record_id,row.count]));
}

async function checkScalingCancellation(portal,owner) {
  const active=await submit(owner,randomUUID(),digital);
  const queued=await submit(owner,randomUUID(),scan);
  const deadline=Date.now()+30000;
  let reading=false;
  while(Date.now()<deadline) {
    const response=await fetch(origin+'/api/documents/'+active.id,{headers:owner.headers});
    const document=await response.json();
    if(document.status==='processing' && document.message.includes('both OCR engines')) {
      reading=true;
      break;
    }
    await delay(150);
  }
  assert.ok(reading,'Did not observe active page OCR before cancellation');
  const waiting=await fetch(origin+'/api/documents/'+queued.id,{headers:owner.headers});
  assert.equal((await waiting.json()).status,'queued');
  for (const job of [queued,active]) {
    const route=origin+'/api/documents/'+job.id;
    const deleted=await fetch(route,{method:'DELETE',headers:owner.headers});
    assert.equal(deleted.status,200);
    assert.equal((await deleted.json()).cancelled,true);
    assert.equal((await fetch(route,{headers:owner.headers})).status,404);
  }
  const replacement=await submit(owner,randomUUID(),digital);
  const result=await collect(portal,[replacement]);
  assert.equal(result.entries[0].status,'complete');
  const committed=await processedAuditCounts([active.id,queued.id,replacement.id]);
  assert.equal(committed.size,1);
  assert.equal(committed.get(replacement.id),1);
  return {activeCancelled:true,queuedCancelled:true,cancelledCommits:0,replacementCommits:1};
}

async function runRapidScaling() {
  assert.ok(!threadMatrix&&!resume,'Choose one benchmark mode');
  function fixture(label,file) {
    return {label,pages:1,bytes:fs.readFileSync('test/fixtures/'+file)};
  }
  const corpus=[digital,scan,fixture('short-digital-b','legacy-B-digital.pdf'),
    fixture('short-skewed-scan','legacy-B-skew.pdf'),longer,
    fixture('short-blank','legacy-blank.pdf')];
  const backlog=[...corpus,digital,scan];
  report.scaling={fixtureOrder:backlog.map(item=>item.label),fixtures:corpus.map(item=>({
    label:item.label,pages:item.pages,sha256:digest(item.bytes),
  })),threadProfile:'Matched one-slot current settings; crop subprocess limit 2',sample:'One sustained burst per worker count'};
  const reference = new Map();
  const historicalPath='tmp/ocr-thread-matrix.json';
  const historical = fs.existsSync(historicalPath) ? JSON.parse(fs.readFileSync(historicalPath,'utf8')).matrix : null;
  for (const workers of [1,2]) {
    const portal=await startPortal(workers,true,{
      OCR_QA_THREAD_PROFILE:'current', OCR_FIELD_PROCESSES:'2', OCR_SELECTIVE_CLOSEUPS:'0', OCR_PROFILE_DETAIL:'1',
    });
    const members=await Promise.all(Array.from({length:4},()=>createMember()));
    const jobs=[];
    for (const [index,input] of backlog.entries()) {
      jobs.push(await submit(members[index%members.length],randomUUID(),input));
    }
    const label='rapid-sustained-'+workers;
    const result=await collect(portal,jobs,workers===2,25*60*1000);
    recordCase(label,result);
    const commits=await processedAuditCounts(jobs.map(job=>job.id));
    assert.equal(commits.size,jobs.length);
    const {entries}=result;
    for (const [index,job] of jobs.entries()) {
      const entry=entries[index];
      assert.equal(commits.get(job.id),1,'Expected one result commit per document');
      assert.equal(entry.attempts,1,'Expected one successful attempt per document');
      assert.ok(entry.stages.rapidPageDetOrtMs>0,'Detailed ONNX timing missing');
      if(entry.stages.cropFieldsRequested) assert.ok(entry.stages.rapidCropRecOrtMs>0,'Detailed crop timing missing');
      entry.workflowTemperature=entry.stages.tesseractWarm?'warm-slot':'cold-slot';
      entry.commitCount=commits.get(job.id);
      entry.hashes=await scalingParity(job,result.docs.get(job.id));
      if (!reference.has(job.fixture.label)) reference.set(job.fixture.label,entry.hashes);
      assert.deepEqual(entry.hashes,reference.get(job.fixture.label),'Corpus output changed for '+job.fixture.label);
      if (job.fixture===digital && historical?.fixture?.sha256===digest(digital.bytes)) {
        for (const [key,hash] of Object.entries(historical.baselineHashes)) {
          assert.equal(entry.hashes[key],hash,'Historical baseline changed for '+key);
        }
        report.scaling.previousPhaseBaselineMatched=true;
      }
    }
    fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
    if(workers===1) report.scaling.cancellation=await checkScalingCancellation(portal,members[0]);
    await stopPortal(portal);
  }
  report.preservation={corpusMatched:true,oneCommitPerDocument:true};
  report.completed=true;
  fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
}

async function runThreadMatrix() {
  assert.ok(!resume,'A thread matrix must start fresh');
  const software = spawnSync(python,['-c',[
    'import cv2, importlib.metadata as m, json, onnxruntime as ort, os',
    'names=["rapidocr-onnxruntime","onnxruntime","opencv-python","pypdfium2","numpy"]',
    'keys=["OMP_NUM_THREADS","OMP_THREAD_LIMIT","OPENBLAS_NUM_THREADS","MKL_NUM_THREADS","OPENCV_FOR_THREADS_NUM"]',
    'print(json.dumps(dict(versions={n:m.version(n) for n in names}, defaultOpenCvThreads=cv2.getNumThreads(),',
    '    defaultOrtExecutionMode=str(ort.SessionOptions().execution_mode), availableOrtProviders=ort.get_available_providers(),',
    '    defaultPageIntra=min(4,max(1,(os.cpu_count() or 1)//2)), externalThreadEnv={k:os.getenv(k) for k in keys})))',
  ].join('\n')],{encoding:'utf8',windowsHide:true});
  assert.equal(software.status,0,'Could not identify the installed OCR configuration');
  const runtime = JSON.parse(software.stdout);
  const current = {pageOrtIntra:runtime.defaultPageIntra,pageOrtInter:1,cropOrtIntra:2,cropOrtInter:2,
    pageOpenCv:1,renderCropCheckboxOpenCv:runtime.defaultOpenCvThreads,cropProcesses:2};
  const bounded = {...current,pageOrtIntra:2,cropOrtInter:1,renderCropCheckboxOpenCv:1};
  const configurations = [
    {id:'A',workers:1,profile:'current',...current},
    {id:'B',workers:2,profile:'current',...current},
    {id:'C',workers:1,profile:'bounded',...bounded},
    {id:'D',workers:2,profile:'bounded',...bounded},
  ];
  report.matrix = {
    configurations, repetitions:2, order:['ABCD','DCBA'], runtime,
    fixture:{file:'test/fixtures/legacy-A-digital.pdf',sha256:digest(digital.bytes),pages:digital.pages},
    machine:{cpu:os.cpus()[0]?.model.trim(),node:process.version},
    tesseract:{version:require('tesseract.js/package.json').version,workersPerSlot:1,language:'eng',oem:1},
    baseline:'First cold A trial, replaying the Phase 1 fixture and original one-slot settings',
    resourceSampling:'CPU delta and summed working sets in sampled portal descendants; short-lived CPU and peaks can be missed',
  };
  let baseline;
  let parityPassed=true;
  for (const [index,order] of [configurations,[...configurations].reverse()].entries()) {
    for (const configuration of order) {
      const portal=await startPortal(configuration.workers,true,{
        OCR_QA_THREAD_PROFILE:configuration.profile, OCR_FIELD_PROCESSES:'2', OCR_SELECTIVE_CLOSEUPS:'0',
      });
      const members=await Promise.all(Array.from({length:configuration.workers},()=>createMember()));
      for (const warm of [false,true]) {
        const jobs=await Promise.all(members.slice(0,configuration.workers)
          .map(member=>submit(member,randomUUID(),digital)));
        const result=await collect(portal,jobs,configuration.workers===2);
        const label=configuration.id+'-r'+(index+1)+(warm?'-warm':'-cold');
        recordCase(label,result);
        for (const entry of result.entries) {
          assert.ok(entry.acceptance && entry.stages,'Missing upload or worker profile');
          assert.equal(entry.stages.tesseractWarm,warm);
          assert.equal(entry.stages.fieldProcesses,configuration.cropProcesses);
          assert.equal(entry.stages.limitOpenCvThreads,configuration.profile==='bounded');
          assert.equal(entry.stages.neuralThreadOverride,configuration.profile==='bounded'?2:null);
        }
        const parity = [];
        for (const job of jobs) {
          const hashes=await threadParity(job,result.docs.get(job.id));
          baseline ??= hashes;
          const differences=Object.keys(baseline).filter(key=>baseline[key]!==hashes[key]);
          parity.push({matches:!differences.length,differences,hashes});
          parityPassed &&= !differences.length;
        }
        report.cases[label].parity=parity;
        report.matrix.baselineHashes=baseline;
        fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
      }
      await stopPortal(portal);
    }
  }
  report.preservation={allComparedDocumentsMatched:parityPassed};
  report.completed=true;
  fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
  assert.ok(parityPassed,'Thread matrix output differs from baseline');
}

async function verifyHighlights(job,doc) {
  const {chromium}=require('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:950}});
    const [name,value]=job.member.headers.Cookie.split('=');
    await page.context().addCookies([{name,value,url:origin}]);
    await page.goto(origin+'/portal?document='+job.id);
    for (const index of new Set([0,doc.pages.length-1])) {
      const source=doc.pages[index];
      const field=source.fields.find(item=>item.label==='Patient name');
      assert.ok(field?.bbox);
      await page.locator('#page-nav button').nth(index+1).click();
      await page.getByRole('button',{name:/^Patient name:.*Show in original$/}).first().click();
      await page.locator('#source-marker').waitFor({state:'visible'});
      assert.match(await page.locator('#source-image').getAttribute('src'),new RegExp('/page-'+source.number+'[.]png$'));
      const marker=await page.locator('#source-marker').evaluate(element=>
        ['left','top','width','height'].map(key=>parseFloat(element.style[key])));
      const {x0,y0,x1,y1}=field.bbox;
      const expected=[x0/source.width,y0/source.height,(x1-x0)/source.width,(y1-y0)/source.height];
      assert.ok(marker.every((value,i)=>Math.abs(value-expected[i]*100)<.001),'Viewer highlight geometry changed');
      await page.waitForFunction(()=>parseFloat(document.querySelector('#source-zoom').value)>100);
    }
  } finally {await browser.close();}
}

async function savedReviewSnapshot() {
  const {rows:[row]}=await maintenanceDb.query(`SELECT
    (SELECT md5(coalesce(string_agg(sha256 || data::text, '' ORDER BY sha256),'')) FROM saved_reviews) AS reviews,
    (SELECT md5(coalesce(string_agg(sha256 || owner_id::text, '' ORDER BY sha256,owner_id),'')) FROM saved_review_owners) AS grants`);
  return row;
}

async function verifySavedReview(portal,member,corrected) {
  const original = await savedReviewSnapshot();
  const fixture = {...digital,label:'saved-review',bytes:Buffer.concat([
    digital.bytes,Buffer.from('\n% synthetic QA '+randomUUID()+'\n'),
  ])};
  const sha256=createHash('sha256').update(fixture.bytes).digest('hex');
  const pages=structuredClone(corrected.pages);
  for (const page of pages) for (const field of page.fields) field.reviewed=true;
  const sourceAudit={sha256,fieldsChecked:pages.reduce((count,page)=>count+page.fields.length,0)};
  await maintenanceDb.query('INSERT INTO saved_reviews(sha256,data) VALUES($1,$2)',[sha256,{pages,sourceAudit}]);
  try {
    await maintenanceDb.query('INSERT INTO saved_review_owners(sha256,owner_id) VALUES($1,$2)',[sha256,member.id]);
    const job=await submit(member,randomUUID(),fixture,false);
    const result=await collect(portal,[job]);
    const saved=result.docs.get(job.id)?.doc;
    assert.equal(saved?.reviewApplied,true,'Expected saved review on the public document');
    assert.equal(result.entries[0].stages?.savedReviewReused,true);
    assert.deepEqual(saved.pages.map(page=>page.fields.map(field=>[field.value,field.bbox])),
      pages.map(page=>page.fields.map(field=>[field.value,field.bbox])));
  } finally {
    await maintenanceDb.query('DELETE FROM saved_reviews WHERE sha256=$1',[sha256]);
  }
  assert.deepEqual(await savedReviewSnapshot(),original,'Saved reviews or ownership grants changed');
}

async function cleanMember(id) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query("UPDATE users SET active=false,password_hash='!' WHERE id=$1 AND username LIKE 'pool-test-%' AND role='user'",[id]);
    await client.query('DELETE FROM sessions WHERE user_id=$1',[id]);
    await client.query('DELETE FROM documents WHERE owner_id=$1',[id]);
    await client.query('DELETE FROM users WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM audit_logs WHERE actor_id=$1)',[id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {client.release();}
}

async function runOvisBenchmark(){
  const modelOrigin=process.env.OCR_OVIS_ORIGIN||'http://127.0.0.1:8085';
  const health=await fetch(new URL('/health',modelOrigin),{signal:AbortSignal.timeout(3000)});
  assert.ok(health.ok,'The OvisOCR3 server must be running before timing extraction');
  const timings=[];
  const modes=ovisMatrix?(selectedOvisMode?[selectedOvisMode]:['single','composite','engine']).map(mode=>[mode,modelOrigin]):ovisOnly?[['ovis',modelOrigin]]:[['baseline',''],['ovis',modelOrigin]];
  if(ovisMatrix) report.fixtures=[digital,scan].map(fixture=>({name:fixture.label,sha256:createHash('sha256').update(fixture.bytes).digest('hex')}));
  for(const [mode,model] of modes){
    const portal=await startPortal(1,true,{OCR_OVIS_ORIGIN:model,OCR_OVIS_MODE:ovisMatrix?mode:'single',OCR_SELECTIVE_CLOSEUPS:'0'});
    const member=await createMember();
    for(const fixture of [digital,scan]){
      const job=await submit(member,randomUUID(),fixture);
      const result=await collect(portal,[job]);
      const doc=recordCase(mode+'-'+fixture.label,result).get(job.id).doc;
      const stages=result.entries[0].stages;
      assert.ok(stages?.activeProcessingThroughCommitMs>0);
      const fields=doc.pages.flatMap(page=>page.fields).filter(field=>field.kind!=='checkbox');
      assert.ok(fields.length>0);
      if(model){
        assert.ok(fields.every(field=>field.ocrComparison?.readings.length===3));
        assert.ok(fields.every(field=>field.ocrComparison.agreed||(!field.value&&field.verification.status==='attention')));
        assert.equal(stages.ovisUnavailable,0,'One or more Ovis model requests were unavailable');
        assert.ok(stages.ovisRead>0,'The model returned no readable results');
        assert.ok(stages.ovisOverlapMs>0,'Ovis did not run while library OCR was in progress');
        if(ovisMatrix){
          assert.ok(fields.every(({ocrComparison:field})=>field.documentId===job.id&&field.bbox&&
            field.readings.every(reading=>Number.isFinite(reading.durationMs))),
          'Missing field, attribution or per-reader timings');
          const identities=fields.map(field=>field.ocrComparison.readings[2].requestId);
          assert.ok(identities.every(Boolean),'An Ovis crop was never submitted');
          if(mode==='engine'||mode==='independent'){
            assert.equal(new Set(identities).size,fields.length,'An independent request ID was reused');
            assert.equal(stages.ovisPeakInFlight,2,'The engine mode did not overlap two independent requests');
          }
        }
      }else assert.ok(fields.every(field=>!field.ocrComparison));
      const entry=result.entries[0];
      const timing={mode,fixture:fixture.label,fields:fields.length,readyMs:entry.observedReadyMs,
        extractionMs:stages.activeProcessingThroughCommitMs,ovisMs:stages.ovisReadingMs??0,
        overlapMs:stages.ovisOverlapMs??0,waitAfterLibrariesMs:stages.ovisWaitAfterLibrariesMs??0,
        ovisRead:stages.ovisRead??0,ovisUnreadable:stages.ovisUnreadable??0,
        reviewFields:fields.filter(field=>field.verification.status==='attention').length};
      if(ovisMatrix){
        Object.assign(timing,{requests:stages.ovisRequests,inferenceMs:stages.ovisInferenceMs,
          queueWaitMs:entry.queueWaitMs,
          imagePrepMs:stages.cropRasterMs+stages.cropPrepareMs+stages.cropEncodeAndWriteMs,
          peakRssBytes:result.resources.sampledPeakTreeRssBytes,modelRssBytes:result.resources.sampledPeakModelRssBytes,
          fieldsPerMinute:fields.length*60000/entry.observedReadyMs,
          fieldResults:fields.map(field=>({group:field.group,value:field.value,verification:field.verification.status,
            issues:field.verification.messages,...field.ocrComparison}))});
        console.log(JSON.stringify({...timing,fieldResults:undefined}));
      }
      timings.push(timing);
      report.ovisTimings=timings;
      fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
    }
    await stopPortal(portal);
  }
  report.ovisTimings=timings;
  report.completed=true;
  fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
  if(!ovisMatrix) console.log(JSON.stringify(timings));
}

(async()=>{
  try {
    assert.ok(configuredSlots>=1&&configuredSlots<=8,'Invalid QA worker configuration');
    const pending = await db.query("SELECT COUNT(*)::int AS count FROM documents WHERE status IN ('queued','processing')");
    assert.equal(pending.rows[0].count,0,'The isolated QA database already has queued work');
    if(threadMatrix) return await runThreadMatrix();
    if(rapidScaling) return await runRapidScaling();
    if(loadPhase) return await require('./independent-ocr-load.cjs').run(loadPhase,{
      origin,db,maintenanceDb,digital,scan,poolSlots:configuredSlots,report,reportPath,
      startPortal,stopPortal,createMember,submit,collect,processedAuditCounts,
    });
    if(ovisBenchmark) return await runOvisBenchmark();

    let highlightJob,highlightDoc;
    if(resume) {
      assert.equal(report.completed,undefined,'Use a new report path for a full benchmark');
      assert.equal(report.environment.configuredSlots,configuredSlots);
      for (const label of ['profiling-off-single-cold','profiling-on-single-cold',
        'profiling-on-single-warm','configured-slots-mixed-batches']) {
        assert.ok(report.cases[label]?.entries.length && report.cases[label].entries.every(entry=>entry.status==='complete'),
          'Cannot resume before completing '+label);
      }
      assert.ok(report.preservation.standardAndRawWorkbookXmlEqual && report.preservation.correctionStoredAndReloaded);
      report.resumedAfterMixed=true;
    } else {
      const controlPortal = await startPortal(1,false);
      const control = await createMember();
      const controlJob = await submit(control,randomUUID(),digital);
      const controlOutput = recordCase('profiling-off-single-cold',await collect(controlPortal,[controlJob])).get(controlJob.id);
      const beforeWorkbook = await workbooks(controlJob);
      const beforeCorrection = await saveCorrection(controlJob,controlOutput.doc);
      const beforeCorrectedWorkbook = await workbooks(controlJob);
      assert.equal(controlPortal.attempts.size,0,'Profiling disabled emitted diagnostics');
      await stopPortal(controlPortal);

      const profilePortal = await startPortal(1,true);
      const member = await createMember();
      const cold = await submit(member,randomUUID(),digital);
      const coldRun = await collect(profilePortal,[cold]);
      const coldOutput = recordCase('profiling-on-single-cold',coldRun).get(cold.id);
      assert.ok(coldRun.entries[0].stages,'Missing profile for cold run');
      assert.equal(coldRun.entries[0].stages.tesseractWarm,false);
      assert.ok(isDeepStrictEqual(stableResult(coldOutput.doc),stableResult(controlOutput.doc)),
        'Profiling changed extracted values, source coordinates, or verification');
      assert.ok(coldOutput.previewBytes.equals(controlOutput.previewBytes),'Profiling changed preview bytes');
      const afterWorkbook = await workbooks(cold);
      const corrected = await saveCorrection(cold,coldOutput.doc);
      const afterCorrectedWorkbook = await workbooks(cold);
      assert.deepEqual(afterWorkbook,beforeWorkbook,'Profiling changed workbook XML');
      assert.deepEqual(stableResult(corrected),stableResult(beforeCorrection),'Profiling changed correction verification');
      assert.deepEqual(afterCorrectedWorkbook,beforeCorrectedWorkbook,'Profiling changed corrected workbook XML');
      report.preservation={fieldsAndCoordinates:true,verification:true,previewBytes:true,
        correctionStoredAndReloaded:true,publicCorrectionStatus:200,publicStandardExcelStatus:200,
        publicRawExcelStatus:200,standardAndRawWorkbookXmlEqual:true};
      console.log('Parity: '+JSON.stringify(report.preservation));
      fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');

      const warm = await submit(member,randomUUID(),digital);
      const warmRun = await collect(profilePortal,[warm]);
      recordCase('profiling-on-single-warm',warmRun);
      assert.equal(warmRun.entries[0].stages?.tesseractWarm,true);

      let configuredPortal=profilePortal;
      let a=member;
      if(configuredSlots!==1){
        await stopPortal(profilePortal);
        configuredPortal=await startPortal(configuredSlots,true);
        a=await createMember();
      }
      const b=await createMember();
      const aBatch=randomUUID(),bBatch=randomUUID();
      const [first,second]=await Promise.all([submit(a,aBatch,digital),submit(b,bBatch,scan)]);
      const third=await submit(a,aBatch,longer);
      const mixed=await collect(configuredPortal,[first,second,third]);
      recordCase('configured-slots-mixed-batches',mixed);
      assert.ok(mixed.entries.every(entry=>entry.stages),'Missing profile for a mixed-case document');
      if(configuredSlots===1)assert.ok(mixed.entries.every(entry=>entry.stages.tesseractWarm),'Expected warm Tesseract in the mixed case');
      highlightJob=third;
      highlightDoc=mixed.docs.get(third.id).doc;
      await stopPortal(configuredPortal);
    }

    const parallelPortal=await startPortal(2,true);
    const [left,right]=await Promise.all([createMember(),createMember()]);
    const jobs=await Promise.all([submit(left,randomUUID(),digital),submit(right,randomUUID(),digital)]);
    const parallel=await collect(parallelPortal,jobs,true);
    recordCase('two-slots-two-digital-pdfs',parallel);
    assert.ok(parallel.entries.every(entry=>entry.stages),'Missing profile for the two-slot case');
    assert.ok(parallel.startup.coordinatorSetupMs>0,'Missing worker coordinator startup timing');
    assert.equal((await fetch(origin+'/api/documents/'+jobs[1].id,{headers:left.headers})).status,404);
    report.preservation.crossOwnerStatus=404;
    await verifySavedReview(parallelPortal,left,parallel.docs.get(jobs[0].id).doc);
    report.preservation.savedReviewReusedAndExistingReviewsIntact=true;
    if (!highlightJob) {
      highlightJob=await submit(left,randomUUID(),longer);
      highlightDoc=(await collect(parallelPortal,[highlightJob])).docs.get(highlightJob.id)?.doc;
      assert.ok(highlightDoc,'Could not prepare the multi-page highlight fixture');
    }
    await verifyHighlights(highlightJob,highlightDoc);
    report.preservation.browserPageJumpZoomAndHighlight=true;
    await stopPortal(parallelPortal);
    report.completed=true;
    fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
  } finally {
    try {
      for (const child of started.reverse()) {
        await stopPortal(child);
        await removeProfile(child);
      }
    } finally {
      try { for (const id of accounts) await cleanMember(id); }
      finally { await Promise.all([db.end(),maintenanceDb.end()]); }
    }
  }
})().catch(error=>{console.error(error.message);process.exitCode=1});
