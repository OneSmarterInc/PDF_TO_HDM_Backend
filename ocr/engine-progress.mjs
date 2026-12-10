export function initialPageEngines() {
 return {rapidocr:{status:'waiting'},tesseract:{status:'waiting'}};
}

export async function trackPageEngine(engines, name, operation, {skip=false,signal}={}) {
 engines[name]={status:skip?'skipped':'running'};
 if(skip)return;
 try {
  const result=await operation();
  engines[name]={status:'complete'};
  return result;
 } catch(error) {
  engines[name]={status:signal?.aborted?'interrupted':'failed'};
  throw error;
 }
}
