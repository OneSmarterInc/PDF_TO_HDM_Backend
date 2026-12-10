const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {createServer}=require('node:http');
const {execFileSync}=require('node:child_process');
const {isDeepStrictEqual}=require('node:util');

const digest=value=>createHash('sha256').update(value).digest('hex');
const percentile=(values,p)=>{
  const ordered=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return ordered.length?ordered[Math.ceil(p*ordered.length)-1]:null;
};

function checkedEvidence(doc,{fault=false}={}){
  const fields=doc.pages.flatMap(page=>page.fields.filter(field=>field.kind!=='checkbox'));
  assert.ok(fields.length>0,'Fixture failed to produce structured text fields');
  const ids=new Set();
  for(const field of fields){
    const c=field.ocrComparison;
    assert.equal(c.documentId,doc.id);
    assert.ok(c.bbox&&c.fieldId&&!ids.has(c.fieldId),'Missing or duplicate field identity');
    ids.add(c.fieldId);
    assert.deepEqual(c.readings.map(r=>r.reader),['RapidOCR','Tesseract','OvisOCR3']);
    assert.ok(c.readings.every(r=>Number.isFinite(r.durationMs)),'A reader has no execution timing');
    assert.ok(c.readings[2].requestId,'Ovis request was omitted');
    if(!fault)assert.ok(c.readings.every(r=>r.state!=='unavailable'),'Reader unavailable in normal load');
    if(!c.complete||new Set(c.readings.map(r=>r.comparisonValue)).size!==1){
      assert.equal(c.agreed,false);
      assert.equal(c.needsReview,true);
      assert.equal(field.verification.status,'attention');
      assert.equal(field.value,'','A disputed field was published');
    }
    if(c.agreed)assert.ok(c.complete&&c.readings.every(r=>r.state==='read'),'Incomplete agreement');
  }
  return fields;
}

function signature(fields){
  return fields.map(({group,label,value,verification,ocrComparison:c})=>({
    group,label,value,verification:verification.status,fieldId:c.fieldId,bbox:c.bbox,agreed:c.agreed,
    readings:c.readings.map(({reader,text,state,normalizedValue,comparisonValue})=>({reader,text,state,normalizedValue,comparisonValue})),
  }));
}

function fixtureList(count=21){
  const root=process.env.OCR_LOAD_FIXTURES||'tmp/independent-load-fixtures';
  const files=fs.readdirSync(root).filter(name=>/^claim-\d{2}-(digital|scan)\.pdf$/.test(name)).sort();
  assert.equal(files.length,count,'Generate the synthetic load fixtures first');
  return files.map(name=>({label:name.slice(0,-4),pages:1,bytes:fs.readFileSync(path.join(root,name))}));
}

function save(ctx){fs.writeFileSync(ctx.reportPath,JSON.stringify(ctx.report,null,2)+'\n');}

async function checkBulk(ctx,jobs){
  const batches=Map.groupBy(jobs,j=>j.batch);
  for(const [batch,items] of batches){
    const response=await fetch(ctx.origin+'/api/documents?batch='+batch,{headers:items[0].member.headers});
    assert.equal(response.status,200);
    const body=await response.json();
    assert.deepEqual(body.rows.map(row=>row.id).sort(),items.map(job=>job.id).sort());
    const foreign=jobs.find(job=>job.member.id!==items[0].member.id);
    const denied=await fetch(ctx.origin+'/api/documents?batch='+batch,{headers:foreign.member.headers});
    assert.equal(denied.status,200);
    assert.deepEqual((await denied.json()).rows,[]);
  }
}

