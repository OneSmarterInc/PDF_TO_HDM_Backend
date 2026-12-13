import {createHash,randomUUID} from 'node:crypto';

// Store fingerprints only, never copies of claim values. Old cursors get a full snapshot.
const cursors=new WeakMap();
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('base64');
export function previewDelta(job,doc,since){
  // Each reader advances its own cursor. Bound abandoned tabs per live job.
  const readers=cursors.get(job)??new Map();
  const old=readers.get(since);
  readers.delete(since);
  const pages=doc.pages.map(({fields,...meta})=>({meta:hash(meta),fields:fields.map(hash)}));
  const cursor=randomUUID();
  readers.set(cursor,pages);
  if(readers.size>4)readers.delete(readers.keys().next().value);
  cursors.set(job,readers);
  if(!old)return {...doc,cursor};
  const {pages:source,...state}=doc;
  const updates=source.map(({fields,...meta},pi)=>{
    const base=old[pi],next=pages[pi];
    const changed=[];
    fields.forEach((field,i)=>{if(next.fields[i]!==base?.fields[i])changed.push([i,field]);});
    return {meta:next.meta===base?.meta?null:meta,count:fields.length,changed};
  });
  return {...state,cursor,baseCursor:since,updates};
}
