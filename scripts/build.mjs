import fs from 'node:fs/promises';import path from 'node:path';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';
// Allowlist packaging: never include credentials, uploads, review caches, DB files or test fixtures.
const root=process.cwd(),destination=path.resolve(root,'dist');if(path.basename(destination)!=='dist'||path.dirname(destination)!==root)throw Error('Invalid build destination');
execFileSync(process.execPath,['node_modules/vite/bin/vite.js','build','--config','frontend/vite.config.mjs'],{stdio:'inherit'});
await fs.mkdir(destination,{recursive:true});
const files=['server.mjs','run_portal.py','manage.py','security.mjs','deployment-config.mjs',
 'package.json','package-lock.json','requirements.txt','.env.example',
 'excel/build.mjs','excel/data.mjs',
 'scripts/migrate.mjs','scripts/bootstrap-admin.mjs'];
async function collect(dir){for(const e of await fs.readdir(dir,{withFileTypes:true})){if(['__pycache__','node_modules'].includes(e.name)||e.isSymbolicLink())continue;const p=dir+'/'+e.name;if(e.isDirectory())await collect(p);else files.push(p);}}
for(const dir of ['public','db','backend','ocr','frontend/dist'])await collect(dir);
files.push('docs/TESSDATA_LICENSE.txt','docs/THIRD_PARTY_NOTICES.md');
const retained = new Set([...files, 'models/eng.traineddata']);
const previousManifest = await fs.readFile(path.join(destination,'build-manifest.json'),'utf8').catch(error=>{
 if(error.code!=='ENOENT')throw error;
 return null;
});
if(previousManifest){
 for(const name of Object.keys(JSON.parse(previousManifest).files)){
  const target=path.resolve(destination,name);
  if(!retained.has(name)&&target.startsWith(destination+path.sep)) await fs.rm(target,{force:true});
 }
}
for(const name of files){if(/\.(mjs|js)$/.test(name))execFileSync(process.execPath,['--check',name],{stdio:'pipe'});await fs.mkdir(path.dirname(path.join(destination,name)),{recursive:true});await fs.copyFile(name,path.join(destination,name));}
await fs.mkdir(path.join(destination,'models'),{recursive:true});await fs.copyFile('models/eng.traineddata',path.join(destination,'models/eng.traineddata'));
const manifest={builtAt:new Date().toISOString(),files:{}};for(const name of [...files,'models/eng.traineddata'])manifest.files[name]=createHash('sha256').update(await fs.readFile(path.join(destination,name))).digest('hex');await fs.writeFile(path.join(destination,'build-manifest.json'),JSON.stringify(manifest,null,2));
console.log(`Production package built: ${files.length+1} files; syntax checked; private data excluded.`);
