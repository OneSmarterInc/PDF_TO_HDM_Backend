import {manualAiRuntime} from './manual-ai-runtime.mjs';
import {createPageFieldReader} from './page-field-reader.mjs';
import {createDocumentStore,publicDocument,publicProgress} from './document-store.mjs';
import {tesseractPreview} from './progressive-results.mjs';
import {fieldSequenceEnabled,orderFieldTargets,fieldCompletionGate} from './field-sequence.mjs';
import {applyThreeReaderComparison} from './accuracy.mjs';
import {createExportQueue} from './export-queue.mjs';
import {previewDelta} from './preview-delta.mjs';
import {locatePriorityFields,tesseractLayoutTokens,mergeLocatedPage,completedFieldReady,embeddedCoverageLayout,rapidSingleLineField} from './early-fields.mjs';
import {OrderedFieldWindow} from './ordered-fields.mjs';


import 'dotenv/config';
import {createPool,databaseError} from '../db/index.mjs';
import {cleanScratch,expireDocuments} from './maintenance.mjs';
import http from 'node:http';
import {availableParallelism} from 'node:os';
import {serverConfig,pdfRenderTimeoutMs,pageOcrTimeoutMs} from '../deployment-config.mjs';

import path from 'node:path';


import fs from 'node:fs/promises';

import {existsSync} from 'node:fs';

import {fileURLToPath} from 'node:url';

import {randomUUID,createHash,timingSafeEqual} from 'node:crypto';

import {execFile} from 'node:child_process';

import {promisify} from 'node:util';

import {createWorker} from 'tesseract.js';

import {isClaimInstructionPage,organize} from './extract.mjs';


import {extractAccurate,chooseReading,applyVerification,applyCheckboxes,normalizeReading,needsHospitalCropRetry,pageFieldReading,pageReadingsAgree} from './accuracy.mjs';

import {findSavedReview,savedReviewMatches} from './review-cache.mjs';

import {abortable} from './cancellation.mjs';

import {serialConsumer,streamFieldPages,streamReadyFieldPages} from './pipeline.mjs';

import {formVersion} from '../excel/data.mjs';
import {observe,glossaryBoxes} from './observations.mjs';
import {verifyDocument} from './auto-verify.mjs';
import {createInferenceLimiter,ovisDeployment,ovisReady} from './ovis-ocr.mjs';
import {nextDocument} from './scheduling.mjs';
import {ProviderConnectionError,pageFirstVerification} from './api-providers.mjs';
import {createGeminiPacing} from './gemini-pacing.mjs';
import {createReaderPreferences} from './reader-preferences.mjs';
import {traceStage,processingFailure} from './failure-diagnostics.mjs';
import {initialPageEngines,trackPageEngine} from './engine-progress.mjs';
import {PythonOcrPool} from './python-pool.mjs';
import {ReaderCoordinator,parallelThreeReaderEnabled,selectPipelineMode,checkpointKey,providerLimits} from './reader-coordinator.mjs';
import {lowMemoryEnabled,createStageGate,STAGE} from './stage-gate.mjs';



const ocrDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(ocrDir);

const run = promisify(execFile);
const profiling = process.env.OCR_PROFILE === '1';
const workerStartup = profiling ? performance.now() : 0;
const requireApi = process.env.NODE_ENV === 'production';
const {mode:modelMode,required:requireOvis,origin:localOvisOrigin} = ovisDeployment(process.env);

const {port,host,origin}=serverConfig();
const renderTimeoutMs=pdfRenderTimeoutMs();
pageOcrTimeoutMs(); // Validate page OCR configuration before accepting work.
// Django issues per-account credentials. OCR never authenticates portal users.

const platformPython=process.platform==='win32'?'Scripts/python.exe':'bin/python';

const localPython=path.join(root,'.venv',platformPython);

const python = process.env.PYTHON_PATH || (existsSync(localPython) ? localPython : 'python');

const pool=createPool();
await pool.query("SELECT name FROM roles WHERE name='admin'");
await pool.query('SELECT 1 FROM saved_review_owners LIMIT 0');

const concurrency = Number(process.env.OCR_JOB_CONCURRENCY ?? 1);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
  throw Error('OCR_JOB_CONCURRENCY must be an integer between 1 and 8');
}
const modelParallelism = modelMode === 'independent' ? 2 : 1;
// Small hosts (about 1 GB): one OCR stage at a time, and no idle model processes.
const lowMemory = lowMemoryEnabled();
const reserveStage = lowMemory ? createStageGate() : null;
const tesseractOptions = {cachePath: path.join(root, 'models'), cacheMethod: 'readOnly', langPath: path.join(root, 'models'), gzip: false};
const parallelThreeReaders = parallelThreeReaderEnabled();
const sequentialFieldsRequested = fieldSequenceEnabled(process.env);
const streamApiVerification = (process.env.OCR_STREAM_API_VERIFICATION ?? (requireApi ? '1' : '0')) === '1';
const apiParallelism = Number(process.env.OCR_API_CONCURRENCY ?? (streamApiVerification||parallelThreeReaders ? 2 : modelParallelism));
if (!Number.isInteger(apiParallelism) || apiParallelism < 1 || apiParallelism > 4) throw Error('OCR_API_CONCURRENCY must be between 1 and 4');
const apiMinInterval = Number(process.env.OCR_API_MIN_INTERVAL_MS ?? 0);
if(!Number.isInteger(apiMinInterval)||apiMinInterval<0||apiMinInterval>60000)throw Error('OCR_API_MIN_INTERVAL_MS must be between 0 and 60000');
const geminiMinInterval = Number(process.env.OCR_GEMINI_MIN_INTERVAL_MS ?? 4500);
if(!Number.isInteger(geminiMinInterval)||geminiMinInterval<0||geminiMinInterval>60000)throw Error('OCR_GEMINI_MIN_INTERVAL_MS must be between 0 and 60000');
const geminiPacing=createGeminiPacing(geminiMinInterval);
pageFirstVerification(null,process.env); // Validate the optional override at startup.
const pageRequestQueueSlot = process.env.OCR_PAGE_FIRST !== '0';
const apiLimit = createInferenceLimiter(apiParallelism, (concurrency - 1) * apiParallelism + (pageRequestQueueSlot?concurrency:0), apiMinInterval);
const perProviderLimits=providerLimits(process.env,apiLimit,concurrency,apiParallelism);
const readerPreferences = createReaderPreferences(pool, process.env, {limit:apiLimit,geminiPacing});
const fieldProcesses = lowMemory ? 1 : Number(process.env.OCR_FIELD_PROCESSES ?? (concurrency > 1 ? 1 : 2));
if (![1, 2].includes(fieldProcesses)) throw Error('OCR_FIELD_PROCESSES must be 1 or 2');
const tuningThreads = process.env.OCR_NEURAL_THREADS !== undefined || concurrency > 1;
const neuralThreads = Number(process.env.OCR_NEURAL_THREADS ??
  Math.min(4, Math.max(1, Math.floor(availableParallelism() / (3 * concurrency)))));
if (tuningThreads && (!Number.isInteger(neuralThreads) || neuralThreads < 1 || neuralThreads > 4)) {
  throw Error('OCR_NEURAL_THREADS must be an integer between 1 and 4');
}
const pythonEnv = {...process.env};
// Page OCR and crop OCR run together. Do not let each OpenCV operation
// create a machine-sized thread pool on top of their inference threads.
pythonEnv.OCR_LIMIT_OPENCV_THREADS??='1';
if (lowMemory) pythonEnv.MALLOC_ARENA_MAX??='2'; // Fewer glibc arenas: less memory kept after each page.
if (!profiling || origin !== 'http://127.0.0.1:4318') delete pythonEnv.OCR_PROFILE_DETAIL;
if (tuningThreads) pythonEnv.OCR_NEURAL_THREADS = String(neuralThreads);
if (concurrency > 1) pythonEnv.OCR_LIMIT_OPENCV_THREADS = '1';
// The isolated QA benchmark pins all thread settings across worker counts.
const qaThreadProfile = profiling && origin === 'http://127.0.0.1:4318'
  ? process.env.OCR_QA_THREAD_PROFILE : undefined;
if (qaThreadProfile) {
  if (!['current', 'bounded'].includes(qaThreadProfile)) throw Error('Invalid QA OCR thread profile');
  const bounded = qaThreadProfile === 'bounded';
  pythonEnv.OCR_LIMIT_OPENCV_THREADS = bounded ? '1' : '0';
  if (bounded) pythonEnv.OCR_NEURAL_THREADS = '2';
  else delete pythonEnv.OCR_NEURAL_THREADS;
}
const slots = Array.from({length: concurrency}, () => ({worker: null, running: null}));
// A persistent worker keeps 150 to 350 MB while idle. Model load takes about 0.1 s.
const persistentPython = !lowMemory && process.env.OCR_PERSISTENT_WORKERS !== '0';
function runPython(slot,file,args,options) {
  const role=file===path.join(ocrDir,'read_pages.py')?'page':file===path.join(ocrDir,'verify_regions.py')?'crop':null;
  if(!persistentPython||!role)return run(python,[file,...args],{env:pythonEnv,...options});
  slot.pythonPools??={};
  slot.pythonPools[role]??=new PythonOcrPool({python,script:path.join(ocrDir,'persistent_worker.py'),env:pythonEnv,size:role==='page'?1:fieldProcesses});
  return slot.pythonPools[role].run(role,args,options);
}
const lastServed = new Map();
let dispatchOrder = 0;
let scanning = false;
let rescan = false;
let stopping = false;

