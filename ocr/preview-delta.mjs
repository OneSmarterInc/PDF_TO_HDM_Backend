import {createHash,randomUUID} from 'node:crypto';

// Store fingerprints only, never copies of claim values. Old cursors get a full snapshot.
const cursors=new WeakMap();
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('base64');
export function previewDelta(job,doc,since){
  const old=cursors.get(job);
  const pages=doc.pages.map(({fields,...meta})=>({meta:hash(meta),fields:fields.map(hash)}));
  const cursor=randomUUID();
  cursors.set(job,{cursor,pages});
  if(!old||old.cursor!==since)return {...doc,cursor};
  const {pages:source,...state}=doc;
  const updates=source.map(({fields,...meta},pi)=>{
    const base=old.pages[pi],next=pages[pi];
    const changed=[];
    fields.forEach((field,i)=>{if(next.fields[i]!==base?.fields[i])changed.push([i,field]);});
    return {meta:next.meta===base?.meta?null:meta,count:fields.length,changed};
  });
  return {...state,cursor,baseCursor:since,updates};
}
