// Limit concurrent workbook generation without buffering a second workbook.
export function createExportQueue(limit=8,waitMs=20000){
  const waiting=[];
  let active=false;
  function acquire(response){
    if(response.destroyed)return Promise.resolve(false);
    if(!active){active=true;return Promise.resolve(true);}
    if(waiting.length>=limit)return Promise.resolve(false);
    return new Promise(resolve=>{
      function finish(ok){
        clearTimeout(timer);
        response.off('close',cancel);
        resolve(ok);
      }
      function cancel(){
        const index=waiting.indexOf(start);
        if(index>=0)waiting.splice(index,1);
        finish(false);
      }
      const start=()=>finish(true);
      const timer=setTimeout(cancel,waitMs);
      waiting.push(start);
      response.once('close',cancel);
    });
  }
  function release(){
    if(waiting.length)waiting.shift()();
    else active=false;
  }
  return {acquire,release};
}