const exportsQueue=createExportQueue();
const retentionDays=Number(process.env.DOCUMENT_RETENTION_DAYS||0);
if(!Number.isSafeInteger(retentionDays)||retentionDays<0)throw Error('Invalid DOCUMENT_RETENTION_DAYS');
const replica=process.env.OCR_WORKER_ID||'';
if(replica&&!/^[a-zA-Z0-9_-]{1,64}$/.test(replica))throw Error('Invalid OCR_WORKER_ID');


const databaseIdentity=new URL(process.env.DATABASE_URL);
const runtimeRoot=path.resolve(process.env.RUNTIME_DIR||path.join(root,'.runtime'));
const runtimeBase=path.join(runtimeRoot,createHash('sha256').update(databaseIdentity.host+databaseIdentity.pathname).digest('hex').slice(0,16),replica||'single');
if(!path.resolve(runtimeBase).startsWith(runtimeRoot+path.sep))throw Error('Invalid runtime path');
const runtime=path.join(runtimeBase,randomUUID());
await fs.mkdir(runtime,{recursive:true});

await fs.mkdir(path.join(root,'models'),{recursive:true});
const store=createDocumentStore(pool,runtime);
const processLease=await pool.connect();
processLease.on('error',()=>{console.error('Worker database lease lost; stopping for safe recovery.');process.exit(1);});
// Mixed legacy and replicated workers must never share the queue.
const leaseSql=replica?'SELECT pg_try_advisory_lock_shared(4317010) AND pg_try_advisory_lock(4317011,hashtext($1)) AS locked':'SELECT pg_try_advisory_lock(4317010) AS locked';
if(!(await processLease.query(leaseSql,replica?[replica]:[])).rows[0].locked)throw Error('OCR worker ID or database lease already in use.');
await cleanScratch(runtime,replica);



function json(res, status, value) {

  res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});

  res.end(JSON.stringify(value));

}

const profilingFile = profiling ? process.env.OCR_PROFILE_FILE : null;
const now = () => profiling ? performance.now() : 0;
let coordinatorSetupMs;
function record(profile, key, start) {
  if (profile) profile[key] = (profile[key] ?? 0) + now() - start;
}
function childTimings(profile, stdout) {
  if (!profile) return;
  const prefix = 'OCR_CHILD_TIMING:';
  const index = stdout.startsWith(prefix) ? 0 : stdout.lastIndexOf('\n' + prefix) + 1;
  if (!stdout.startsWith(prefix, index)) return;
  try {
    const values = JSON.parse(stdout.slice(index + prefix.length).split('\n', 1)[0]);
    for (const [key, value] of Object.entries(values)) {
      if (/^(?:pdf|skew|preview|rapid|crop|ovis)[a-zA-Z]*(?:Ms|Calls)$/.test(key) && Number.isFinite(value)) {
        profile[key] = (profile[key] ?? 0) + value;
      }
    }
  } catch { /* A missing diagnostic cannot fail extraction. */ }
}

// Keep what the pipeline reads from a Tesseract page (text, confidence, blocks to words).
// Drop per-character detail: it is most of the object and nothing reads it.
function slimPageData(data){
  for(const block of data?.blocks||[])for(const paragraph of block.paragraphs||[])for(const line of paragraph.lines||[])
    for(const word of line.words||[]){delete word.symbols;delete word.choices;}
  return data;
}