function summarize(entries,result){
  const ready=entries.map(e=>e.observedReadyMs);
  const queue=entries.map(e=>e.queueWaitMs);
  const pctl=values=>Object.fromEntries([50,95,99].map(p=>['p'+p,percentile(values,p/100)]));
  const requestStarts=entries.map(e=>e.stages?.ovisFirstRequestAtMs).filter(Number.isFinite);
  const requestEnds=entries.map(e=>e.stages?.ovisLastRequestAtMs).filter(Number.isFinite);
  const requests=entries.reduce((sum,e)=>sum+(e.stages?.ovisRequests||0),0);
  const modelWindow=requestStarts.length&&requestEnds.length?Math.max(...requestEnds)-Math.min(...requestStarts):null;
  return {
    documents:entries.length,fields:entries.reduce((sum,e)=>sum+(e.fields||0),0),requests,
    complete:entries.filter(e=>e.status==='complete').length,failed:entries.filter(e=>e.status!=='complete').length,
    retries:entries.reduce((sum,e)=>sum+(e.processingRetries||0),0),
    unavailableModelFields:entries.reduce((sum,e)=>sum+(e.unavailableModelFields||0),0),
    reviews:entries.reduce((sum,e)=>sum+(e.reviews||0),0),latency:pctl(ready),queue:pctl(queue),
    wallMs:result.wallMs,documentsPerMinute:result.throughputPerMinute,
    requestsPerModelMinute:modelWindow>0?requests*60000/modelWindow:null,modelWindow,
    resources:result.resources,peakRunning:result.peakRunning,peakQueued:result.peakQueued,
    distinctOwnersProcessing:result.observedOverlap,
  };
}

function soakScenarios(ctx,source){
  const extra=name=>({label:name,pages:1,bytes:fs.readFileSync(path.join('test','fixtures',name+'.pdf'))});
  const fixtures=[ctx.digital,ctx.scan,...source.slice(0,14),extra('legacy-B-digital'),extra('legacy-B-skew'),...source.slice(14)];
  return Array.from({length:6},(_,index)=>({label:'bulk-'+(index+1),users:3,bulk:true,fixtures:fixtures.slice(index*6,index*6+6)}));
}

