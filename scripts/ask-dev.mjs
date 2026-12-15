// A local Ask server for building the panel: the real handler, retriever, prompt and parser, with an in-memory
// database (quota, burst limit, answer cache) instead of Supabase. No deploy, nothing written anywhere.
//
//   npm run ask:dev                          real answers (OPENROUTER_API_KEY, or ~/.config/anatomygo/openrouter-key)
//   npm run ask:dev -- --fake                no key, no cost: a scripted answer built from the evidence
//   options: --port 8788 · --pack /tmp/ask-pack.json (default dist/ask-pack.json) · --limit 10 (a day signed out)
//            --signed 30 (a day signed in; add ?ask_user=1 to the page to be "signed in" here, no Google needed)
//            --model anthropic/claude-haiku-5.5
// Then: VITE_ASK_URL=/ask-dev/ask npm run dev (the dev server proxies /ask-dev here), and open http://127.0.0.1:3016/?ask=1
//
// To see every state from the designs, add ?ask_fail=<state> to the PAGE address (the panel forwards it here):
//   offline (the page pretends to be offline) · server (500 with a ref) · slow (first word after 12 s) · busy (429, 20 s)
//   quota (429, daily) · off (Ask paused) · midway (error after a few words) · low (3 questions left)
import {build} from 'esbuild';
import {mkdtempSync,rmSync} from 'node:fs';
import {appendFile,readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const args=process.argv.slice(2);
const opt=(name,fallback)=>{const i=args.indexOf(name);return i<0?fallback:args[i+1];};
const port=Number(opt('--port','8788')),packFile=opt('--pack',`${root}dist/ask-pack.json`),limit=Number(opt('--limit','10')),signedLimit=Number(opt('--signed','30')),model=opt('--model','anthropic/claude-haiku-5.5');
const fake=args.includes('--fake');
// Every turn in full (question, scene, evidence, actions, answer, flags), one JSON line each, for reviewing real tries.
const dataDir=`${process.env.HOME}/anatomygo-research/ask-tutor-2026-12-06/data`;
const turnsFile=opt('--turns',`${dataDir}/dev-turns.jsonl`);

const dir=mkdtempSync(join(tmpdir(),'ask-dev-'));
let m;
try{
 await build({stdin:{contents:`export {handle} from './handler.ts';export {loadPack} from './pack.ts';export {openRouter} from './model.ts';export {retrieve} from './retrieve.ts';export {lookupWith} from './lookup.ts';export {PROMPT_VERSION} from './prompt.ts';`,
  resolveDir:`${root}supabase/functions/_shared/ask`,loader:'ts'},outfile:join(dir,'m.mjs'),bundle:true,platform:'node',format:'esm',logLevel:'warning'});
 m=await import(pathToFileURL(join(dir,'m.mjs')).href);
}finally{rmSync(dir,{recursive:true,force:true});}

// No dist/ask-pack.json yet (npm run build makes it): fall back to the copy kept with the research notes.
const kept=`${process.env.HOME}/anatomygo-research/ask-tutor-2026-12-06/data/ask-pack-2026-12-10.json`;
const packText=await readFile(packFile,'utf8').catch(()=>readFile(kept,'utf8'));
const pack=m.loadPack(JSON.parse(packText));
const keyFile=`${process.env.HOME}/.config/anatomygo/openrouter-key`;
const key=fake?'':process.env.OPENROUTER_API_KEY||(await readFile(keyFile,'utf8').catch(()=>'')).trim();
if(!fake&&!key){console.error(`No OpenRouter key (OPENROUTER_API_KEY or ${keyFile}). Use --fake for scripted answers.`);process.exit(2);}

/** No key: an answer in the line protocol from the evidence the handler built (the last user message). */
const scripted=async function*(req){
 const user=req.messages.at(-1).content;
 const s=[...user.matchAll(/^(S\d) ([^·\n]+)/gm)].map(x=>({h:x[1],label:x[2].trim()}));
 const p=[...user.matchAll(/^(P\d+) \[(\w+)\] on (S\d) · ([^\n—]+)/gm)].map(x=>({h:x[1],kind:x[2],on:x[3],label:x[4].trim()}));
 const q=(user.match(/^QUESTION: (.*)$/m)?.[1]??'').toLowerCase();
 let out='@cat anatomy\n';
 if(!s.length)out+='Which structure do you mean? Tap one on the model, or search for it by name.';
 else if(/under|beneath|deeper/.test(q))out+=`@show ${s[0].h}\n@peel ${s[0].h}\nUnder ${s[0].label.toLowerCase()} you can now see what lay beneath it.`;
 else{
  const ins=p.find(x=>x.kind==='insertion'&&x.on===s[0].h),org=p.find(x=>x.kind==='origin'&&x.on===s[0].h);
  out+=`@isolate ${s[0].h}\n`;
  if(/insert/.test(q)&&ins)out+=`@orbit ${ins.h}\nIt inserts here: ${ins.label.replace(/^Insertion: /,'')}. [${ins.h}]`;
  else{if(ins||org)out+=`@pins ${s[0].h} origin,insertion\n`;out+=`This is ${s[0].label.toLowerCase()}, shown on its own.${org?` It starts at the ${org.label.replace(/^Origin: /,'')}. [${org.h}]`:''}${ins?` It ends at the ${ins.label.replace(/^Insertion: /,'')}, near the humerus. [${ins.h}]`:''}`;}
 }
 yield {model:'fake/scripted'};
 for(const w of out.match(/[\s\S]{1,6}/g)){await new Promise(r=>setTimeout(r,18));yield {text:w};}
 yield {usage:{in:0,cached:0,out:0,usd:0}};
};

// The in-memory "database": turns per device (for the daily limit and the minute), the answer cache, the log.
const turns=[],cache=new Map(),lastScene=new Map();
let nextTurn=null;
const deps={turnId:()=>{const id=crypto.randomUUID();if(nextTurn){lastScene.set(id,nextTurn);nextTurn=null;}return id;},origins:['http://127.0.0.1:3016','http://localhost:3016'],hashSecret:'d'.repeat(32),evalToken:'',
 config:async()=>({enabled:true,model:fake?'fake/scripted':model,fallbacks:[],prompt_version:m.PROMPT_VERSION,max_out:fake||!/sonnet/.test(model)?400:4000,effort:/sonnet/.test(model)?'high':'none',anon_per_day:limit,signed_per_day:signedLimit,ip_per_day:10000,daily_usd_cap:1}),
 userOf:async token=>token==='dev-user'?'dev-account-0001':null,
 events:async rows=>{await appendFile(`${dataDir}/dev-events.jsonl`,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');console.log(`         events ${rows.map(r=>r.kind+(r.ms!=null?`(${Math.round(r.ms/1000)}s)`:'')).join(' ')}`);},
 feedback:async row=>{await appendFile(`${dataDir}/dev-feedback.jsonl`,JSON.stringify({at:new Date().toISOString(),...row})+'\n');console.log(`         feedback ${row.kind} ${row.rating??''} ${JSON.stringify(row.text??'')}`);},
 pack:async()=>pack,
 gate:async(device,ip,user)=>{const now=Date.now(),day=Math.floor(now/86_400_000)*86_400_000,mine=turns.filter(t=>t.device===device);
  return {device:mine.filter(t=>t.answered&&!t.signed&&t.at>=day).length,user:user?turns.filter(t=>t.user===user&&t.answered&&t.at>=day).length:0,ip:0,minute:mine.filter(t=>now-t.at<60_000).length,minute_asked:mine.filter(t=>now-t.at<60_000&&!t.fast).length,usd:0};},
 cacheGet:async k=>cache.get(k)??null,cachePut:async(k,v)=>{cache.set(k,v);},
 model:fake?scripted:m.openRouter({apiKey:key}),
 // The second look (a small model names a part asked about in another language): real answers only.
 lookup:fake?undefined:m.lookupWith(m.openRouter({apiKey:key})),
 log:async r=>{appendFile(turnsFile,JSON.stringify({at:new Date().toISOString(),...r,device:undefined,ip:undefined,scene:lastScene.get(r.id)})+'\n').catch(()=>{});lastScene.delete(r.id);turns.push({device:r.device,user:r.user_key,signed:r.signed,at:Date.now(),answered:r.route==='llm'||r.route==='cache',fast:r.route==='fast'});
  console.log(`${new Date().toISOString().slice(11,19)} ${r.route.padEnd(5)} ${r.signed?'signed ':''} ${String(r.total_ms).padStart(5)} ms ${r.usd!=null?`$${r.usd.toFixed(5)} `:''}${JSON.stringify(r.question).slice(0,70)}${r.flags.length?`  flags: ${r.flags.join(',')}`:''}`);},
 waitUntil:p=>{p.catch(e=>console.error(e));}};

const cors={'access-control-allow-origin':'http://127.0.0.1:3016','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'content-type, apikey, authorization, x-client-info, x-ask-fail','vary':'Origin'};
const fixedJson=(res,status,body)=>{res.writeHead(status,{...cors,'content-type':'application/json'});res.end(JSON.stringify(body));};
const sse=(res,events,gapMs=0,delayMs=0)=>{res.writeHead(200,{...cors,'content-type':'text/event-stream'});let i=0;
 const next=()=>{if(i>=events.length)return res.end();const [e,d]=events[i++];res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);setTimeout(next,gapMs);};setTimeout(next,delayMs);};

createServer(async(req,res)=>{
 // Error previews apply to questions only, never to events or feedback.
 const side=/\/(events|feedback)$/.test(req.url??''),fail=side?undefined:req.headers['x-ask-fail'];
 if(req.method==='OPTIONS'){res.writeHead(204,cors);return res.end();}
 if(fail==='off')return req.url.endsWith('/ping')?fixedJson(res,200,{on:false}):fixedJson(res,503,{code:'off',message:'The tutor is switched off.'});
 if(req.method==='POST'&&fail==='server')return fixedJson(res,500,{code:'unavailable',message:'Something went wrong.',ref:'7F2K-91'});
 if(req.method==='POST'&&fail==='busy')return fixedJson(res,429,{code:'busy',message:'Lots of questions in a short time.',retryAfter:20});
 if(req.method==='POST'&&fail==='quota')return fixedJson(res,429,{code:'quota',message:'You’ve used today’s questions.',resetAt:new Date(Math.floor(Date.now()/86_400_000+1)*86_400_000).toISOString()});
 if(req.method==='POST'&&fail==='midway')return sse(res,[['meta',{turn:'dev',ref:'DEV0-01',route:'llm',prompt:'dev',model:'dev',left:9}],['text',{p:0,delta:'Into the humerus, on the '}],['error',{code:'provider_down',keepScene:true,ref:'DEV0-01'}],['done',{ms:900,ttft:400,in:null,out:null,usd:null}]],300);
 const body=req.method==='POST'?await new Promise(r=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>r(b));}):undefined;
 if(body&&!side){try{const b=JSON.parse(body);nextTurn={scene:b.scene,history:b.history?.length??0};}catch{}}
 const headers=new Headers(Object.entries(req.headers).filter(([,v])=>typeof v==='string'));
 if(!headers.get('origin'))headers.set('origin','http://127.0.0.1:3016');
 const wreq=new Request(`http://127.0.0.1:${port}${req.url}`,{method:req.method,headers,body});
 const go=async()=>{
  const r=await m.handle(wreq,deps);
  const h=Object.fromEntries(r.headers);
  // The page shows "3 questions left" from meta.left: ?ask_fail=low pretends the day is nearly used.
  if(fail==='low'&&r.headers.get('content-type')?.startsWith('text/event-stream')){const t=(await r.text()).replace(/"left":\d+/,'"left":3');res.writeHead(r.status,h);return res.end(t);}
  res.writeHead(r.status,h);
  if(!r.body)return res.end();
  Readable.fromWeb(r.body).pipe(res);
 };
 if(req.method==='POST'&&fail==='slow')setTimeout(go,12_000);else go();
}).listen(port,'127.0.0.1',()=>console.log(`Ask dev server on http://127.0.0.1:${port}/ask (${fake?'scripted answers':model}, ${limit} a day signed out, ${signedLimit} signed in). Ctrl-C to stop.`));