async function processDocument(slot, job, profile) {
    let fieldWorker,cropWorkerStarting;
    const signal = slot.controller.signal;
    const processingBegan = now();
    let step = now();
    function recognize(file, category) {
      tesseractSignal.throwIfAborted();
      const started = now();
      const output = category === 'tesseractPage'
        ? slot.worker.recognize(file, {}, {text:true,blocks:true})
        : (fieldWorker||slot.worker).recognize(file);
      const pending = abortable(output, tesseractSignal);
      if (!profile) return pending;
      profile[category + 'Calls'] = (profile[category + 'Calls'] ?? 0) + 1;
      return pending.finally(() => record(profile, category + 'InferenceMs', started));
    }

    const pipelineMode=selectPipelineMode(job,parallelThreeReaders||sequentialFieldsRequested);
    job.pipelineMode=pipelineMode;
    const fieldSequence=sequentialFieldsRequested&&pipelineMode==='parallel-three-reader';
    job.fieldSequence=fieldSequence;
    delete job.activeField;
    const sequenceEvent=(event,field)=>{
      if(fieldSequence&&profile)(profile.fieldSequenceEvents??=[]).push({event,page:field.page,index:field.index,atMs:now()-processingBegan});
    };
    const coordinator=pipelineMode==='parallel-three-reader'?new ReaderCoordinator({signal,diagnostics:job.readerDiagnostics={}}):null;
    const tesseractAbort=new AbortController();
    const tesseractSignal=coordinator?AbortSignal.any([signal,tesseractAbort.signal]):signal;
    let unmappedFailure=false;
    let tesseractFailed=false;
    const discardTesseract=async()=>{
      tesseractFailed=true;
      tesseractAbort.abort(new DOMException('Reader unavailable','AbortError'));
      const worker=slot.worker;slot.worker=null;
      await worker?.terminate().catch(()=>{});
    };
    // Low memory: one stage at a time. Field checks for a page that is read enter
    // before the next page read; the RapidOCR page pass enters last.
    const stageTurns=new Set();
    const takeTurn=priority=>{
      if(!reserveStage)return null;
      const turn=reserveStage(signal,priority);stageTurns.add(turn);return turn;
    };
    const earlyTurns=new Map();
    const endTurn=turn=>{if(turn){turn.release();stageTurns.delete(turn);}};
    let failureStage='setup';
    const runJob=(file,args,options)=>traceStage(failureStage,()=>file===python?runPython(slot,args[0],args.slice(1),{...options,signal}):run(file,args,{env:pythonEnv,...options,signal}),options.timeout);

    const began=Date.now();job.timings={};let checkpoint=began;
    job.pageEngines=initialPageEngines();

    const timed=stage=>{const now=Date.now();job.timings[stage]=now-checkpoint;checkpoint=now;};

    try {

      if (!await store.markProcessing(job)) {
        job.cancelled = true;
        return;
      }
      record(profile, 'claimWriteMs', step);
      if (profile) profile.processingAtMs = Date.now();
      failureStage='preferences';
      // AI is user-initiated per field; saved keys never enable upload-wide inference.
      const readWithModel = null;
      const twoReaders=!readWithModel;
      job.readerMode=twoReaders?'two-reader':'three-reader';
      if(twoReaders&&coordinator){coordinator.diagnostics.mode='parallel-two-reader';coordinator.diagnostics.readers.ai.status='disabled';}
      const pageFirst = !fieldSequence&&pageFirstVerification(readWithModel,process.env);
      const sequencePageFirst=fieldSequence&&pageFirstVerification(readWithModel,process.env);
      if(profile)profile.apiVerificationMode=sequencePageFirst?'page-first-field-sequence':fieldSequence?'field-sequence':pageFirst?'page-first':'field-crops';
      const pageReadings = new Map();
      const acceptedPageReadings = [];

      const streaming = Boolean(coordinator)||(streamApiVerification && readWithModel?.isExternal);
      const readerParallelism = readWithModel?.isExternal ? apiParallelism : modelParallelism;
      const modelProgress = readWithModel ? `Reading the field crops with ${readWithModel.readerName}…` : '';
      signal.throwIfAborted();
      job.status = 'processing'; job.message = 'Rendering PDF pages…';
      failureStage='render';

      step = now();
      const renderStarted=performance.now();
      const rendered = await runJob(python, [path.join(ocrDir,'render_pdf.py'),path.join(job.dir,'input.pdf'),job.dir], {timeout:renderTimeoutMs,windowsHide:true,maxBuffer:1024*1024});

      record(profile, 'renderProcessMs', step);
      job.timings.pdfRenderMs=Math.round(performance.now()-renderStarted);
      if (profile) profile.previewScratchReadyAtMs = Date.now();
      childTimings(profile, rendered.stdout);
      const pages = JSON.parse(await fs.readFile(path.join(job.dir,'pages.json'),'utf8'));
      job.message='Saving page previews…';
      step=now();
      const previewStarted=performance.now();
      await store.publishPreviews(job,pages);
      job.timings.previewPublishMs=Math.round(performance.now()-previewStarted);
      record(profile,'previewPublishMs',step);
      job.previewPages=[];job.previewRevision=0;

      timed('renderMs');

      step = now();
      const saved = job.forceFreshOcr || requireApi || requireOvis || fieldSequence ? null : await findSavedReview(pool, job.sha256, job.ownerId);

      record(profile, 'savedReviewLookupMs', step);
      if(savedReviewMatches(saved,job.sha256,pages)){

        job.pages=saved.pages;job.sourceAudit=saved.sourceAudit;job.reviewApplied=true;job.total=pages.length;job.completed=pages.length;

        step = now();
        for(const p of job.pages)for(const f of p.fields)f.sourceCheckedValue=f.value;verifyDocument(job);
        record(profile, 'finalValidationMs', step);
        if (profile) profile.savedReviewReused = true;
        if(coordinator){
          coordinator.diagnostics.reusedSavedReview=true;
          coordinator.diagnostics.verification='completed';
          coordinator.diagnostics.phase='saving';
        }

        job.status='complete';job.message='Loaded saved review for this exact PDF';return;

      }

      job.total = pages.length;

      job.processingPhase='locating';
      job.message='Locating fields — no fields verified yet…';
      failureStage='page_ocr';

      // Instruction pages already display the embedded text and have no claim
      // fields. Tesseract still supplies their existing OCR diagnostics.
      if(coordinator)coordinator.diagnostics.phase='readers';
      const embeddedCoverage=new Map();
      if(fieldSequence&&twoReaders)for(const page of pages){
        const layout=embeddedCoverageLayout(page);
        if(layout)embeddedCoverage.set(page.number,layout);
      }
      job.coverageLayoutPages=[...embeddedCoverage.keys()];
      const neuralPages = pages.filter(page => !embeddedCoverage.has(page.number)&&!isClaimInstructionPage(page.embeddedText));
      const ocrStarted = now();
      const neuralStarted = now();
      const neuralReady = new Map(pages.map(page => [page.number,Promise.withResolvers()]));
      const tessReady = new Map(pages.map(page => [page.number,Promise.withResolvers()]));
      for (const gate of [...neuralReady.values(),...tessReady.values()]) void gate.promise.catch(()=>{});
      for (const page of pages) if(embeddedCoverage.has(page.number)||isClaimInstructionPage(page.embeddedText)) neuralReady.get(page.number).resolve();
      // Low memory: the field checks tell the page reader when a page's fields are queued.
      const locateSettled=new Map(pages.map(page=>[page.number,Promise.withResolvers()]));
      const settleLocate=number=>locateSettled.get(number)?.resolve();
      const tesseractAsked=Promise.withResolvers();
      let rapidTurn=null;
      let neuralTask = trackPageEngine(job.pageEngines,'rapidocr',async()=>{
        if(lowMemory){
          await abortable(tesseractAsked.promise,signal); // Tesseract pages enter first.
          rapidTurn=takeTurn(STAGE.rapid);
          await rapidTurn.ready;
        }
        const operation=runPython(slot,path.join(ocrDir,'read_pages.py'),[job.dir,...neuralPages.map(page=>String(page.number))],{
          signal,timeout:pageOcrTimeoutMs(neuralPages.length),windowsHide:true,maxBuffer:1024*1024,
        });
        let buffer='';
        operation.child.stdout.setEncoding('utf8');
        operation.child.stdout.on('data',chunk=>{
          buffer+=chunk;
          let end;
          while((end=buffer.indexOf('\n'))>=0){
            const line=buffer.slice(0,end).trim();buffer=buffer.slice(end+1);
            if(line.startsWith('NEURAL_PAGE_READY:')) neuralReady.get(Number(line.slice(18)))?.resolve();
          }
        });
        return traceStage('page_ocr',()=>operation,pageOcrTimeoutMs(neuralPages.length)).then(result=>{
          // The files are also checked when organized; this completion fallback
          // supports readers without streaming events without hiding failures.
          for(const page of neuralPages)neuralReady.get(page.number).resolve();
          return result;
        }).finally(()=>endTurn(rapidTurn));
      },{skip:!neuralPages.length,signal});

      if(coordinator){
        const raw=neuralTask;
        neuralTask=coordinator.run('rapidocr',()=>raw).finally(()=>{for(const gate of neuralReady.values())gate.resolve();});
      }
      if (profile && neuralPages.length) {
        profile.rapidPageStartMs = neuralStarted - ocrStarted;
        neuralTask = neuralTask.then(result => {
          if(result)childTimings(profile, result.stdout);
          return result;
        }, error => {
          profile.rapidPageExit = Number.isInteger(error.code) ? error.code : error.name;
          profile.rapidPageAllocationFailure = /std::bad_alloc|MemoryError|failed to allocate|out of memory|insufficient memory|paging file is too small/i.test(error.stderr || '');
          throw error;
        }).finally(() => {profile.rapidPageEndMs = now() - ocrStarted;});
      }

      const tesseractStarted = now();
      if (profile) {
        profile.tesseractPageStartMs = tesseractStarted - ocrStarted;
        profile.tesseractWarm = !!slot.worker;
        profile.tesseractInitMs = 0;
      }
      // Decide synchronously whether the first crop is possible. A page needing
      // Tesseract must never wait on its own layout promise.
      const firstLayout=lowMemory&&streaming&&fieldSequence&&pages.length&&!isClaimInstructionPage(pages[0].embeddedText)
        ? embeddedCoverage.get(pages[0].number)?.mapped||locatePriorityFields(pages[0],pages[0].layoutTokens,pages[0].embeddedText,{embedded:true,allFields:true}):null;
      let tesseractTask=trackPageEngine(job.pageEngines,'tesseract',()=>traceStage('page_ocr',async()=>{
      let tesseractTurn=null;
      try{
      if(lowMemory&&fieldSequence&&streaming&&pages.length&&firstLayout){
        // A searchable first page needs no reader to find its fields. Let its field checks ask first.
        await abortable(locateSettled.get(pages[0].number).promise,signal);
      }
      tesseractTurn=takeTurn(STAGE.tesseract);
      tesseractAsked.resolve();
      await tesseractTurn?.ready;
      const ensurePageWorker=async()=>{
      if (!slot.worker) {
        const initStarted = now();
        signal.throwIfAborted();
        const initializedWorker = await createWorker('eng', 1, {
          ...tesseractOptions, logger: info => {
            if (slot.document && info.status === 'recognizing text') {
              slot.document.pageProgress = Math.round(info.progress * 100);
              const engine=slot.document.pageEngines?.tesseract;
              if(engine?.status==='running')engine.percent=slot.document.pageProgress;
            }
          },
        });
        // A late initialization must not replace a worker belonging to a recovered job.
        if(coordinator&&(tesseractFailed||signal.aborted)){
          await initializedWorker.terminate().catch(()=>{});
          signal.throwIfAborted();throw new DOMException('Reader timed out','TimeoutError');
        }
        slot.worker=initializedWorker;
        record(profile, 'tesseractInitMs', initStarted);
        signal.throwIfAborted();
      }
      };
      await ensurePageWorker();

      const results=[];

      for(const page of pages) {
        tesseractSignal.throwIfAborted();
        if(lowMemory&&!tesseractTurn){
          tesseractTurn=takeTurn(STAGE.tesseract);
          await tesseractTurn.ready;
          await ensurePageWorker();
        }

        job.pageProgress=0;
        Object.assign(job.pageEngines.tesseract,{page:page.number,total:pages.length,percent:0});

        const parametersStarted = now();
        await abortable(slot.worker.setParameters({tessedit_pageseg_mode:'3',preserve_interword_spaces:'1'}),tesseractSignal);
        record(profile, 'tesseractPageParametersMs', parametersStarted);

        const {data} = await recognize(path.join(job.dir,`page-${page.number}.png`),'tesseractPage');

        if(!lowMemory)results.push(data);
        if(!fieldSequence){
          job.previewPages.push(tesseractPreview(data,page));
          job.previewRevision++;
          if(profile&&profile.firstResultsAtMs===undefined)profile.firstResultsAtMs=Date.now();
        }
        tessReady.get(page.number).resolve(lowMemory?slimPageData(data):data);
        // Wait only for the layout decision, never for crop completion. In low
        // memory mode the locator uses this page's Tesseract data or embedded
        // text and must not depend on the later RapidOCR pass.
        if(lowMemory&&fieldSequence)await abortable(locateSettled.get(page.number).promise,tesseractSignal);
        if(lowMemory&&page!==pages.at(-1)){
          // If field checks wait, free the page worker (about 300 MB) and let
          // them run before the next page.
          if(reserveStage.waiting(STAGE.crop)){
            const pageWorker=slot.worker;slot.worker=null;
            await pageWorker?.terminate().catch(()=>{});
            endTurn(tesseractTurn);tesseractTurn=null;
          }
        }
      }
      if(lowMemory){
        // The WASM heap grows to about 300 MB for a full page and never shrinks.
        // Free it before RapidOCR starts. Crop reads use a new, small worker.
        const pageWorker=slot.worker;slot.worker=null;
        await pageWorker?.terminate().catch(()=>{});
      }
      return results;
      }finally{tesseractAsked.resolve();endTurn(tesseractTurn);}
      }),{signal});

      if(coordinator){
        const raw=tesseractTask;
        tesseractTask=coordinator.run('tesseract',()=>raw,{
          timeoutMs:pageOcrTimeoutMs(pages.length),
          onTimeout:discardTesseract,
        }).then(async result=>{
          if(result===undefined)await discardTesseract();return result;
        }).finally(()=>{for(const gate of tessReady.values())gate.resolve();});
      }
      if (profile) tesseractTask = tesseractTask.finally(() => {profile.tesseractPageEndMs = now() - ocrStarted;});
      const pagesFinished=Promise.all([neuralTask,tesseractTask]).then(()=>{
      timed('pageOcrMs');
      record(profile, 'pageOcrWallMs', ocrStarted);
      if (profile && neuralPages.length) {
        const rapidEnd = profile.rapidPageEndMs;
        const tessEnd = profile.tesseractPageEndMs;
        profile.pageEngineOverlapMs = Math.max(0, Math.min(rapidEnd, tessEnd) - Math.max(profile.rapidPageStartMs, profile.tesseractPageStartMs));
        profile.rapidFinishedBeforeJoinMs = Math.max(0, tessEnd - rapidEnd);
        profile.tesseractFinishedBeforeJoinMs = Math.max(0, rapidEnd - tessEnd);
      }

      }).catch(async error=>{
        slot.controller.abort(error);
        for(const gate of [...neuralReady.values(),...tessReady.values()])gate.reject(error);
        await Promise.allSettled([neuralTask,tesseractTask]);
        throw error;
      });
      void pagesFinished.catch(()=>{});
      if(!streaming)await pagesFinished;
      const pending=[];
      const earlyBatches=new Map();
      const locatedPages=new Map();
      // Every text field needs independent evidence from both local readers.
      let verificationStarted;
      let verificationWallStarted;
      const preparePages=async function* (producerSignal){
      const readySignal=AbortSignal.any([signal,producerSignal]);
      const selectReading = profile ? (label, first, second) => {
        const started = now();
        const chosen = chooseReading(label, first, second);
        record(profile, 'pageReconciliationMs', started);
        return chosen;
      } : undefined;
      if (profile) profile.pageReconciliationMs = 0;
      const passes=fieldSequence?[...pages.map(page=>({page,locate:true})),...pages.map(page=>({page,locate:false}))]:pages.map(page=>({page,locate:false}));
      for(const {page,locate} of passes){
        let early=locatedPages.get(page.number);
        if(locate&&!isClaimInstructionPage(page.embeddedText)){
          early=(page===pages[0]&&firstLayout)||embeddedCoverage.get(page.number)?.mapped||locatePriorityFields(page,page.layoutTokens,page.embeddedText,{embedded:true,allFields:true});
          if(!early){
            const fromText=tessReady.get(page.number).promise.then(data=>
              locatePriorityFields(page,tesseractLayoutTokens(data),data?.text,{allFields:true}));
            // In serial mode RapidOCR runs after all layout decisions. Reading
            // its files here would only duplicate the later coverage pass.
            if(lowMemory){
              early=await abortable(fromText.catch(()=>null),readySignal);
            }else{
              const fromNeural=neuralReady.get(page.number).promise.then(async()=>{
                const tokens=JSON.parse(await fs.readFile(path.join(job.dir,`neural-${page.number}.json`),'utf8'));
                return locatePriorityFields(page,tokens,page.embeddedText||tokens.map(t=>t.text).join('\n'),{allFields:true});
              });
              const candidates=[fromNeural,fromText].map(p=>p.then(value=>{
                if(!value)throw Error('Layout not ready');
                return value;
              }));
              early=await abortable(Promise.any(candidates).catch(()=>null),readySignal);
            }
          }
          if(!early?.fields.length)early=null;
          if(lowMemory&&!early)job.pages.push({number:page.number,fields:[],serviceLines:[],type:"Locating fields"});
          if(early){
            locatedPages.set(page.number,early);
            for(const field of early.fields)field.earlyLocated=true;
            if(lowMemory){
              const turn=takeTurn(STAGE.crop);
              earlyTurns.set(page.number,turn);
              settleLocate(page.number);
              // Start the crop worker only after the full-page heap is released.
              await abortable(turn.ready,readySignal);
            }
            // Dedicated crop worker avoids queuing behind full-page Tesseract.
            fieldWorker??=await createWorker('eng',1,tesseractOptions);
            job.pages.push(early);job.previewRevision++;
            const fields=early.fields.map((f,index)=>({page:page.number,index,label:f.label,bbox:f.bbox,rapidSingleLine:rapidSingleLineField(early,f),...(twoReaders?{localSequence:true}:{ovis:'single'}),parallelReaders:true,waitForComparison:true}));
            pending.push(...fields);coordinator?.register(fields);job.verifyTotal=pending.length;
            job.processingPhase='verifying';
            const finished=Promise.withResolvers();earlyBatches.set(page.number,finished);

            settleLocate(page.number);
            yield fields;
            // The generator can be prefetched: wait for publication before
            // merging later layout evidence into the same stable field indexes.
            await abortable(finished.promise,readySignal);
            earlyBatches.delete(page.number);
            if(fields.some(f=>early.fields[f.index].backgroundVerification!=='complete'))throw Error('Early field verification did not finish');
            job.message=`All ${fields.length} mapped field checks finished on page ${page.number}. Finishing page coverage checks…`;
            job.processingPhase='coverage';job.previewRevision++;
          }
        }
        // Finish all available field queues before joining full-page coverage.
        settleLocate(page.number);
        if(locate)continue;
        const [,pageData]=await abortable(Promise.all([neuralReady.get(page.number).promise,tessReady.get(page.number).promise]),readySignal);
        let data=pageData;
        let neural;
        if(coordinator){
          try{
            neural=embeddedCoverage.get(page.number)?.tokens||(isClaimInstructionPage(page.embeddedText)?[]:JSON.parse(await fs.readFile(path.join(job.dir,`neural-${page.number}.json`),'utf8')));
            if(!Array.isArray(neural)||neural.some(t=>typeof t.text!=='string'||!t.bbox||!Number.isFinite(t.confidence)||!['x0','x1','y0','y1'].every(k=>Number.isFinite(t.bbox[k]))))throw Error('Invalid neural page output');
          }catch(error){coordinator.fail('rapidocr',error);neural=[];unmappedFailure=true;}
          if(!data){data={text:neural.map(token=>token.text).join('\n'),blocks:[],confidence:0};}
        }

        step = now();
        let organized = organize(data,page);
        record(profile, 'fieldOrganizationMs', step);

        step = now();
        neural??=isClaimInstructionPage(page.embeddedText) ? [] :
          JSON.parse(await fs.readFile(path.join(job.dir,`neural-${page.number}.json`),'utf8'));

        record(profile, 'rapidOutputReadMs', step);
        step = now();
        const beforeReconciliation = profile?.pageReconciliationMs ?? 0;
        Object.assign(organized,extractAccurate(neural,data,organized,selectReading));
        organized.observations=observe(neural,organized);
        if(organized.explanations)organized.glossaryBoxes=glossaryBoxes(neural,organized);
        if(page.knownBlank)organized.knownBlank=true;
        if(embeddedCoverage.has(page.number))organized.layoutSource='pdf-text';
        if (profile) {
          profile.fieldExtractionMs = (profile.fieldExtractionMs ?? 0) +
            now() - step - (profile.pageReconciliationMs - beforeReconciliation);
        }

        if(early)organized=mergeLocatedPage(early,organized);
        else {
          const index=job.pages.findIndex(p=>p.number===page.number);
          if(index<0)job.pages.push(organized);else job.pages[index]=organized;
        }
        job.previewRevision++;

        job.completed = page.number;
        let fields=organized.fields.flatMap((field,index)=>
          field.backgroundVerification==='complete' ? [] :
          [{page:page.number,index,label:field.label,bbox:field.bbox,rapidSingleLine:rapidSingleLineField(organized,field),...(readWithModel?{ovis:modelMode}:{}),...(coordinator?{parallelReaders:true}:{}),...(fieldSequence&&!readWithModel?{localSequence:true}:{})}]);
        if(fieldSequence)fields=orderFieldTargets(fields,organized).map(field=>({...field,...(twoReaders?{localSequence:true}:{ovis:'single'}),waitForComparison:true}));
        const retries=fields.filter(f=>organized.fields[f.index].recheckEarlyField);
        coordinator?.retryFields(retries);
        coordinator?.register(fields.filter(f=>!organized.fields[f.index].recheckEarlyField));
        if(pageFirst && fields.length){
          job.message='Comparing the two page OCR readings with the API page reading…';
          const started=now();
          const targets=fields.map(({index,bbox})=>({id:'f'+index,
            group:organized.fields[index].group,label:organized.fields[index].label,
            box:[bbox.x0/page.width,bbox.y0/page.height,bbox.x1/page.width,bbox.y1/page.height]}));
          const perform=()=>traceStage('model',()=>readWithModel.page(path.join(job.dir,`page-${page.number}.png`),targets,readySignal,
            profile?()=>{profile.apiPageAttempts=(profile.apiPageAttempts||0)+1;}:undefined));
          if(coordinator)coordinator.diagnostics.readers.ai.requestCount++;
          const results=(coordinator?await coordinator.run('ai',perform):await perform())||{};
          record(profile,'apiPageWallMs',started);
          if(profile)profile.apiPageRequests=(profile.apiPageRequests||0)+1;
          fields=fields.filter(target=>{
            const model=results['f'+target.index]||{state:'unavailable',error:'missing_reading'};
            const reading=pageFieldReading(organized.fields[target.index],page.number,target.index,model);
            pageReadings.set(page.number+':'+target.index,reading);
            const agreed=pageReadingsAgree(organized.fields[target.index],reading,readWithModel.readerName);
            // A failed page API call must not fan out into hundreds of failed
            // crop requests. Preserve the missing third reading for review.
            if(!agreed && model.state!=='unavailable')return true;
            acceptedPageReadings.push(reading);
            const field=organized.fields[target.index];
            applyThreeReaderComparison(field,reading,job.id,page.number,target.index,readWithModel.readerName);
            field.backgroundVerification='complete';
            field.fieldReady=!field.earlyLocated||!field.ocrComparison.needsReview;
            field.verification={status:field.ocrComparison.needsReview?'attention':'passed',messages:[]};
            job.previewRevision++;
            coordinator?.field('rapidocr',target,typeof reading.text==='string'?reading:undefined);
            coordinator?.field('tesseract',target,reading.independent);
            coordinator?.field('ai',target,model);
            if(profile&&agreed)profile.pageFieldsAccepted=(profile.pageFieldsAccepted||0)+1;
            return false;
          });
        }
        for(const field of fields){
          const index=pending.findIndex(f=>f.page===field.page&&f.index===field.index);
          if(index<0)pending.push(field);else pending[index]=field;
        }
        job.verifyTotal=pending.length;
        if(profile)profile.cropFieldsRequested=pending.length;
        yield fields;
      }
      await pagesFinished;
      };
      let batches;
      if(!streaming){
        for await(const fields of preparePages(signal)){void fields;}
        const fieldPages=[...Map.groupBy(pending,field=>field.page).values()];
        batches=fieldProcesses===1?(pending.length?[pending]:[]):fieldPages;
      }
      {
        failureStage='field_ocr';

        job.verified=0;job.verifyTotal=pending.length;

        const readings=[];
        const rapidReadings=new Map();
        const ovisReadings=new Map();
        const ovisRequests=profile?[]:null;
        let ovisCompleted=0;
        const cropKey=({page,index})=>page+':'+index;
        let sequenceWindow;
        const localReady=new Map();
        const localResult=crop=>{const key=cropKey(crop),rapid=rapidReadings.get(key),local=readings.find(r=>cropKey(r)===key);return rapid&&local?{...rapid,independent:local.independent,independentAttempts:local.independentAttempts}:null;};
        const publishOneField=crop=>{
          const key=cropKey(crop);
          const local=readings.find(r=>cropKey(r)===key);
          const rapid=coordinator?rapidReadings.get(key):local;
          const model=ovisReadings.get(key);
          if(!local||!rapid||(!twoReaders&&!model))return false;
          const field=job.pages.find(p=>p.number===crop.page)?.fields[crop.index];
          if(!field)return false;
          if(field.backgroundVerification==='complete')return true;
          applyThreeReaderComparison(field,{...rapid,independent:local.independent,
            independentAttempts:local.independentAttempts,ovis:model},job.id,crop.page,crop.index,readWithModel?.readerName,{twoReaders});
          field.backgroundVerification='complete';
          field.fieldReady=twoReaders||completedFieldReady(field,model);
          field.verification={status:field.ocrComparison.needsReview?'attention':'passed',messages:[]};
          job.previewRevision++;
          job.timings.firstFieldCheckMs??=Date.now()-began;
          if(field.value&&!field.ocrComparison.needsReview)job.timings.firstVerifiedValueMs??=Date.now()-began;
          if(fieldSequence){
            sequenceEvent('published',crop);
            if(profile&&profile.firstResultsAtMs===undefined)profile.firstResultsAtMs=Date.now();
            job.verified=readings.filter(r=>job.pages.find(p=>p.number===r.page)?.fields[r.index]?.backgroundVerification==='complete').length;
          }
          return true;
        };
        const publishField=crop=>{
          if(localResult(crop))localReady.get(cropKey(crop))?.();
          if(!sequenceWindow){publishOneField(crop);return;}
          sequenceWindow.drain(publishOneField);
          const active=sequenceWindow.active;
          if(active){
            job.activeField={page:active.page,index:active.index,label:cropLabel(active)};
            job.message=`Checking ${cropLabel(active)} on page ${active.page} with ${twoReaders?'both OCR readers':'all three readers'}…`;
          }
          const release=sequenceWindow.release(field=>rapidReadings.has(cropKey(field))&&readings.some(r=>cropKey(r)===cropKey(field)));
          if(release)void fs.writeFile(path.join(job.dir,fieldCompletionGate(release)),'1',{signal})
            .catch(error=>slot.controller.abort(error));
        };
        const profileRequest=profile ? request=>ovisRequests.push(request) : undefined;
        const cropLabel=crop=>job.pages.find(page=>page.number===crop.page).fields[crop.index].label;
        const readCrop=async crop=>{
          const perform=()=>traceStage('model',()=>readWithModel(path.join(job.dir,crop.file),cropLabel(crop),signal,profile ? request=>profileRequest({...request,readyWaitMs:request.start-crop.readyAt}) : undefined));
          if(!coordinator)return perform();
          const bytes=await fs.readFile(path.join(job.dir,crop.file)).catch(()=>null);
          const key=bytes?checkpointKey({...crop,label:cropLabel(crop),readerName:readWithModel.checkpointIdentity||readWithModel.readerName,bytes}):null;
          const previous=key&&job.readerCheckpoint?.[key];
          if(previous?.state==='read'&&typeof previous.text==='string'){
            coordinator.diagnostics.readers.ai.reusedFields++;
            return previous;
          }
          coordinator.diagnostics.readers.ai.requestCount++;
          const result=await coordinator.run('ai',perform)||{state:'unavailable',error:'request_failed'};
          if(key&&result.state==='read'){
            try{await traceStage('persistence',()=>store.checkpoint(job,key,result));}
            catch(error){slot.controller.abort(error);throw error;}
          }
          return result;
        };
        const readOne=sequencePageFirst?createPageFieldReader({
          getPage:number=>job.pages.find(page=>page.number===number),
          readPage:async(number,targets)=>{
            coordinator.diagnostics.readers.ai.requestCount++;
            if(profile)profile.apiPageRequests=(profile.apiPageRequests||0)+1;
            return await coordinator.run('ai',()=>traceStage('model',()=>readWithModel.page(
              path.join(job.dir,`page-${number}.png`),targets,signal,profileRequest)))
              ||Object.fromEntries(targets.map(target=>[target.id,{state:'unavailable',error:'request_failed'}]));
          },
          readCrop,
          localReading:async crop=>{
            if(!localResult(crop))await abortable(new Promise(resolve=>localReady.set(cropKey(crop),resolve)),signal);
            return localResult(crop);
          },
          agrees:(field,reading,model)=>pageReadingsAgree(field,{...reading,ovis:model},readWithModel.readerName),
        }):readCrop;
        const saveModelReading=(crop,result)=>{
          if(ovisReadings.has(cropKey(crop)))throw Error('Duplicate model field response');
          coordinator?.field('ai',crop,result);
          ovisReadings.set(cropKey(crop),result);
          sequenceEvent('model_done',crop);
          publishField(crop);
          ovisCompleted++;
          if(job.message===modelProgress) job.verified=ovisCompleted;
        };
        const modelLanes=readWithModel?Array.from({length:readerParallelism},()=>serialConsumer(async task=>{
          signal.throwIfAborted();
          if(!task.crops){
            saveModelReading(task,await readOne(task));
            return;
          }
          const keys=task.crops.map(crop=>({id:crop.id,field:cropLabel(crop)}));
          const results=await traceStage('model',()=>readWithModel.composite(path.join(job.dir,task.file),keys,signal,profileRequest));
          for(const crop of task.crops){
            const attempted=results[crop.id];
            if(attempted.state==='read'||attempted.error==='unreadable') saveModelReading(crop,attempted);
            else saveModelReading(crop,{...await readOne(crop),previousAttempts:[attempted]});
          }
        })):[];
        let nextModelLane=0;

        const readTesseractCrop=async reading=>{

          signal.throwIfAborted();

          // Keep the retained Tesseract worker's page-before-crop order and parameters.
          if(!fieldWorker)await tesseractTask;
          sequenceEvent('tesseract_started',reading);
          if(coordinator&&tesseractFailed&&!fieldWorker)throw Error('Tesseract page reader unavailable');
          // Low memory: the page worker was closed after the page pass.
          if(lowMemory&&!fieldWorker&&!slot.worker)fieldWorker=await (cropWorkerStarting??=createWorker('eng',1,tesseractOptions));
          const cropWorker=fieldWorker||slot.worker;
          const page = job.pages.find(p=>p.number===reading.page);
          const field = page?.fields[reading.index];
          const hospitalState = field?.label === 'State' && needsHospitalCropRetry(page,field);
          let parametersStarted = now();
          await abortable(cropWorker.setParameters({tessedit_pageseg_mode:reading.single&&!hospitalState?'7':'6',preserve_interword_spaces:'1'}),tesseractSignal);
          record(profile, 'tesseractCropParametersMs', parametersStarted);

          const tesseractStarted=performance.now();
          const {data}=await recognize(path.join(job.dir,reading.cropFile),'tesseractCrop');

          reading.independent={text:data.text,confidence:data.confidence};
          const needsMoreEvidence = data.confidence<90 || (hospitalState && !normalizeReading(field.label,data.text));
          if(reading.single&&needsMoreEvidence){
            parametersStarted = now();
            await abortable(cropWorker.setParameters({tessedit_pageseg_mode:'8'}),tesseractSignal);
            record(profile, 'tesseractCropRetryParametersMs', parametersStarted);
            const retry=await recognize(path.join(job.dir,reading.cropFile),'tesseractCropRetry');
            reading.independentAttempts=[reading.independent,{text:retry.data.text,confidence:retry.data.confidence}];
            if(retry.data.confidence>data.confidence)reading.independent=reading.independentAttempts[1];
          }

          if(reading.single&&reading.independent.confidence<90&&reading.smallCropFile){
            const label=pending.find(p=>p.page===reading.page&&p.index===reading.index)?.label||'';
            reading.independentAttempts??=[reading.independent];
            for(const mode of ['7','8']){
              parametersStarted = now();
              await abortable(cropWorker.setParameters({tessedit_pageseg_mode:mode}),tesseractSignal);
              record(profile, 'tesseractCropRetryParametersMs', parametersStarted);
              const retry=await recognize(path.join(job.dir,reading.smallCropFile),'tesseractCropRetry');
              const candidate={text:retry.data.text,confidence:retry.data.confidence};reading.independentAttempts.push(candidate);
              if(normalizeReading(label,candidate.text)&&(!normalizeReading(label,reading.independent.text)||candidate.confidence>reading.independent.confidence))reading.independent=candidate;
            }
          }
          reading.independent.durationMs=performance.now()-tesseractStarted;
          sequenceEvent('tesseract_done',reading);
        };
        const consumer=serialConsumer(async reading=>{
          if(coordinator){
            const attempt={...reading};
            const completed=await coordinator.run('tesseract',async()=>{await readTesseractCrop(attempt);return true;},{
              timeoutMs:pageOcrTimeoutMs(1),
              onTimeout:discardTesseract,
            });
            if(completed)Object.assign(reading,attempt);
            else {await discardTesseract();reading.independent={...attempt.independent,state:'unavailable',error:'reader_failed'};reading.independentAttempts=attempt.independentAttempts;}
            coordinator.field('tesseract',reading,reading.independent);
            coordinator.diagnostics.readers.tesseract.retryCount+=Math.max(0,(reading.independentAttempts?.length||1)-1);
          }else await readTesseractCrop(reading);
          readings.push(reading);if(!fieldSequence)job.verified=readings.length;job.verifyTotal=pending.length;
          publishField(reading);
        });

        const parallelism = fieldSequence?1:fieldProcesses;
        const stream = streaming ? streamReadyFieldPages : streamFieldPages;
        let verificationError;
        try {
          await stream(streaming ? preparePages : batches, parallelism, async (fields, emit, pageSignal) => {
            const produce=async()=>{
            const cropTurn=earlyTurns.get(fields[0].page)??takeTurn(STAGE.crop);
            earlyTurns.delete(fields[0].page);
            try{
            await cropTurn?.ready;
            sequenceWindow=fieldSequence?new OrderedFieldWindow(fields):null;
            for(const field of fields){
              if(!job.pages.find(p=>p.number===field.page).fields[field.index].recheckEarlyField)continue;
              const key=cropKey(field);
              rapidReadings.delete(key);ovisReadings.delete(key);localReady.delete(key);
              const old=readings.findIndex(r=>cropKey(r)===key);
              if(old>=0)readings.splice(old,1);
            }
            job.processingPhase='verifying';
            if(verificationStarted===undefined)job.message='Zooming in and checking each field against two close-up readings…';
            verificationStarted??=now();
            verificationWallStarted??=Date.now();
            const page = fields[0].page;
            const expected=new Set(fields.map(cropKey)), seenModel=new Set(), seenReading=new Set(), seenTess=new Set();
            const checkMapping=(crop,seen)=>{
              const key=cropKey(crop);
              if(!expected.has(key)||seen.has(key))throw Error('Invalid or duplicate field response mapping');
              seen.add(key);
            };
            const input = path.join(job.dir, `verify-input-${page}.json`);
            const output = path.join(job.dir, `verify-output-${page}.json`);
            const batchSignal = AbortSignal.any([signal, pageSignal]);
            if(fieldSequence)await Promise.all(fields.map(field=>fs.rm(path.join(job.dir,fieldCompletionGate(field)),{force:true})));
            const cropTimeout=fieldSequence?Math.max(120000,fields.length*600000):Math.max(120000,fields.length*5000);
            const mapped=job.pages.find(p=>p.number===page);
            const layout=mapped?.type==='Professional claim'?(formVersion(mapped)==='08/05'?'legacy':'professional'):
              mapped?.type==='Hospital claim'?'hospital':mapped?.type==='Payment explanation'?'payment':null;
            await fs.writeFile(input, JSON.stringify(fields.map(f=>{
              const b=f.bbox;
              const overlapsAbove=layout==='payment'&&f.label==='Adjustment amount'&&mapped.fields.some(other=>{
                const a=other.bbox;
                return other.label===f.label&&a&&a.y0<b.y0&&a.y1>b.y0&&a.x0<b.x1&&a.x1>b.x0;
              });
              const sharedProcedure=layout==='hospital'&&['CPT / HCPCS','Modifiers'].includes(f.label)&&
                /^\d{5}[A-Z]{2}$/.test(mapped.fields[f.index]?.rawValue?.trim()??'');
              return {...f,layout,overlapsAbove,sharedProcedure};
            })), {signal:batchSignal});
            const cropProcessStarted = now();
            const verification = runPython(slot, path.join(ocrDir,'verify_regions.py'),[job.dir,input,output], {
              env:pythonEnv, signal:batchSignal, timeout:cropTimeout, windowsHide:true, maxBuffer:32*1024*1024,
            });
            let buffer = '', streamError;
            const streamed = [];
            verification.child.stdout.setEncoding('utf8');
            verification.child.stdout.on('data', chunk => {
              buffer += chunk;
              let end;
              while ((end = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, end).trim();
                buffer = buffer.slice(end + 1);
                if (streamError || batchSignal.aborted) continue;
                try {
                  if (line.startsWith('LOCAL_CROP:')||line.startsWith('OVIS_CROP:')||line.startsWith('OVIS_BATCH:')) {
                    const separator=line.indexOf(':');
                    const task=JSON.parse(line.slice(separator+1));
                    task.readyAt=performance.now();
                    for(const crop of task.crops||[task])checkMapping(crop,seenModel);
                    if(fieldSequence){
                      if(task.crops)throw Error('Field sequence requires individual crops');
                      sequenceWindow.start(task);
                      const active=sequenceWindow.active;
                      job.activeField={page:active.page,index:active.index,label:cropLabel(active)};
                      sequenceEvent('started',task);
                      job.message=`Checking ${cropLabel(active)} on page ${active.page} with ${twoReaders?'both OCR readers':'all three readers'}…`;
                      job.previewRevision++;
                    }
                    if(!twoReaders)modelLanes[nextModelLane++%modelLanes.length].push(task);
                    continue;
                  }
                  if(coordinator&&line.startsWith('TESSERACT_CROP:')){
                    const crop=JSON.parse(line.slice(15));
                    checkMapping(crop,seenTess);
                    emit(crop);continue;
                  }
                  if (!line.startsWith('FIELD_RESULT:')) continue;
                  const reading = JSON.parse(line.slice(13));
                  checkMapping(reading,seenReading);
                  streamed.push([reading.page, reading.index]);
                  if(coordinator){
                    if(typeof reading.text!=='string'||!Number.isFinite(reading.confidence)||!Array.isArray(reading.variants)||
                      reading.variants.some(v=>typeof v.text!=='string'||!Number.isFinite(v.confidence)))throw Error('Malformed field reading');
                    rapidReadings.set(cropKey(reading),reading);
                    sequenceEvent('rapid_done',reading);
                    publishField(reading);
                    coordinator.field('rapidocr',reading,reading);
                  }else emit(reading);
                } catch (error) { streamError = error;if(fieldSequence)slot.controller.abort(error); }
              }
            });
            const cropResult = await traceStage('field_ocr',()=>verification,cropTimeout);
            record(profile, 'rapidCropProcessMs', cropProcessStarted);
            childTimings(profile, cropResult.stdout);
            if (streamError) throw streamError;
            const produced = JSON.parse(await fs.readFile(output, 'utf8'));
            if (produced.length !== streamed.length || produced.some((reading, index) =>
              reading.page !== streamed[index][0] || reading.index !== streamed[index][1])) {
              throw Error('Incomplete field verification stream');
            }
            }finally{endTurn(cropTurn);}
            };
            try{
              if(coordinator)await coordinator.run('rapidocr',produce);
              else await produce();
            }finally{earlyBatches.get(fields[0].page)?.resolve();}
          }, reading => consumer.push(reading));
        } catch (error) {
          verificationError = error;
          slot.controller.abort(error);
        }
        const pageResults=await Promise.allSettled([pagesFinished,neuralTask,tesseractTask]);
        verificationError??=pageResults.find(result=>result.status==='rejected')?.reason;
        const libraryResult=await consumer.drain().catch(error=>{
          slot.controller.abort(error);
          return {error};
        });
        if(coordinator){
          const tess=new Map(readings.map(reading=>[cropKey(reading),reading]));
          readings.length=0;
          for(const field of pending){
            const independent=tess.get(cropKey(field));
            readings.push({...field,variants:[],...rapidReadings.get(cropKey(field)),
              independent:independent?.independent,independentAttempts:independent?.independentAttempts});
          }
        }
        const librariesFinished=now();

        if(modelLanes.length){
          step = now();
          job.message=modelProgress;
          job.verified=ovisCompleted;
          const modelResults=await Promise.allSettled(modelLanes.map(lane=>lane.drain()));
          const modelFailure=modelResults.find(result=>result.status==='rejected');
          if(modelFailure) throw verificationError??libraryResult?.error??modelFailure.reason;
          for(const reading of readings) reading.ovis=ovisReadings.get(cropKey(reading));
          if(profile){
            profile.ovisRead=readings.filter(reading=>reading.ovis?.state==='read').length;
            profile.ovisUnreadable=readings.filter(reading=>reading.ovis?.state==='unreadable').length;
            profile.ovisUnavailable=pending.length-profile.ovisRead-profile.ovisUnreadable;
            profile.ovisRequests=ovisRequests.length;
            profile.ovisTimeouts=ovisRequests.filter(request=>request.timedOut).length;
            profile.apiReadyWaitMs=ovisRequests.reduce((sum,request)=>sum+(request.readyWaitMs||0),0);
            profile.apiStartedBeforePageOcrFinished=ovisRequests.some(request=>request.start<ocrStarted+(profile.pageOcrWallMs||0));
            profile.ovisQueueMs=ovisRequests.reduce((sum,request)=>sum+request.queueMs,0);
            if(ovisRequests.length){
              profile.ovisFirstRequestAtMs=performance.timeOrigin+Math.min(...ovisRequests.map(request=>request.start));
              profile.ovisLastRequestAtMs=performance.timeOrigin+Math.max(...ovisRequests.map(request=>request.end));
            }
            profile.ovisReadingMs=ovisRequests.reduce((sum,{start,end})=>sum+end-start,0);
            profile.ovisOverlapMs=ovisRequests.reduce((sum,{start,end})=>sum+Math.max(0,Math.min(end,librariesFinished)-start),0);
            let inFlight=0;
            profile.ovisPeakInFlight=0;
            const edges=ovisRequests.flatMap(({start,end})=>[[start,1],[end,-1]])
              .sort(([first,firstDelta],[second,secondDelta])=>first-second||firstDelta-secondDelta);
            for(const [,delta] of edges) profile.ovisPeakInFlight=Math.max(profile.ovisPeakInFlight,inFlight+=delta);
            profile.ovisInferenceMs=ovisRequests.every(request=>Number.isFinite(request.inferenceMs))
              ? ovisRequests.reduce((sum,request)=>sum+request.inferenceMs,0):null;
          }
          record(profile, 'ovisWaitAfterLibrariesMs', step);
        }
        if(verificationError||libraryResult?.error) throw verificationError??libraryResult.error;
        readings.push(...acceptedPageReadings);
        for(const reading of readings){
          const initial=pageReadings.get(cropKey(reading));
          if(initial)job.pages.find(p=>p.number===reading.page).fields[reading.index].pageReadingEvidence=initial;
        }
        coordinator?.finish();
        if(coordinator)coordinator.diagnostics.comparison='running';
        step = now();
        applyVerification(job.pages,readings,{compareOvis:Boolean(twoReaders||coordinator||readWithModel),twoReaders,modelReaderName:readWithModel?.readerName||'AI reader',documentId:job.id});
        record(profile, 'cropReconciliationMs', step);
        if(coordinator)coordinator.diagnostics.comparison='completed';

      }

      if(verificationStarted!==undefined)record(profile, 'cropVerificationWallMs', verificationStarted);
      timed('fieldVerificationMs');
      job.timings.fieldVerificationMs=verificationWallStarted===undefined?0:Date.now()-verificationWallStarted;
      step = now();

      if(coordinator){coordinator.diagnostics.phase='checkboxes';coordinator.diagnostics.checkboxes='running';}
      job.processingPhase='finalizing';
      const checkRequests=job.pages.flatMap(p=>(p.checkboxRequests||[]).map(r=>({...r,page:p.number})));

      if(checkRequests.length){

        job.message='Checking crosses and blank checkbox interiors…';
        failureStage='checkboxes';

        const input=path.join(job.dir,'checkbox-input.json'),output=path.join(job.dir,'checkbox-output.json');

        await fs.writeFile(input,JSON.stringify(checkRequests));

        await runJob(python,[path.join(ocrDir,'read_checkboxes.py'),job.dir,input,output],{timeout:60000,windowsHide:true});

        applyCheckboxes(job.pages,JSON.parse(await fs.readFile(output,'utf8')));

      }

      record(profile, 'checkboxMs', step);
      if(coordinator){coordinator.diagnostics.checkboxes='completed';coordinator.diagnostics.phase='verification';coordinator.diagnostics.verification='running';}
      timed('checkboxMs');job.timings.totalMs=Date.now()-began;

      step = now();
      failureStage='validation';
      signal.throwIfAborted();job.message='Running automatic verification…';verifyDocument(job);
      if(coordinator){coordinator.diagnostics.verification='completed';if(unmappedFailure)throw Error('A failed page could not be mapped safely');coordinator.diagnostics.phase='saving';}
      job.status = 'complete'; job.message='All pages processed';
      record(profile, 'finalValidationMs', step);

    } catch(e) {

      if(stopping){job.status='queued';job.message='Processing interrupted; resumes after restart.';}
      else if(job.cancelled){job.status='cancelled';job.message='Processing cancelled';}

      else {

      job.status='error';

      const failure=processingFailure(e,{documentId:job.id,stage:failureStage,elapsedMs:Date.now()-began});
      job.message=failure.message;
      console.error('Document processing failed:',JSON.stringify(failure.diagnostic));

      }

    } finally {
      for(const turn of [...stageTurns])endTurn(turn);
      if(cropWorkerStarting&&!fieldWorker)fieldWorker=await cropWorkerStarting.catch(()=>null);
      await fieldWorker?.terminate().catch(()=>{});

      if (signal.aborted || job.status === 'error') await releaseEngine(slot);
      if (!job.cancelled) {
        job.persisting = true;
        if(coordinator)coordinator.diagnostics.persistence='running';
        try {
          const actorLookup = now();
          const actor = (await pool.query('SELECT id,username,role FROM users WHERE id=$1', [job.ownerId])).rows[0];
          record(profile, 'persistenceActorLookupMs', actorLookup);
          const action = {complete:'document_processed',queued:'document_interrupted',error:'document_failed'}[job.status];
          await store.save(job, actor, action, {status:job.status}, {}, job.status === 'complete', profile);
          if(coordinator){coordinator.diagnostics.persistence='completed';coordinator.diagnostics.phase=job.status==='complete'?'complete':'failed';}
          if (profile && job.status === 'complete') profile.assetsReadyAtMs = Date.now();
        } catch (error) {
          console.error('Persistence failed:',JSON.stringify(processingFailure(error,{documentId:job.id,stage:'persistence',elapsedMs:Date.now()-began}).diagnostic));
          if(coordinator){
            coordinator.diagnostics.persistence='failed';coordinator.diagnostics.phase='persistence_failed';
            job.status='processing';job.message='Saving results was interrupted; processing will resume.';
          }
          // Recovery reads the durable row and retries work whose save did not commit.
          slot.retryLater = true;
        } finally {
          job.persisting = false;
        }
      }
      record(profile, 'activeProcessingThroughCommitMs', processingBegan);
    }
}

