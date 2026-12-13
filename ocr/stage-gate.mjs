// Run one memory-heavy OCR stage at a time on small hosts (OCR_LOW_MEMORY=1).
// A lower priority number enters first; equal priorities enter in the order they asked.
// A waiting or cancelled stage never blocks the next.
export const STAGE={crop:0,tesseract:1,rapid:2};

export function lowMemoryEnabled(env=process.env){
  const value=env.OCR_LOW_MEMORY??'0';
  if(!['0','1'].includes(value))throw Error('OCR_LOW_MEMORY must be 0 or 1');
  return value==='1';
}

export function createStageGate(){
  const waiting=[];
  let busy=false,asked=0,scheduled=false;
  const admit=()=>{
    scheduled=false;
    if(busy||!waiting.length)return;
    let best=waiting[0];
    for(const entry of waiting)if(entry.priority<best.priority||(entry.priority===best.priority&&entry.asked<best.asked))best=entry;
    waiting.splice(waiting.indexOf(best),1);
    busy=true;best.state='running';best.start();
  };
  // Decide after the current step, so stages that ask together enter by priority.
  const schedule=()=>{if(!scheduled){scheduled=true;queueMicrotask(admit);}};
  // Reserve a place now; await `ready` before the stage starts; call `release` once it ends.
  function reserve(signal,priority=STAGE.tesseract){
    let start,refuse;
    const ready=new Promise((resolve,reject)=>{start=resolve;refuse=reject;});
    ready.catch(()=>{});
    const entry={priority,asked:asked++,start,state:'waiting'};
    const release=()=>{
      if(entry.state==='done')return;
      const running=entry.state==='running';
      entry.state='done';
      signal?.removeEventListener('abort',release);
      if(running)busy=false;
      else{
        waiting.splice(waiting.indexOf(entry),1);
        refuse(signal?.aborted?signal.reason:new Error('OCR stage was not started'));
      }
      schedule();
    };
    waiting.push(entry);
    // A cancelled document frees its place at once, even if its stage never started.
    if(signal?.aborted)release();else{signal?.addEventListener('abort',release,{once:true});schedule();}
    return {ready,release};
  }
  // Stages that wait with this priority or a more urgent one.
  reserve.waiting=(priority=Infinity)=>waiting.filter(entry=>entry.priority<=priority).length;
  return reserve;
}