async function performanceRun(mode,ctx,soak=false){
  const {report,digital,scan,createMember,submit,collect,startPortal,stopPortal,processedAuditCounts}=ctx;
  const source=fixtureList(soak?32:21);
  const scenarios=soak?soakScenarios(ctx,source):[
    {label:'one-user',users:1,fixtures:[digital,scan]},
    {label:'five-users',users:5,fixtures:source.slice(0,5)},
    {label:'ten-users',users:10,fixtures:source.slice(5,15)},
    {label:'bulk',users:3,fixtures:source.slice(15),bulk:true},
  ];
  const model=process.env.OCR_OVIS_ORIGIN||'http://127.0.0.1:8085';
  assert.equal((await fetch(new URL('/health',model))).status,200);
  const comparison=mode==='independent'?JSON.parse(fs.readFileSync(process.env.OCR_LOAD_BASELINE||'tmp/independent-load-single.json','utf8')):null;
  const expected=new Map();
  if(comparison){
    assert.ok(comparison.completed&&comparison.mode==='single','Fresh single benchmark required');
    assert.equal(Boolean(comparison.soak),soak,'The baseline uses a different workload');
    for(const wave of Object.values(comparison.cases)){
      for(const entry of wave.entries)expected.set(entry.sha256,entry.evidence);
    }
  }
  report.mode=mode;
  report.soak=soak;
  report.environment.workerSlots=soak?1:2;
  report.environment.ocrThreads=soak?2:3;
  const portal=await startPortal(report.environment.workerSlots,true,{OCR_OVIS_ORIGIN:model,OCR_OVIS_MODE:mode,
    OCR_NEURAL_THREADS:String(report.environment.ocrThreads),MAX_QUEUED_DOCUMENTS:'30',MAX_PENDING_DOCUMENTS_PER_USER:'8',
    OCR_SELECTIVE_CLOSEUPS:'0'});
  const members=[];
  for(let index=0;index<(soak?3:10);index++)members.push(await createMember());
  report.startedAtMs=Date.now();
  for(const wave of scenarios){
    const buyers=members.slice(0,wave.users);
    const scenarioStart=Date.now();
    let jobs;
    if(wave.bulk){
      jobs=(await Promise.all(buyers.map(async(member,index)=>{
        const batch=randomUUID();
        return [await submit(member,batch,wave.fixtures[index*2]),await submit(member,batch,wave.fixtures[index*2+1])];
      }))).flat();
      await checkBulk(ctx,jobs);
    }else jobs=await Promise.all(wave.fixtures.map((fixture,index)=>submit(buyers[index%buyers.length],null,fixture)));
    const result=await collect(portal,jobs,false,1800000);
    const entries=result.entries.map((entry,index)=>{
      const upload=jobs[index];
      const output=result.docs.get(entry.id);
      const sha256=digest(upload.fixture.bytes);
      if(!output)return {...entry,sha256};
      assert.equal(output.doc.sha256,sha256);
      const fields=checkedEvidence(output.doc,{fault:true});
      assert.equal(entry.stages.ovisRequests,fields.length,'Expected one independent model request per detected field');
      assert.equal(new Set(fields.map(f=>f.ocrComparison.readings[2].requestId)).size,fields.length);
      const evidence=signature(fields);
      const diagnostics=soak?fields.map(field=>({
        fieldId:field.ocrComparison.fieldId,
        reviewReasons:field.verification.messages??[],
        readings:field.ocrComparison.readings.map(({reader,durationMs,inferenceMs,error,requestId})=>({
          reader,durationMs,inferenceMs,error,requestId,
        })),
      })):undefined;
      const baseline=expected.get(sha256);
      const mismatches=comparison?evidence.filter((field,i)=>JSON.stringify(field)!==JSON.stringify(baseline?.[i])).length:null;
      return {...entry,sha256,fields:fields.length,reviews:fields.filter(field=>field.verification.status==='attention').length,
        unavailableModelFields:fields.filter(field=>field.ocrComparison.readings[2].state==='unavailable').length,
        parity:comparison?{sameFieldCount:baseline?.length===evidence.length,mismatches}:null,evidence,diagnostics};
    });
    const audit=await processedAuditCounts(jobs.map(job=>job.id));
    assert.ok([...audit.values()].every(count=>count===1));
    const metrics=summarize(entries,result);
    report.cases[wave.label]={users:wave.users,bulk:!!wave.bulk,startedAtMs:scenarioStart,finishedAtMs:Date.now(),
      admissionMs:Math.max(...jobs.map(j=>j.queuedAt+j.uploadMs))-scenarioStart,
      entries,metrics,commits:Object.fromEntries(audit)};
    save(ctx);
    console.log(mode+' '+wave.label+' '+JSON.stringify(metrics));
    assert.equal(audit.size,metrics.complete,'Expected one persisted completion per completed job');
  }
  report.endedAtMs=Date.now();
  await stopPortal(portal);
  report.completed=true;
  save(ctx);
}

async function aroundModel(upstream){
  let nextFault=null;
  const requests=[];
  const server=createServer(async(req,res)=>{
    try{
      assert.equal(req.url,'/v1/chat/completions');
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      const fault=nextFault;
      nextFault=null;
      const event={id:req.headers['x-request-id'],fault,at:Date.now()};
      requests.push(event);
      res.once('close',()=>{event.closedAt=Date.now();});
      if(fault==='timeout')return;
      if(fault==='truncated'){
        res.writeHead(200,{'content-type':'application/json'});
        return res.end(JSON.stringify({choices:[{finish_reason:'length',message:{content:'{"value":'}}]}));
      }
      const controller=new AbortController();
      res.once('close',()=>controller.abort());
      const answer=await fetch(new URL(req.url,upstream),{method:'POST',body:Buffer.concat(chunks),
        headers:{'content-type':'application/json','x-request-id':event.id},signal:controller.signal});
      const body=await answer.arrayBuffer();
      res.writeHead(answer.status,{'content-type':'application/json'});
      res.end(Buffer.from(body));
    }catch{
      if(!res.destroyed&&!res.headersSent)res.writeHead(502).end();
    }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {origin:'http://127.0.0.1:'+server.address().port,requests,
    inject(fault){assert.equal(nextFault,null);nextFault=fault;},
    async stop(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));},
  };
}