async function releaseEngine(slot) {
  const worker = slot.worker;
  slot.worker = null;
  const pools=Object.values(slot.pythonPools||{});slot.pythonPools=null;
  await Promise.allSettled(pools.map(pool=>pool.close()));
  if (worker) await worker.terminate().catch(() => {});
}

// Replicas have independent local worker APIs. Publish at most one snapshot
// per interval so another API replica can serve progress and edits.
function publishSharedProgress(job,slot){
  let pending,revision;
  async function tick(){
    const next=[job.previewRevision,job.pageProgress,job.completed,job.message].join('|');
    if(next===revision)return;
    const snapshot={...publicDocument(job),...publicProgress(job)};
    const saved=await pool.query(`UPDATE documents SET result=result || $2::jsonb
      WHERE id=$1 AND status='processing' RETURNING id`,[job.id,snapshot]);
    if(!saved.rowCount&&!job.persisting)slot.controller?.abort(new Error('Document no longer active'));
    revision=next;
  }
  const timer=setInterval(()=>{
    if(!pending&&job.status==='processing'&&!job.persisting){
      pending=tick().catch(()=>console.error('Shared progress unavailable')).finally(()=>{pending=null;});
    }
  },3000).unref();
  return async()=>{clearInterval(timer);await pending;};
}

