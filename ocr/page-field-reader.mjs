// Share one independently transcribed page across incremental field checks.
// Never send either OCR engine's answers to the API as hints.
export function createPageFieldReader({getPage,readPage,readCrop,localReading,agrees}){
  const pages=new Map();
  return async crop=>{
    let page=pages.get(crop.page);
    if(!page){
      const source=getPage(crop.page);
      const targets=source.fields.map((field,index)=>({id:'f'+index,group:field.group,label:field.label,
        box:field.bbox?[field.bbox.x0/source.width,field.bbox.y0/source.height,field.bbox.x1/source.width,field.bbox.y1/source.height]:[]}));
      const valid=targets.length>0&&targets.length<=256&&targets.every(({box})=>box.length===4&&box.every(n=>Number.isFinite(n)&&n>=0&&n<=1)&&box[0]<box[2]&&box[1]<box[3]);
      page={targets,promise:valid?Promise.resolve().then(()=>readPage(crop.page,targets)):null};
      pages.set(crop.page,page);
    }
    if(!page.promise)return readCrop(crop);
    const target=page.targets[crop.index];
    const field=getPage(crop.page).fields[crop.index];
    const results=await page.promise;
    // Later coverage checks can discover fields missing from the first map.
    // Those require their own crop; never reuse another field's result.
    const mapped=target&&target.group===field.group&&target.label===field.label;
    const model=mapped?results?.[target.id]:undefined;
    // An unavailable provider must not trigger a page-sized retry storm.
    if(model?.state==='unavailable')return {...model,source:'page'};
    if(model?.state==='read'){
      const reading=await localReading(crop);
      if(agrees(field,reading,model))return {...model,source:'page'};
    }
    const result=await readCrop(crop);
    return model?{...result,previousAttempts:[{...model,source:'page'},...(result.previousAttempts||[])]}:result;
  };
}