async function waitFor(test,message,timeoutMs=120000){
  const deadline=Date.now()+timeoutMs;
  do{
    const result=await test();
    if(result)return result;
    await delay(100);
  }while(Date.now()<deadline);
  throw Error(message);
}

function windowsChild(parent,script){
  assert.ok(Number.isSafeInteger(parent)&&parent>0);
  assert.ok(['ocr-worker.mjs','verify_regions.py'].includes(script));
  const found=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    `$all=@(Get-CimInstance Win32_Process); $scope=@(${parent}); `+
    'do { $size=$scope.Count; $scope+=@($all | Where-Object { ($scope -contains $_.ParentProcessId) -and ($scope -notcontains $_.ProcessId) } | ForEach-Object ProcessId) } while ($scope.Count -gt $size); '+
    `$matchesByScript=@($all | Where-Object { ($scope -contains $_.ProcessId) -and $_.CommandLine -like '*${script}*' }); `+
    '$matchesByScript | Where-Object { $matchesByScript.ProcessId -notcontains $_.ParentProcessId } | Select-Object -First 1 -ExpandProperty ProcessId'],
  {encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  return /^\d+$/.test(found)?Number(found):null;
}

function killTestProcess(pid){
  assert.ok(Number.isSafeInteger(pid)&&pid>0);
  execFileSync('taskkill.exe',['/PID',String(pid),'/T','/F'],{stdio:'pipe',windowsHide:true,timeout:10000});
}