async function runSlot(slot, candidate) {
  const started = now();
  const profile = profiling ? {
    id:candidate.id, assignedAtMs:Date.now(), coordinatorSetupMs,
    fieldProcesses, neuralThreadOverride: Number(pythonEnv.OCR_NEURAL_THREADS) || null,
    limitOpenCvThreads: pythonEnv.OCR_LIMIT_OPENCV_THREADS === '1',
  } : null;
  try {
    // Count before loading assets so an OOM during setup also consumes an attempt.
    const claim=await pool.query(`UPDATE documents SET
      status=CASE WHEN COALESCE((result->>'workerAttempts')::int,0)>=3 THEN 'error' ELSE 'processing' END,
      result=CASE WHEN COALESCE((result->>'workerAttempts')::int,0)>=3 THEN
        result || jsonb_build_object('status','error','message','Processing interrupted repeatedly. Review the document before retrying.')
        ELSE result || jsonb_build_object('workerAttempts',COALESCE((result->>'workerAttempts')::int,0)+1) END,
      updated_at=now() WHERE id=$1 AND owner_id=$2 AND status IN ('queued','processing') RETURNING status`,[candidate.id,candidate.owner_id]);
    if(claim.rows[0]?.status!=='processing')return;
    const job = await store.load(candidate.id, candidate.owner_id, profile);
    if (profile && job) profile.createdAtMs = job.created;
    if (!job || !['queued', 'processing'].includes(job.status) || slot.controller.signal.aborted) return;
    job.status = 'queued';
    job.pages = [];
    delete job.workerAttempts;
    delete job.partialResultsAvailable;
    slot.document = job;
    const stopPublishing=replica?publishSharedProgress(job,slot):null;
    try{await processDocument(slot, job, profile);}
    finally{if(stopPublishing)await stopPublishing();}
  } catch (error) {
    slot.retryLater = true;
    console.error('OCR job setup failed:',JSON.stringify(processingFailure(error,{documentId:candidate.id,stage:'setup'}).diagnostic));
  } finally {
    await fs.rm(path.join(runtime, candidate.id), {recursive:true, force:true, maxRetries:3, retryDelay:100})
      .catch(error => console.error('OCR scratch cleanup failed:', error.code || error.name));
    const retryLater = slot.retryLater;
    const outcome = retryLater ? 'retry' : slot.document?.status ?? 'unavailable';
    slot.document = null;
    if (profile) {
      record(profile, 'slotWallMs', started);
      profile.memoryAfterCleanup = process.memoryUsage();
      const line = 'OCR_PROFILE_JOB:' + JSON.stringify({...profile,outcome});
      try {
        if (profilingFile) await fs.appendFile(profilingFile,line+'\n');
        else console.info(line);
      } catch { /* A diagnostic sink failure cannot fail extraction. */ }
    }
    if(replica)await processLease.query('SELECT pg_advisory_unlock(4317012,hashtext($1))',[candidate.id]).catch(()=>process.exit(1));
    slot.running = null;
    slot.controller = null;
    slot.retryLater = false;
    if (!retryLater) void discover();
  }
}

