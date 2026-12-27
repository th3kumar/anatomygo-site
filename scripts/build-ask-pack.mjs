// Runs after the build, like build-seo.mjs, and reads the same live rows: writes dist/ask-pack.json, the tutor's
// knowledge pack (supabase/functions/_shared/ask/pack.ts). The `ask` edge function loads it from anatomygo.in once per
// warm worker. Everything in it is already public in llms-full.txt and the 3D explorer.
//
//   node scripts/build-ask-pack.mjs                       live rows → dist/ask-pack.json
//   node scripts/build-ask-pack.mjs --out /tmp/pack.json  somewhere else
//   node scripts/build-ask-pack.mjs --rows rows.json      from a saved read (offline, repeatable)
//   node scripts/build-ask-pack.mjs --save-rows rows.json also keep the live read
//
// Locally a failed read leaves the build as it is; with SEO_STRICT=1 (the deploy) it fails the build.
import {build} from 'esbuild';
import {mkdtempSync,rmSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';

const root=fileURLToPath(new URL('..',import.meta.url));
const arg=name=>{const i=process.argv.indexOf(name);return i>0?process.argv[i+1]:undefined;};
const out=arg('--out')??`${root}dist/ask-pack.json`,rowsFile=arg('--rows'),saveRows=arg('--save-rows');
const strict=process.env.SEO_STRICT==='1';

async function env(){
 let url=process.env.VITE_SUPABASE_URL,key=process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
 if(!url||!key)for(const f of ['playground/.env.local','playground/.env']){try{for(const line of (await readFile(root+f,'utf8')).split('\n')){const m=line.match(/^(VITE_SUPABASE_URL|VITE_SUPABASE_PUBLISHABLE_KEY)=(.*)$/);if(m&&m[1]==='VITE_SUPABASE_URL')url??=m[2].trim();if(m&&m[1]==='VITE_SUPABASE_PUBLISHABLE_KEY')key??=m[2].trim();}}catch{}}
 if(key?.startsWith('sb_secret_'))throw Error('Use only a publishable key');
 if(!url||!key)throw Error('No Supabase URL or publishable key');
 return {url,key};
}
async function rows(base,key,path){
 const all=[];for(let offset=0;;offset+=1000){const r=await fetch(`${base}/rest/v1/${path}&limit=1000&offset=${offset}`,{headers:{apikey:key}});if(!r.ok)throw Error(`${path.split('?')[0]}: HTTP ${r.status}`);const page=await r.json();all.push(...page);if(page.length<1000)return all;}
}
async function live(){
 const {url,key}=await env();
 const [pins,features]=await Promise.all([rows(url,key,'pg_proposals?select=landmark_id,mesh_id,shape&status=eq.community&order=id'),rows(url,key,'pg_landmarks?select=id,mesh_id,label,latin_name,description&archived=eq.false&order=id')]);
 return {read:new Date().toISOString(),pins,features};
}

/** pack.ts is TypeScript and imports the search code from app/: bundle it once for Node. */
async function loadBuilder(){
 const dir=mkdtempSync(join(tmpdir(),'ask-pack-'));
 try{
  await build({entryPoints:[`${root}supabase/functions/_shared/ask/pack.ts`],outfile:join(dir,'pack.mjs'),bundle:true,platform:'node',format:'esm',logLevel:'warning'});
  return await import(pathToFileURL(join(dir,'pack.mjs')).href);
 }finally{rmSync(dir,{recursive:true,force:true});}
}

let data;
try{data=rowsFile?JSON.parse(await readFile(rowsFile,'utf8')):await live();}
catch(e){
 if(strict)throw e;
 console.warn(`ask pack: skipped (${e.message})`);process.exit(0);
}
if(saveRows)await writeFile(saveRows,JSON.stringify(data));
const {buildPack,loadPack}=await loadBuilder();
const atlas=JSON.parse(await readFile(`${root}models/atlas.json`,'utf8'));
const pack=buildPack(atlas,data);
const loaded=loadPack(pack);// the function's own loader must accept it
if(loaded.pins.length<1000&&strict)throw Error(`ask pack: only ${loaded.pins.length} pins; refusing to publish a near-empty pack`);
const text=JSON.stringify(pack);
await mkdir(dirname(out),{recursive:true});
await writeFile(out,text);
const kb=n=>`${Math.round(n/1024)} KB`;
console.log(`ask pack: ${loaded.index.entries.length} structures, ${loaded.pins.length} pins (rows read ${data.read}) → ${out.replace(root,'')} ${kb(text.length)}, ${kb(gzipSync(text).length)} gzipped`);