async function recoveryRun(ctx){
  assert.equal(process.platform,'win32','This fault harness uses Windows process controls');
  const {db,maintenanceDb,origin,report,startPortal,stopPortal,createMember,submit,collect,processedAuditCounts}=ctx;
  const {rows:[identity]}=await maintenanceDb.query('SELECT current_database() AS name');
  assert.match(identity.name,/^ovis_[a-f0-9]{12}_qa$/,'Faults may only target the disposable benchmark database');
  const model=process.env.OCR_OVIS_ORIGIN||'http://127.0.0.1:8085';
  const proxy=await aroundModel(model);
  const [digital,scanned]=fixtureList();
  const workerOrigin='http://127.0.0.1:'+(Number(new URL(origin).port)+2);
  report.mode='independent';
  report.broker={applicable:false,queue:'PostgreSQL document states and private worker wake-up HTTP'};
  const launch=()=>startPortal(2,true,{OCR_OVIS_ORIGIN:proxy.origin,OCR_OVIS_MODE:'independent',
    OCR_NEURAL_THREADS:'3',OCR_SELECTIVE_CLOSEUPS:'0'});
  let portal;
  try{
    portal=await launch();
    const member=await createMember();
    const snapshot=async id=>(await db.query('SELECT status,version,updated_at,result FROM documents WHERE id=$1',[id])).rows[0];
    const notify=async job=>{
      const response=await fetch(workerOrigin+'/jobs',{method:'POST',headers:{'X-Worker-Token':portal.workerToken},
        body:JSON.stringify({id:job.id,ownerId:member.id})});
      assert.equal(response.status,202);
    };
    const committed=async job=>{
      const result=await collect(portal,[job],false,240000);
      assert.equal(result.entries[0].status,'complete');
      assert.equal((await processedAuditCounts([job.id])).get(job.id),1);
      return {doc:result.docs.get(job.id).doc,entry:result.entries[0]};
    };
    const record=(key,result)=>{
      report.cases[key]=result;
      save(ctx);
      console.log('fault '+key+' '+JSON.stringify(result));
    };
    const modelStarted=async job=>{
      const initial=proxy.requests.length;
      await waitFor(async()=>((await snapshot(job.id)).status==='processing')&&proxy.requests.length>initial,
        'The job did not reach model inference');
    };
    const witnessStart=proxy.requests.length;
    const witness=await submit(member,null,digital);
    await Promise.all(Array.from({length:4},()=>notify(witness)));
    const clean=await committed(witness);
    const cleanEvidence=signature(checkedEvidence(clean.doc));
    const durable=await snapshot(witness.id);
    await Promise.all(Array.from({length:3},()=>notify(witness)));
    const duplicate=await fetch(origin+'/api/documents',{method:'POST',headers:{...member.headers,
      'Content-Type':'application/pdf','X-File-Name':digital.label+'.pdf'},body:digital.bytes});
    assert.equal(duplicate.status,409);
    assert.equal((await duplicate.json()).duplicate.id,witness.id);
    await delay(1000);
    assert.deepEqual(await snapshot(witness.id),durable);
    assert.equal(proxy.requests.length-witnessStart,cleanEvidence.length);
    record('duplicate-delivery',{notificationsActive:4,notificationsAfterCommit:3,duplicateUploadStatus:409,
      modelRequests:proxy.requests.length-witnessStart,fields:cleanEvidence.length,commits:1,recomputed:false});

    for(const fault of ['timeout','truncated']){
      proxy.inject(fault);
      const initial=proxy.requests.length;
      const job=await submit(member,null,digital);
      const {doc,entry}=await committed(job);
      const fields=checkedEvidence(doc,{fault:true});
      const failures=fields.filter(field=>field.ocrComparison.readings[2].error===fault);
      assert.equal(failures.length,1);
      const affected=failures[0];
      assert.equal(affected.ocrComparison.complete,false);
      assert.equal(affected.verification.status,'attention');
      const fieldId=affected.ocrComparison.fieldId;
      const unchanged=field=>field.fieldId!==fieldId;
      const otherFieldsPreserved=isDeepStrictEqual(signature(fields).filter(unchanged),cleanEvidence.filter(unchanged));
      const event=proxy.requests.slice(initial).find(e=>e.fault===fault);
      assert.ok(event);
      assert.equal(proxy.requests.length-initial,fields.length);
      record(fault,{documentId:job.id,fields:fields.length,failedField:fieldId,rawOvis:affected.ocrComparison.readings[2],
        requestOpenMs:event.closedAt-event.at,documentMs:entry.observedReadyMs,modelRequests:proxy.requests.length-initial,
        commits:1,automaticallyRecomputed:false,otherFieldsPreserved});
    }

    const cropWorker=windowsChild(portal.pid,'ocr-worker.mjs');
    assert.ok(cropWorker,'Expected the isolated OCR worker');
    const interruptedCrop=await submit(member,null,ctx.digital);
    await modelStarted(interruptedCrop);
    const cropProcess=windowsChild(cropWorker,'verify_regions.py');
    assert.ok(cropProcess,'The QA field-crop process finished before fault injection');
    killTestProcess(cropProcess);
    const failed=await collect(portal,[interruptedCrop],false,120000);
    assert.equal(failed.entries[0].status,'error');
    const failedRow=await snapshot(interruptedCrop.id);
    assert.ok(!failedRow.result.verification,'Partial output was recorded as verified');
    const provisionalFields=(failedRow.result.pages||[]).flatMap(page=>page.fields||[]);
    assert.ok(provisionalFields.every(field=>!field.ocrComparison?.agreed),'A partial field appeared verified');
    assert.equal((await processedAuditCounts([interruptedCrop.id])).size,0);
    const refusedExport=await fetch(origin+'/api/documents/'+interruptedCrop.id+'/export.xlsx',{headers:member.headers});
    assert.equal(refusedExport.status,409);
    const retryAt=Date.now();
    const retry=await fetch(origin+'/api/documents/'+interruptedCrop.id+'/retry',{method:'POST',headers:member.headers});
    assert.equal(retry.status,202);
    assert.equal((await retry.json()).id,interruptedCrop.id);
    const completedRetry=await committed({...interruptedCrop,queuedAt:retryAt});
    const verifiedRetry=signature(checkedEvidence(completedRetry.doc));
    const {rows:events}=await db.query("SELECT action, count(*)::int AS count FROM audit_logs WHERE record_id=$1 AND action IN ('document_failed','document_retried','document_processed') GROUP BY action",[interruptedCrop.id]);
    const actions=Object.fromEntries(events.map(event=>[event.action,event.count]));
    assert.deepEqual(actions,{document_failed:1,document_retried:1,document_processed:1});
    const baseline=JSON.parse(fs.readFileSync(process.env.OCR_LOAD_BASELINE||'tmp/independent-load-single.json','utf8'));
    const original=baseline.cases['one-user'].entries.find(entry=>entry.fixture===ctx.digital.label);
    record('partial-crop-process-failure',{documentId:interruptedCrop.id,partialStatus:'error',initialProcessedCommits:0,
      exportStatusBeforeRetry:refusedExport.status,retryStatus:retry.status,successfulFields:verifiedRetry.length,
      finalCommits:1,actions,attempts:completedRetry.entry.attempts,retryMs:completedRetry.entry.observedReadyMs,
      provisionalFields:provisionalFields.length,parityAfterRetry:isDeepStrictEqual(verifiedRetry,original.evidence)});

    for(const failure of ['worker-crash','database-disconnect']){
      const job=await submit(member,null,scanned);
      await modelStarted(job);
      const before=await snapshot(job.id);
      assert.equal(before.status,'processing');
      const interrupted=Date.now();
      if(failure==='worker-crash'){
        const worker=windowsChild(portal.pid,'ocr-worker.mjs');
        assert.ok(worker,'Could not identify the QA portal worker');
        killTestProcess(worker);
      }else{
        const {rows}=await maintenanceDb.query(`SELECT activity.pid FROM pg_locks locks
          JOIN pg_stat_activity activity ON activity.pid=locks.pid
          WHERE activity.datname=current_database() AND locks.locktype='advisory'
            AND locks.objid=4317010 AND locks.granted`);
        assert.equal(rows.length,1,'Expected one QA coordinator lease session');
        const terminated=await maintenanceDb.query('SELECT pg_terminate_backend($1) AS stopped',[rows[0].pid]);
        assert.equal(terminated.rows[0].stopped,true);
      }
      await waitFor(()=>portal.exitCode!==null||portal.signalCode,'QA supervisor survived a dead worker',30000);
      await stopPortal(portal);
      assert.equal((await snapshot(job.id)).status,'processing');
      portal=await launch();
      const ready=Date.now();
      const {doc,entry}=await committed(job);
      const fields=checkedEvidence(doc);
      assert.deepEqual(await snapshot(witness.id),durable,'A previously committed document changed on recovery');
      record(failure,{documentId:job.id,restartToHealthyMs:ready-interrupted,recoveryMs:Date.now()-interrupted,
        fields:fields.length,initialVersion:before.version,finalVersion:(await snapshot(job.id)).version,
        modelRequestsOnRecoveredAttempt:entry.stages.ovisRequests,finishedAttemptsRecorded:entry.attempts,
        observedInterruptedAttempts:1,commits:1,completedWitnessRecomputed:false});
    }
    report.completed=true;
    save(ctx);
  }finally{
    if(portal)await stopPortal(portal);
    await proxy.stop();
  }
}

async function run(phase,ctx){
  if(['single','independent'].includes(phase))return performanceRun(phase,ctx);
  if(['soak-single','soak-independent'].includes(phase)){
    assert.ok(process.env.OCR_SOAK_JOB,'The soak needs enforced CPU and memory limits');
    return performanceRun(phase.slice(5),ctx,true);
  }
  if(phase==='faults')return recoveryRun(ctx);
  throw Error('Invalid independent OCR load phase');
}

module.exports={run};