async function discover() {
  if (stopping) return;
  if (scanning) {
    rescan = true;
    return;
  }
  scanning = true;
  try {
    do {
      rescan = false;
      if (slots.every(slot => slot.running)) break;
      const {rows} = await pool.query(
        "SELECT id,owner_id FROM documents WHERE status IN ('queued','processing') ORDER BY created_at,id"
      );
      if (stopping) return;
      const running = slots.filter(slot => slot.running).map(slot => slot.candidate);
      const reserved = new Set(running.map(candidate => candidate.id));
      const owners = new Set([...rows, ...running].map(candidate => candidate.owner_id));
      for (const owner of lastServed.keys()) if (!owners.has(owner)) lastServed.delete(owner);
      const candidates = rows.filter(candidate => !reserved.has(candidate.id));
      const runningOwners = running.map(candidate => candidate.owner_id);
      for (const slot of slots) {
        if (slot.running || !candidates.length) continue;
        let candidate;
        while(candidates.length&&!stopping){
          const next=nextDocument(candidates,runningOwners,lastServed);
          candidates.splice(candidates.indexOf(next),1);
          if(!replica||(await processLease.query('SELECT pg_try_advisory_lock(4317012,hashtext($1)) AS ok',[next.id])).rows[0].ok){
            candidate=next;break;
          }
        }
        if(!candidate||stopping)break;
        runningOwners.push(candidate.owner_id);
        lastServed.set(candidate.owner_id, ++dispatchOrder);
        slot.candidate = candidate;
        slot.controller = new AbortController();
        slot.running = runSlot(slot, candidate);
      }
    } while (rescan);
  } catch (error) {
    console.error('Worker discovery failed; retrying:', error.code || error.name);
  } finally {
    scanning = false;
  }
}


