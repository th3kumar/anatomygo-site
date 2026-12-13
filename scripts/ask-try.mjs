// Ask the tutor a question from the terminal, through the real handler, retriever, prompt and parser, with an
// in-memory database. No deploy needed.
//
//   npm run ask:try -- "what does the supraspinatus do?"                 prints what the model would read (no key)
//   OPENROUTER_API_KEY=sk-or-… npm run ask:try -- "…" --model anthropic/claude-sonnet-5.5   (or a key in ~/.config/anatomygo/openrouter-key)
//   options: --pack /tmp/ask-pack.json (default dist/ask-pack.json) · --selected FJ1506 · --raw (show the model's own text)
//
// With a key it streams the answer: scene actions as they arrive, the words, citations, first-word time and cost.
import {build} from 'esbuild';
import {mkdtempSync,rmSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const args=process.argv.slice(2);
const opt=(name,fallback)=>{const i=args.indexOf(name);if(i<0)return fallback;const v=args[i+1];args.splice(i,2);return v;};
const packFile=opt('--pack',`${root}dist/ask-pack.json`),model=opt('--model','anthropic/claude-sonnet-5.5'),selected=opt('--selected',''),effort=opt('--effort','high');
const raw=args.includes('--raw');if(raw)args.splice(args.indexOf('--raw'),1);
const q=args.join(' ').trim();
if(!q){console.error('Usage: npm run ask:try -- "your question" [--model id] [--pack file] [--selected FJ1506] [--raw]');process.exit(2);}

const dir=mkdtempSync(join(tmpdir(),'ask-try-'));
let m;
try{
 await build({stdin:{contents:`export {handle} from './handler.ts';export {loadPack} from './pack.ts';export {openRouter} from './model.ts';export {retrieve} from './retrieve.ts';export {buildMessages,PROMPT_VERSION} from './prompt.ts';`,
  resolveDir:`${root}supabase/functions/_shared/ask`,loader:'ts'},outfile:join(dir,'m.mjs'),bundle:true,platform:'node',format:'esm',logLevel:'warning'});
 m=await import(pathToFileURL(join(dir,'m.mjs')).href);
}finally{rmSync(dir,{recursive:true,force:true});}

const pack=m.loadPack(JSON.parse(await readFile(packFile,'utf8')));
const scene={visible:[],selected:selected?selected.split(','):[],isolate:false,peeled:[],pin:null};
const found=m.retrieve(pack,{q,scene,history:[]});
const messages=m.buildMessages({q,scene,history:[]},found);
// The key: the environment, else a private file outside the repo (chmod 600), never a file in the repo.
const keyFile=`${process.env.HOME}/.config/anatomygo/openrouter-key`;
const key=process.env.OPENROUTER_API_KEY||(await readFile(keyFile,'utf8').catch(()=>'')).trim()||undefined;
const dim=s=>`\x1b[2m${s}\x1b[0m`,bold=s=>`\x1b[1m${s}\x1b[0m`;
console.log(dim(`retrieved via ${found.via}: ${found.names.join(', ')||'nothing'}${found.missing.length?` · missing: ${found.missing.join(', ')}`:''}${found.intent?` · cache key ${found.intent}`:''}`));
if(!key){
 console.log(bold('\n— SYSTEM (fixed, cached by the provider) —'));console.log(dim(`${messages[0].content.length} characters, ~${Math.round(messages[0].content.length/4)} tokens; prompt ${m.PROMPT_VERSION}`));
 console.log(bold('\n— USER (this question) —'));console.log(messages[1].content);
 console.log(dim(`\n~${Math.round(messages[1].content.length/4)} tokens. Set OPENROUTER_API_KEY to send it to ${model}.`));
 process.exit(0);
}

// Wrap the real model so --raw can show exactly what it wrote before our parser checked it.
const real=m.openRouter({apiKey:key});let rawText='';
const modelStream=async function*(req,signal){for await(const c of real(req,signal)){if(c.text)rawText+=c.text;yield c;}};
const deps={origins:['http://local'],hashSecret:'l'.repeat(32),evalToken:'local',
 config:async()=>({enabled:true,model,fallbacks:[],prompt_version:m.PROMPT_VERSION,max_out:effort==='none'?400:4000,effort,anon_per_day:1e6,signed_per_day:1e6,ip_per_day:1e6,daily_usd_cap:1000}),
 pack:async()=>pack,gate:async()=>({device:0,ip:0,minute:0,usd:0}),cacheGet:async()=>null,cachePut:async()=>{},model:modelStream,
 log:async row=>{deps.row=row;},waitUntil:p=>{deps.pending.push(p);},pending:[]};
const t0=Date.now();
const res=await m.handle(new Request('http://local/ask',{method:'POST',headers:{'content-type':'application/json','x-ask-eval':'local'},body:JSON.stringify({q,scene,history:[],device:'local-terminal',client:'cli/try'})}),deps);
if(!res.ok){console.error(res.status,await res.text());process.exit(1);}
const reader=res.body.getReader(),dec=new TextDecoder();let buf='',first=null,para=-1;
const label=a=>({show:`show ${a.ids?.length} mesh(es)`,isolate:`isolate ${a.ids?.length} mesh(es)`,peel:`peel ${a.ids?.length} mesh(es)`,only:`only ${a.systems?.join(', ')}`,ghost:`ghost ${a.on?'on':'off'}`,pins:`pins ${a.id} ${a.kinds?.join(',')}`,orbit:`orbit to ${a.pin}`,reset:'reset',quiz:`quiz ${a.ids?.length} mesh(es)`}[a.type]);
for(;;){
 const {value,done}=await reader.read();if(done)break;buf+=dec.decode(value,{stream:true});
 let cut;while((cut=buf.indexOf('\n\n'))>=0){
  const block=buf.slice(0,cut);buf=buf.slice(cut+2);
  const ev=block.match(/^event: (\w+)/)?.[1],data=JSON.parse(block.match(/^data: (.*)$/m)?.[1]??'null');
  if(ev==='action'){process.stdout.write(`\n${bold('▶ '+label(data))}`);}
  else if(ev==='text'){first??=Date.now()-t0;if(data.p!==para){process.stdout.write('\n\n');para=data.p;}process.stdout.write(data.delta);}
  else if(ev==='cite'){process.stdout.write(dim(` [${data.label}]`));}
  else if(ev==='stop'){process.stdout.write(`\n${bold('■ stop: '+data.kind)} ${data.text}`);}
  else if(ev==='error'){process.stdout.write(`\n${bold('✗ error: '+data.code)} ref ${data.ref}`);}
  else if(ev==='choose'){process.stdout.write(`\n${bold('? choose: '+data.options.map(o=>o.label).join(' | '))}`);}
  else if(ev==='terms'){process.stdout.write(`\n${dim('links: '+data.terms.map(t=>`${t.text}→${t.label}`).join(', '))}`);}
  else if(ev==='suggest'){process.stdout.write(`\n${dim('chips: '+data.chips.map(c=>`[${c.label}]`).join(' '))}`);}
  else if(ev==='done'){console.log(dim(`\n\n${data.ms} ms total · first word ${data.ttft??'-'} ms · ${data.in??'?'} in / ${data.out??'?'} out tokens · $${data.usd??'?'}`));}
 }
}
await Promise.all(deps.pending);
if(deps.row?.flags?.length)console.log(dim(`flags: ${deps.row.flags.join(', ')}`));
if(raw)console.log(bold('\n— what the model wrote —\n')+rawText);
