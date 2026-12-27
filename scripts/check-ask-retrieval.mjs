// Scores the tutor's retriever on evals/ask/retrieval.json against a real knowledge pack: for each question, did it
// find the right structures (and S1), the pins asked for, the cache key, and the source (question, scene, history)?
// It prints every miss and a total, and fails when the pass rate drops under --min (default 0.9).
//
//   node scripts/build-ask-pack.mjs --out /tmp/ask-pack.json     (or use dist/ask-pack.json after a build)
//   node scripts/check-ask-retrieval.mjs --pack /tmp/ask-pack.json [--cases evals/ask/retrieval.json] [--verbose]
import {build} from 'esbuild';
import {mkdtempSync,rmSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const arg=(name,fallback)=>{const i=process.argv.indexOf(name);return i>0?process.argv[i+1]:fallback;};
const packFile=arg('--pack',`${root}dist/ask-pack.json`),casesFile=arg('--cases',`${root}evals/ask/retrieval.json`),min=Number(arg('--min','0.9'));
const verbose=process.argv.includes('--verbose');

const dir=mkdtempSync(join(tmpdir(),'ask-retrieval-'));
let mod;
try{
 await build({stdin:{contents:`export {loadPack} from './pack.ts';export {retrieve} from './retrieve.ts';`,resolveDir:`${root}supabase/functions/_shared/ask`,loader:'ts'},
  outfile:join(dir,'r.mjs'),bundle:true,platform:'node',format:'esm',logLevel:'warning'});
 mod=await import(pathToFileURL(join(dir,'r.mjs')).href);
}finally{rmSync(dir,{recursive:true,force:true});}

const pack=mod.loadPack(JSON.parse(await readFile(packFile,'utf8')));
const {cases}=JSON.parse(await readFile(casesFile,'utf8'));
const lower=s=>s.toLowerCase();
let passed=0;const times=[];
for(const c of cases){
 const scene={visible:[],selected:[],isolate:false,peeled:[],pin:null,...c.scene};
 const history=(c.history??[]).map(q=>({q,a:''}));
 const t=performance.now();const r=mod.retrieve(pack,{q:c.q,scene,history});times.push(performance.now()-t);
 const names=r.names.map(lower),labels=r.evidence.pins.map(p=>lower(p.label)),problems=[];
 if(c.first&&names[0]!==c.first)problems.push(`S1 is "${names[0]??'-'}", want "${c.first}"`);
 for(const s of c.structures??[])if(!names.includes(s))problems.push(`no "${s}"`);
 for(const p of c.pins??[])if(!labels.some(l=>l.includes(lower(p))))problems.push(`no pin "${p}"`);
 if('intent' in c&&r.intent!==c.intent)problems.push(`intent ${JSON.stringify(r.intent)}, want ${JSON.stringify(c.intent)}`);
 if(c.via&&r.via!==c.via)problems.push(`via ${r.via}, want ${c.via}`);
 if(c.side&&!r.evidence.structures[0]?.label.includes(`(${c.side})`))problems.push(`side: ${r.evidence.structures[0]?.label}`);
 for(const m of c.missing??[])if(!r.missing.some(w=>w.split(' ').some(x=>x.startsWith(m))))problems.push(`"${m}" not reported missing (${r.missing.join(' ')})`);
 if(r.evidence.structures.length>4||r.evidence.pins.length>12)problems.push('evidence over the limits');
 if(!problems.length)passed++;
 if(problems.length||verbose)console.log(`${problems.length?'✗':'✓'} ${c.q}\n    ${r.evidence.structures.map(s=>`${s.handle} ${s.label}`).join(' · ')||'(nothing)'}${problems.length?`\n    ${problems.join('; ')}`:''}`);
}
times.sort((a,b)=>a-b);
const rate=passed/cases.length;
console.log(`\nretrieval: ${passed}/${cases.length} pass (${Math.round(rate*100)}%), median ${times[times.length>>1].toFixed(1)} ms, slowest ${times[times.length-1].toFixed(1)} ms; pack built ${pack.built}, pins read ${pack.read}`);
if(rate<min)process.exitCode=1;