// Private worker protocol. This listener never serves a browser or authenticates users.
const workerToken=process.env.OCR_WORKER_TOKEN;
if(!workerToken||workerToken.length<32)throw Error('OCR_WORKER_TOKEN must contain at least 32 characters.');
const workerPort=Number(process.env.OCR_WORKER_PORT||4319);
const authorized=req=>{const token=Buffer.from(req.headers['x-worker-token']||''),expected=Buffer.from(workerToken);return token.length===expected.length&&timingSafeEqual(token,expected);};
async function body(req){let size=0,chunks=[];for await(const chunk of req){size+=chunk.length;if(size>32*1024*1024)throw Error('Worker request too large');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString()||'{}');}
const manualAi=manualAiRuntime({pool,env:process.env,runtime,ocrDir,python,run,liveDocument:id=>{const job=slots.find(slot=>slot.candidate?.id===id)?.document;return job?publicDocument(job):null;}});
const server=http.createServer(async(req,res)=>{
 if(!authorized(req))return json(res,403,{error:'Private worker access only.'});
 try{
 const url=new URL(req.url,'http://127.0.0.1');
 if(url.pathname==='/healthz'){
   if(stopping||!await ovisReady(localOvisOrigin))return json(res,503,{status:'unavailable'});
   return json(res,200,{status:'ok'});
 }
 if(stopping)return json(res,503,{error:'Worker restarting.'});
 const preference = url.pathname.match(/^\/ocr-preferences\/([a-f0-9-]{36})$/);
 if (preference) {
  const userId = preference[1];
  if (req.method === 'GET') return json(res,200,await readerPreferences.get(userId));
  if (req.method === 'DELETE') return json(res,200,await readerPreferences.remove(userId));
  if (req.method === 'PATCH') {
   let settings;
   try {settings = await readerPreferences.update(userId, await body(req));}
   catch(error) {
    if(error instanceof ProviderConnectionError)return json(res,409,{error:error.message,code:error.code});
    throw error;
   }
   return settings ? json(res,200,settings) : json(res,409,{error:'Could not connect. Check the provider, API key, model access and account credits, then retry.'});
  }
 }
 const manual=url.pathname.match(/^\/manual-ai\/([a-f0-9-]{36})\/(options|connections|checks(?:\/[a-f0-9-]{36})?)$/);
 if(manual){
  const [,owner,action]=manual;
  try{
   if(action==='options'&&req.method==='GET')return json(res,200,await manualAi.options(owner));
   if(action==='connections'&&req.method==='DELETE')return json(res,200,await manualAi.disconnect(owner));
   if(action==='connections'&&req.method==='POST')return json(res,200,await manualAi.connect(owner,await body(req)));
   if(action==='checks'&&req.method==='POST')return json(res,202,await manualAi.submit(owner,await body(req)));
   if(action.startsWith('checks/')){
    const id=action.split('/')[1];
    if(req.method==='GET')return json(res,200,manualAi.get(owner,id));
    if(req.method==='DELETE')return json(res,200,manualAi.cancel(owner,id));
   }
   return json(res,405,{error:'Method not allowed.'});
  }catch(error){return json(res,error.status||500,{error:error.status?error.message:'AI check could not be started.'});}
 }
 if (url.pathname === '/jobs/ready-fields' && req.method === 'POST') {
  const {ownerId,ids}=await body(req);
  const pending=new Set(ids);
  const readyIds=[];
  for(const slot of slots){
   const job=slot.document;
   if(!slot.running||!job||job.ownerId!==ownerId||!pending.delete(job.id))continue;
   if(job.pages?.some(page=>page.fields?.some(field=>field.fieldReady===true)))readyIds.push(job.id);
  }
  if(replica&&pending.size){
   const remote=await pool.query("SELECT id FROM documents WHERE owner_id=$1 AND id=ANY($2::uuid[]) AND status='processing' AND (result->>'fieldsReady')::int>0",[ownerId,[...pending]]);
   readyIds.push(...remote.rows.map(row=>row.id));
  }
  return json(res,200,{readyIds});
 }
 if (url.pathname === '/jobs' && req.method === 'POST') {
  await body(req);
  void discover();
  return json(res, 202, {ok:true});
 }
 const match = url.pathname.match(/^\/jobs\/([a-f0-9-]{36})$/);
 if (match) {
  const slot = slots.find(item => item.running && item.candidate.id === match[1]);
  const job = slot?.document;
  if (req.method === 'GET') {
   if(!job&&replica){
     const remote=(await pool.query("SELECT result - 'workerAttempts' - 'readerCheckpoint' - 'fieldCorrections' AS doc FROM documents WHERE id=$1 AND status='processing'",[match[1]])).rows[0]?.doc;
     if(remote?.status==='processing'){
       const document=url.searchParams.get('progress')==='1'?publicProgress(remote):remote;
       return json(res,200,{active:true,document});
     }
   }
   if (!job || (['complete','error'].includes(job.status) && !job.persisting)) return json(res, 200, {active:false});
   const state = job.persisting ? {status:'processing',message:'Saving verified results…'} : {};
    const document=url.searchParams.get('progress')==='1'?publicProgress(job):publicDocument(job);
    const since=url.searchParams.get('since');
    const result=since&&job.status==='processing'&&document.pages?previewDelta(job,document,since):document;
    return json(res, 200, {active:true,document:{...result, ...state}});
  }
  if (req.method === 'DELETE') {
   if (job) job.cancelled = true;
   slot?.controller.abort(new Error('Processing cancelled'));
   return json(res, 200, {ok:true});
  }
 }
 if(url.pathname==='/verify'&&req.method==='POST'){const doc=await body(req);verifyDocument(doc);return json(res,200,doc);}
 if(url.pathname==='/export'&&req.method==='POST'){
  if(!await exportsQueue.acquire(res))return json(res,429,{error:'Export queue busy. Retry shortly.'});
  const id=randomUUID(),input=path.join(runtime,id+'.json'),output=path.join(runtime,id+'.xlsx');
  try{await fs.writeFile(input,JSON.stringify(await body(req)));await run(process.execPath,[path.join(root,'excel/build.mjs'),input,output],{timeout:120000,windowsHide:true,maxBuffer:1024*1024});const bytes=await fs.readFile(output);res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});res.end(bytes);}
  finally{exportsQueue.release();await fs.rm(input,{force:true});await fs.rm(output,{force:true});}return;
 }
 json(res,404,{error:'Worker operation not found.'});
 }catch(e){console.error('Worker operation failed:',e.code||e.name);if(!res.headersSent)json(res,500,{error:'Document worker could not complete the operation.'});}
});
server.requestTimeout=120000;server.headersTimeout=15000;
// PostgreSQL retains jobs while the coordinator is restarting or fully occupied.
await discover();
const discoveryTimer = setInterval(discover, 2000).unref();
const cleanupTimer = setInterval(async () => {
  try {
    if(retentionDays)await expireDocuments(pool,retentionDays);
    await pool.query("DELETE FROM sessions WHERE expires_at<now() OR last_seen_at<now()-interval '30 minutes'");
    await pool.query("DELETE FROM login_limits WHERE window_started<now()-interval '1 day'");
  } catch { console.error('Scheduled cleanup failed; will retry.'); }
}, 60000).unref();
server.listen(workerPort, '127.0.0.1', () => {
  if (profiling) coordinatorSetupMs = now() - workerStartup;
  console.log('Private OCR worker ready with %d document slots', concurrency);
});

async function stop() {
  if (stopping) return;
  stopping = true;
  const manualDrained=manualAi.close();
  clearInterval(discoveryTimer);
  clearInterval(cleanupTimer);
  setTimeout(() => process.exit(1), 90000).unref();
  const drained = new Promise(resolve => server.close(resolve));
  for (const slot of slots) slot.controller?.abort(new Error('Server shutting down'));
  await Promise.allSettled([...slots.map(slot => slot.running),manualDrained]);
  await Promise.allSettled(slots.map(releaseEngine));
  await drained;
  await fs.rm(runtime, {recursive:true, force:true});
  processLease.release();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT',stop);process.on('SIGTERM',stop);
