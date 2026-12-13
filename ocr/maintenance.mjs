import fs from 'node:fs/promises';
import path from 'node:path';

const runDirectory=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// Caller holds the database lease. Never traverse a sibling replica or a symlink.
export async function cleanScratch(runtime,replica){
  const base=path.dirname(runtime);
  const roots=replica?[base]:[base,path.dirname(base)];
  for(const root of roots){
    for(const entry of await fs.readdir(root,{withFileTypes:true})){
      if(!entry.isDirectory()||!runDirectory.test(entry.name))continue;
      const stale=path.join(root,entry.name);
      if(stale===runtime)continue;
      await fs.rm(stale,{recursive:true,force:true,maxRetries:2})
        .catch(error=>console.warn('Old OCR scratch cleanup failed',error.code));
    }
  }
}

// The asset cascade, document removal and audit record commit or roll back together.
export async function expireDocuments(pool,days){
  if(!Number.isSafeInteger(days)||days<1)throw Error('Invalid retention period');
  return pool.query(`WITH expired AS (
    DELETE FROM documents WHERE id IN (
      SELECT id FROM documents WHERE status IN ('complete','error','cancelled')
      AND updated_at < now()-$1::int*interval '1 day'
      ORDER BY updated_at,id LIMIT 50 FOR UPDATE SKIP LOCKED
    ) RETURNING id,status
  )
  INSERT INTO audit_logs(action,module,record_id,metadata)
  SELECT 'document_expired','documents',id::text,
    jsonb_build_object('status',status,'reason','retention','days',$1::int)
  FROM expired`,[days]);
}
