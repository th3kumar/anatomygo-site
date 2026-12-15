// Runs the deployable bundle (npm run ask:bundle) in Node with fake Deno globals, a fake database and a recorded
// OpenRouter stream, and checks one full question end to end: pack load, config, gate, model, parser, SSE, log.
// No network. Run: npm run ask:smoke
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const dir=mkdtempSync(join(tmpdir(),'ask-smoke-'));
const fail=m=>{console.error(`ask smoke: FAIL ${m}`);process.exitCode=1;};
try{
 execFileSync(process.execPath,[`${root}scripts/build-ask-function.mjs`,'--out',join(dir,'index.ts')],{stdio:'inherit'});
 copyFileSync(join(dir,'index.ts'),join(dir,'index.mjs'));
 // A small real pack from the test fixture's rows would need the atlas; use the real pack if built, else build one.
 const packPath=process.env.ASK_PACK??`${root}dist/ask-pack.json`;
 let packText;
 try{packText=await readFile(packPath,'utf8');}catch{fail(`no pack at ${packPath}: run npm run ask:pack first (or set ASK_PACK)`);process.exit();}
 const env={SUPABASE_URL:'https://db.test',SUPABASE_SERVICE_ROLE_KEY:'service-key',ASK_HASH_SECRET:'s'.repeat(64),OPENROUTER_API_KEY:'sk-or-test',ASK_PACK_URL:'https://anatomygo.in/ask-pack.json'};
 let handler;const pending=[],calls=[];
 globalThis.Deno={env:{get:k=>env[k]},serve:h=>{handler=h;}};
 globalThis.EdgeRuntime={waitUntil:p=>pending.push(p)};
 const chunk=o=>`data: ${JSON.stringify(o)}\n\n`;
 const sse=[': OPENROUTER PROCESSING\n\n',chunk({model:'test/served',choices:[{delta:{content:'@cat anatomy\n@isolate S1\n@pins S1 origin,insertion\nIt starts lifting the arm out to the side. [P1][P2]\n'}}]}),
  chunk({choices:[{delta:{content:''},finish_reason:'stop'}],usage:{prompt_tokens:2000,completion_tokens:30,prompt_tokens_details:{cached_tokens:1400},cost:0.0002}}),'data: [DONE]\n\n'].join('');
 globalThis.fetch=async(url,init={})=>{
  url=String(url);calls.push(url.replace(/^https?:\/\/[^/]+/,''));
  if(url===env.ASK_PACK_URL)return new Response(packText,{headers:{'content-type':'application/json'}});
  if(url.endsWith('/rpc/ask_config'))return Response.json({enabled:true,model:'test/model',fallbacks:[],prompt_version:'v6',max_out:4000,effort:'high',anon_per_day:15,signed_per_day:60,ip_per_day:80,daily_usd_cap:'2.00'});
  if(url.endsWith('/rpc/ask_gate'))return Response.json({device:0,ip:0,minute:0,usd:0});
  if(url.endsWith('/rpc/ask_log')){calls.push(`log:${JSON.parse(init.body).p.route}`);return new Response(null,{status:204});}
  if(url.endsWith('/rpc/ask_cache_get'))return new Response('null',{headers:{'content-type':'application/json'}});
  if(url.endsWith('/rpc/ask_cache_put')){calls.push('cache_put');return new Response(null,{status:204});}
  if(url.startsWith('https://openrouter.ai/')){const b=JSON.parse(init.body);if(!b.provider?.zdr)fail('zdr not requested');return new Response(sse,{headers:{'content-type':'text/event-stream'}});}
  return new Response('not found',{status:404});
 };
 await import(pathToFileURL(join(dir,'index.mjs')).href);
 if(!handler)throw Error('the bundle did not call Deno.serve');
 const ping=await handler(new Request('https://db.test/functions/v1/ask/ping',{headers:{origin:'https://anatomygo.in'}}));
 if(ping.status!==200)fail(`ping ${ping.status}`);
 const pinged=await ping.json();if(pinged.on!==true)fail(`ping says ${JSON.stringify(pinged)}`);
 const r=await handler(new Request('https://db.test/functions/v1/ask',{method:'POST',headers:{origin:'https://anatomygo.in','content-type':'application/json','x-forwarded-for':'203.0.113.9'},
  body:JSON.stringify({q:'What does the supraspinatus do?',scene:{visible:['muscular'],selected:[],isolate:false,peeled:[],pin:null},history:[],device:'smoke-device-1',client:'web/smoke'})}));
 const text=await r.text();await Promise.all(pending);
 const events=[...text.matchAll(/^event: (\w+)$/gm)].map(m=>m[1]);
 console.log(`ask smoke: HTTP ${r.status}, events ${events.join(' ')}`);
 console.log(`ask smoke: calls ${calls.join(' ')}`);
 if(r.status!==200)fail(`status ${r.status}: ${text.slice(0,200)}`);
 for(const e of ['meta','action','text','cite','done'])if(!events.includes(e))fail(`no ${e} event`);
 if(!/"type":"isolate","ids":\["FJ1506"\]/.test(text))fail('isolate did not resolve to the supraspinatus mesh');
 if(!calls.includes('log:llm'))fail('turn not logged');
 if(!calls.includes('cache_put'))fail('plain cited answer not cached');
 if(!process.exitCode)console.log('ask smoke: PASS');
}finally{rmSync(dir,{recursive:true,force:true});}
