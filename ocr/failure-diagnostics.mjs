// Never publish/log exception messages, stderr, command lines or document text.
const details = new WeakMap();
const stages = new Set(['setup','preferences','render','page_ocr','field_ocr','model','checkboxes','validation','persistence']);
export function traceStage(stage, operation, timeoutMs) {
  const started = performance.now();
  const promise = Promise.resolve().then(operation).catch(error => {
    if (error && typeof error === 'object' && !details.has(error)) {
      details.set(error, {stage, durationMs:Math.round(performance.now()-started), timeoutMs});
    }
    throw error;
  });
  return promise;
}

export function processingFailure(error, {documentId, stage='setup', elapsedMs=0}={}) {
  const info = details.get(error) || {};
  const failedStage = stages.has(info.stage || stage) ? (info.stage || stage) : 'setup';
  // Inspect private diagnostics only to classify; never return their contents.
  const text = `${error?.message || ''}\n${error?.stderr || ''}`;
  let reason = 'processing_error';
  if (failedStage === 'preferences' && error?.code === 'ocr_provider_required') reason='ocr_provider_required';
  else if (error?.code === 'ENOENT' || /ModuleNotFoundError|ImportError:|cannot open shared object file/.test(text)) reason='dependency_unavailable';
  else if (error?.code === 'EACCES' || error?.code === 'EPERM' || /PermissionError:/.test(text)) reason='permission_denied';
  else if (error?.code === 'ENOSPC' || /No space left on device/.test(text)) reason='storage_full';
  else if (/MemoryError|std::bad_alloc|out of memory|failed to allocate/i.test(text)) reason='memory_allocation_failed';
  else if (error?.name === 'TimeoutError' || (error?.killed && info.timeoutMs && info.durationMs >= info.timeoutMs)) reason='timeout';
  else if (error?.signal === 'SIGKILL') reason='process_killed'; // Not proof of an OOM kill.
  else if (failedStage === 'render' && /password|encrypt/i.test(text)) reason='password_protected';
  else if (failedStage === 'render' && /30 pages/.test(text)) reason='page_limit';

  const labels = {setup:'Preparing the document',preferences:'Loading AI settings',render:'Preparing PDF pages',page_ocr:'Reading the PDF text',field_ocr:'Checking extracted fields',model:'Reading fields with the AI model',checkboxes:'Reading checkboxes',validation:'Checking the results',persistence:'Saving the results'};
  let message = `${labels[failedStage]} failed. Please retry or contact your administrator.`;
  if (reason === 'ocr_provider_required') message='Connect an OCR API key or ask your administrator to configure a provider, then retry.';
  else if (reason === 'timeout') message = `${labels[failedStage]} took too long. Please retry or contact your administrator.`;
  else if (reason === 'password_protected') message='This PDF is password protected. Upload an unlocked copy.';
  else if (reason === 'page_limit') message='Please upload a PDF with 30 pages or fewer.';
  else if (['dependency_unavailable','permission_denied','storage_full','memory_allocation_failed','process_killed'].includes(reason)) message=`${labels[failedStage]} could not finish because of a server problem. Please contact your administrator.`;

  const diagnostic = {
    event:'document_processing_failed',
    documentId:/^[a-f0-9-]{36}$/i.test(documentId || '') ? documentId : undefined,
    stage:failedStage, reason,
    elapsedMs:Number.isFinite(elapsedMs) ? Math.max(0,Math.round(elapsedMs)) : 0,
    stageDurationMs:info.durationMs,
    timeoutMs:info.timeoutMs,
    exitCode:Number.isInteger(error?.code) ? error.code : undefined,
    systemCode:['ENOENT','EACCES','EPERM','ENOSPC','ENOMEM','ETIMEDOUT','ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(error?.code) ? error.code : undefined,
    signal:['SIGKILL','SIGTERM','SIGABRT','SIGSEGV'].includes(error?.signal) ? error.signal : undefined,
  };
  return {message, diagnostic};
}
