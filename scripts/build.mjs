import fs from 'node:fs/promises';import path from 'node:path';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';
// Allowlist packaging: never include credentials, uploads, review caches, DB files or test fixtures.
const root=await fs.realpath(process.cwd());
const args=process.argv.slice(2);
const releaseOption='--release-dir=';
if(args.length>1||args.some(arg=>!arg.startsWith(releaseOption)||arg===releaseOption)){
 throw Error('Usage: node scripts/build.mjs [--release-dir=<new directory inside the repository>]');
}
const freshRelease=args.length===1;
const destination=path.resolve(root,freshRelease?args[0].slice(releaseOption.length):'dist');
const parent=await fs.realpath(path.dirname(destination));
function withinRoot(directory){
 const relative=path.relative(root,directory);
 return relative!==''&&!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);
}
if(!withinRoot(destination)||(parent!==root&&!withinRoot(parent)))throw Error('Build destination must stay inside the repository.');
if(freshRelease){
 // Refuse to reuse a release folder that could contain old runtime files.
 const sourceFolders=new Set(['.git','backend','db','docs','excel','frontend','models','ocr','public','scripts']);
 const topLevel=directory=>path.relative(root,directory).split(path.sep)[0].toLowerCase();
 if(sourceFolders.has(topLevel(destination))||sourceFolders.has(topLevel(parent))){
  throw Error('Place a release outside the source folders, for example in a new directory under tmp.');
 }
 await fs.mkdir(destination);
}
if(!freshRelease)await fs.mkdir(destination,{recursive:true});
const files=['server.mjs','run_portal.py','manage.py','security.mjs','deployment-config.mjs',
 'package.json','package-lock.json','requirements.txt','.env.example',
 'excel/build.mjs','excel/data.mjs',
 'scripts/migrate.mjs','scripts/bootstrap-admin.mjs'];
async function collect(dir){for(const e of await fs.readdir(dir,{withFileTypes:true})){if(['__pycache__','node_modules'].includes(e.name)||e.isSymbolicLink())continue;const p=dir+'/'+e.name;if(e.isDirectory())await collect(p);else files.push(p);}}
for(const dir of ['db','backend','ocr'])await collect(dir);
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
console.log(freshRelease
 ? `Fresh release built with ${files.length+1} allowlisted files and a checksum manifest.`
 : `Local build updated with ${files.length+1} allowlisted files. Use --release-dir for a fresh release package.`);
