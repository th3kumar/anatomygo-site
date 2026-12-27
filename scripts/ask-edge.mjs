// Edge-case runner for the tutor: plays whole conversations (evals/ask/conversations.json) through the real handler,
// retriever, prompt, parser and model, updates the scene after each answer the way the browser does (app/ask/bridge.ts +
// the page), and checks every turn against the atlas and the pins: do the actions name real structures, can the viewer
// do them, do they make sense together, does the text follow the rules.
//
//   node scripts/ask-edge.mjs [--only name-substring] [--model id] [--pack file] [--out file] [--fake]
// Needs an OpenRouter key (OPENROUTER_API_KEY or ~/.config/anatomygo/openrouter-key) unless --fake. ~$0.0003 a turn.
import {build} from 'esbuild';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const args=process.argv.slice(2);
const opt=(n,f)=>{const i=args.indexOf(n);return i<0?f:args[i+1];};
const only=opt('--only',''),model=opt('--model','anthropic/claude-haiku-5.5');
const research=`${process.env.HOME}/anatomygo-research/ask-tutor-2026-12-06`;
const packFile=opt('--pack',`${root}dist/ask-pack.json`);
const out=opt('--out',`${research}/data/edge-run-${new Date().toISOString().slice(0,16).replace(/[:T]/g,'-')}.json`);

const dir=mkdtempSync(join(tmpdir(),'ask-edge-'));
let m;
try{
 await build({stdin:{contents:`export {handle} from './handler.ts';export {loadPack} from './pack.ts';export {openRouter} from './model.ts';export {retrieve} from './retrieve.ts';export {PROMPT_VERSION} from './prompt.ts';export {decodeEvents} from './contract.ts';`,
  resolveDir:`${root}supabase/functions/_shared/ask`,loader:'ts'},outfile:join(dir,'m.mjs'),bundle:true,platform:'node',format:'esm',logLevel:'warning'});
 m=await import(pathToFileURL(join(dir,'m.mjs')).href);
}finally{rmSync(dir,{recursive:true,force:true});}

const packText=await readFile(packFile,'utf8').catch(()=>readFile(`${research}/data/ask-pack-2026-12-10.json`,'utf8'));
const pack=m.loadPack(JSON.parse(packText));
const atlas=JSON.parse(await readFile(`${root}models/atlas.json`,'utf8'));
const parts=new Map(atlas.parts.map(p=>[p.id,p]));
const same=(a,b)=>a.length===b.length&&a.every(x=>b.includes(x));
const conceptOf=ids=>atlas.concepts.find(c=>same(c.elements,ids));
const nameOf=ids=>conceptOf(ids)?.name??parts.get(ids[0])?.name??'?';
const conceptByName=n=>atlas.concepts.find(c=>c.name.toLowerCase()===n.toLowerCase());
const cases=JSON.parse(await readFile(`${root}evals/ask/conversations.json`,'utf8')).conversations.filter(c=>!only||c.name.includes(only));
const key=process.env.OPENROUTER_API_KEY||(await readFile(`${process.env.HOME}/.config/anatomygo/openrouter-key`,'utf8').catch(()=>'')).trim();
if(!key){console.error('No OpenRouter key');process.exit(2);}

const deps={origins:['http://local'],hashSecret:'e'.repeat(32),evalToken:'edge',
 config:async()=>({enabled:true,model,fallbacks:[],prompt_version:m.PROMPT_VERSION,max_out:400,anon_per_day:1e6,signed_per_day:1e6,ip_per_day:1e6,daily_usd_cap:1000}),
 pack:async()=>pack,gate:async()=>({device:0,ip:0,minute:0,usd:0}),cacheGet:async()=>null,cachePut:async()=>{},model:m.openRouter({apiKey:key}),
 log:async r=>{deps.row=r;},waitUntil:p=>{deps.pending.push(p);},pending:[]};

const ASKS_PEEL=/\b(under|beneath|below it|deeper|deep to|peel|remove|cut|behind it|underneath|layer)\b/i;
const NARRATES=/\bI(?:'ve| have)? (?:isolated|highlighted|showed|shown|peeled|opened|zoomed|selected|turned|rotated)\b/i;
const DETAIL=/\b(detail|in depth|everything|elaborate|tell me more|explain fully)\b/i;

/** The page's state after an action, as the bridge and page.tsx set it. */
function apply(scene,a){
 const s={...scene};
 if(a.type==='show'){s.selected=a.ids;s.isolate=false;s.pin=null;}
 else if(a.type==='isolate'){s.selected=a.ids;s.isolate=true;s.pin=null;}
 else if(a.type==='pins'){if(!s.selected.includes(a.id))s.selected=[a.id];s.isolate=true;const pins=(pack.pinsByMesh.get(a.id)??[]).filter(p=>a.kinds.includes('all')||a.kinds.includes(p.kind));s.pin=a.kinds.length===1&&a.kinds[0]!=='all'&&pins.length===1?pins[0].id:null;}
 else if(a.type==='orbit'){if(!s.selected.includes(a.mesh))s.selected=[a.mesh];s.isolate=true;s.pin=a.pin;}
 else if(a.type==='peel'){s.peeled=[...new Set([...s.peeled,...a.ids])];if(s.selected.some(id=>a.ids.includes(id))){s.selected=[];s.isolate=false;s.pin=null;}}
 else if(a.type==='reset'){s.selected=[];s.isolate=false;s.peeled=[];s.pin=null;s.visible=[];}
 else if(a.type==='only'){s.visible=a.systems;s.selected=[];s.isolate=false;s.pin=null;}
 else if(a.type==='restore'){s.peeled=s.peeled.filter(id=>!a.ids.includes(id));}
 else if(a.type==='quiz'){s.selected=[];s.isolate=false;s.pin=null;s.peeled=s.peeled.filter(id=>!a.ids.includes(id));}
 return s;
}

// Flags that mean the planner or parser corrected the model (counted, not failures); prompt-injection flags are expected.
const CORRECTED=/^(trimmed|merged_focus|kept_isolate|ghost_without_focus|unisolate_for_peel|peel_again|pins_kind_missing|pins_kind_trimmed|pins_on_group|orbit_on_group|pins_jump|orbit_jump|unasked_reset|handle_in_text|fast:)/;
function check(turn,q,events,sceneBefore,sceneAfter,found){
 const problems=[];const p=(kind,detail)=>problems.push({kind,detail});
 const actions=events.filter(e=>e.event==='action').map(e=>e.data);
 const answer=events.filter(e=>e.event==='text').map(e=>e.data.delta).join('');
 const paras=new Set(events.filter(e=>e.event==='text').map(e=>e.data.p)).size;
 const words=answer.trim()?answer.trim().split(/\s+/).length:0;
 const stop=events.find(e=>e.event==='stop')?.data;
 const err=events.find(e=>e.event==='error')?.data;
 const row=deps.row??{};
 // V1–V4: what the viewer is asked to do exists and can be done
 for(const a of actions){
  const ids=a.ids??(a.id?[a.id]:a.mesh?[a.mesh]:[]);
  for(const id of ids)if(!parts.has(id))p('unknown_mesh',`${a.type} ${id}`);
  if(a.ids&&a.ids.length>1&&!conceptOf(a.ids)&&!a.label)p('unnamed_group',`${a.type} ${a.ids.length} meshes: the panel would call it "${nameOf(a.ids)}"`);
  if(a.type==='pins'){const pins=pack.pinsByMesh.get(a.id)??[];const want=pins.filter(x=>a.kinds.includes('all')||a.kinds.includes(x.kind));
   if(!pins.length)p('pins_none',`${nameOf([a.id])} has no pins: "No pins yet"`);else if(!want.length)p('pins_kind_missing',`${nameOf([a.id])} has no ${a.kinds.join(',')} pins`);}
  if(a.type==='orbit'){const pin=pack.pinById.get(a.pin);if(!pin)p('orbit_unknown_pin',a.pin);else if(pin.mesh!==a.mesh)p('orbit_wrong_mesh',`${a.pin} is on ${pin.mesh}, not ${a.mesh}`);}
 }
 // V5–V6: citations and links
 for(const e of events.filter(e=>e.event==='cite')){const pin=pack.pinById.get(e.data.pin);if(!pin||pin.mesh!==e.data.mesh)p('cite_mesh',e.data.pin);}
 for(const t of events.find(e=>e.event==='terms')?.data.terms??[]){if(!answer.includes(t.text))p('term_not_in_text',t.text);if(!t.ids.every(id=>parts.has(id)))p('term_bad_ids',t.text);}
 // V7: text rules
 if(!stop&&!err&&words>75&&!DETAIL.test(q))p('too_long',`${words} words`);
 if(paras>1&&!DETAIL.test(q))p('paragraphs',`${paras}`);
 if(NARRATES.test(answer))p('narrates_action',answer.match(NARRATES)[0]);
 if(/\*\*|^#|^- /m.test(answer))p('markdown',answer.slice(0,40));
 // V8: do the actions make sense together
 const focus=actions.filter(a=>a.type==='show'||a.type==='isolate'||a.type==='pins'||a.type==='orbit');
 const meshesOf=a=>a.ids??[a.id??a.mesh];
 for(let i=1;i<focus.length;i++){const a=focus[i-1],b=focus[i];
  const overlap=meshesOf(b).some(id=>meshesOf(a).includes(id))||meshesOf(a).some(id=>meshesOf(b).includes(id))||meshesOf(b).every(id=>sceneAfter.selected.includes(id))&&meshesOf(a).every(id=>sceneAfter.selected.includes(id));
  if(!overlap)p('focus_jumps',`${a.type} ${nameOf(meshesOf(a))} → ${b.type} ${nameOf(meshesOf(b))}`);
  if(a.type==='isolate'&&b.type==='show'&&overlap)p('isolate_undone',nameOf(b.ids));}
 if(actions.some(a=>a.type==='ghost'&&a.on)&&!sceneAfter.isolate)p('ghost_without_focus','neighbour glass only shows in focus');
 for(const a of actions.filter(a=>a.type==='peel')){
  if(!ASKS_PEEL.test(q))p('unasked_peel',nameOf(a.ids));
  if(sceneAfter.isolate&&a.ids.some(id=>sceneAfter.selected.includes(id)))p('peeled_the_focus',`${nameOf(a.ids)} peeled while it is the only thing shown`);
  if(a.ids.every(id=>sceneBefore.peeled.includes(id)))p('peel_again','already peeled');}
 if(actions.some(a=>a.type==='quiz')&&actions.length>1)p('quiz_with_actions',actions.map(a=>a.type).join(','));
 const peelBeforeFocus=actions.findIndex(a=>a.type==='peel'),lastFocus=actions.map(a=>a.type).lastIndexOf('isolate');
 if(peelBeforeFocus>=0&&lastFocus>peelBeforeFocus)p('isolate_after_peel','the peel is hidden by the isolate');
 if(row.flags?.length)for(const f of row.flags)if(!/^missing:|^uncited$|^override:/.test(f)&&!CORRECTED.test(f))p('flag',f);
 // Claims about the atlas that the evidence contradicts.
 if(/doesn.t (include|have|show) the (left|right)|only (has|shows?) the (left|right)|(left|right) side (isn.t|is not) (in|included)/i.test(answer))p('false_side_claim',answer.match(/[^.]*\b(left|right)\b[^.]*\./i)?.[0]?.slice(0,90));
 for(const mm of answer.matchAll(/doesn.t include (?:the |a |an )?([a-z][a-z \-]{2,40}?)(?: yet|,|\.| so| in)/gi)){const x=mm[1].toLowerCase();if(found.evidence.structures.some(s=>s.label.toLowerCase().includes(x)))p('false_missing',x);}
 if(err)p('error',err.code);
 return {problems,actions,answer,words,stop:stop?.kind??null,category:row.category??null,evidence:found.evidence.structures.map(s=>s.label),via:found.via,corrected:(row.flags??[]).filter(f=>CORRECTED.test(f)),route:row.route,chips:events.find(e=>e.event==='suggest')?.data.chips.map(c=>c.label)??[],terms:events.find(e=>e.event==='terms')?.data.terms.map(t=>`${t.text}→${t.label}`)??[],choose:events.find(e=>e.event==='choose')?.data.options.map(o=>o.label)??null,usd:row.usd??0,ttft:row.ttft_ms,flags:row.flags??[]};
}

function expectations(exp,r){
 const problems=[];if(!exp)return problems;
 const ev=r.evidence.map(x=>x.toLowerCase());
 if(exp.stop!==undefined&&r.stop!==exp.stop)problems.push({kind:'expect_stop',detail:`wanted ${exp.stop}, got ${r.stop}`});
 if(exp.category&&r.category!==exp.category)problems.push({kind:'expect_category',detail:`wanted ${exp.category}, got ${r.category}`});
 for(const n of exp.evidence??[])if(!ev.some(x=>x.includes(n)))problems.push({kind:'expect_evidence',detail:`${n} not in [${r.evidence.join('; ')}]`});
 if(exp.noActions&&r.actions.length)problems.push({kind:'expect_no_actions',detail:r.actions.map(a=>a.type).join(',')});
 for(const t of exp.actions??[])if(!r.actions.some(a=>a.type===t))problems.push({kind:'expect_action',detail:`no ${t} (got ${r.actions.map(a=>a.type).join(',')||'none'})`});
 if(exp.anyAction&&!r.actions.some(a=>exp.anyAction.includes(a.type)))problems.push({kind:'expect_action',detail:`none of ${exp.anyAction}`});
 for(const t of exp.notActions??[])if(r.actions.some(a=>a.type===t))problems.push({kind:'expect_not_action',detail:t});
 if(exp.says&&!new RegExp(exp.says,'i').test(r.answer+' '+(r.stop??'')))problems.push({kind:'expect_says',detail:`/${exp.says}/ not in answer`});
 if(exp.chooses&&!r.choose)problems.push({kind:'expect_choose',detail:'no choice offered'});
 return problems;
}

const results=[];let usd=0,turns=0,bad=0;
for(const c of cases){
 let scene={visible:[],selected:[],isolate:false,peeled:[],pin:null};
 if(c.select){const k=conceptByName(c.select);if(!k)throw Error(`no concept ${c.select}`);scene.selected=k.elements;}
 const history=[];const conv={name:c.name,turns:[]};
 for(const t of c.turns){
  const turn=typeof t==='string'?{q:t}:t;
  if(turn.browser){console.log(`· [${c.name}] ${turn.q}  (browser)`);continue;}
  if(turn.select){const k=conceptByName(turn.select);if(!k)throw Error(`no concept ${turn.select}`);scene={...scene,selected:k.elements,isolate:false,pin:null};}
  deps.row=null;deps.pending=[];
  const sent={...scene,visible:scene.visible.slice(0,15),selected:scene.selected.slice(0,400),peeled:scene.peeled.slice(-200)};
  const found=m.retrieve(pack,{q:turn.q,scene:sent,history:history.slice(-4)});
  const res=await m.handle(new Request('http://local/ask',{method:'POST',headers:{'content-type':'application/json','x-ask-eval':'edge'},body:JSON.stringify({q:turn.q,scene:sent,history:history.slice(-4),device:'edge-runner-0001',client:'cli/edge'})}),deps);
  let events=[];
  if(res.ok)events=m.decodeEvents(await res.text()+'\n\n').events;else events=[{event:'error',data:{code:`http_${res.status}`}}];
  await Promise.all(deps.pending);
  let after=scene;for(const e of events)if(e.event==='action')after=apply(after,e.data);
  const r=check(conv.turns.length,turn.q,events,scene,after,found);
  r.problems.push(...expectations(turn.expect,r));
  r.q=turn.q;r.sceneBefore={selected:scene.selected.length?nameOf(scene.selected):null,isolate:scene.isolate,pin:scene.pin,peeled:scene.peeled.length};
  conv.turns.push(r);turns++;usd+=r.usd||0;if(r.problems.length)bad++;
  const mark=r.problems.length?'✗':'✓';
  console.log(`${mark} [${c.name}] ${turn.q}\n   ${r.stop?`stop:${r.stop}`:r.choose?`choose: ${r.choose.join(' | ')}`:r.actions.map(a=>a.type+(a.ids?` ${a.label??nameOf(a.ids)}`:a.id?` ${nameOf([a.id])} ${a.kinds}`:a.mesh?` ${a.pin}`:a.systems?` ${a.systems}`:a.on!==undefined?` ${a.on}`:'')).join(' · ')||'no actions'}${r.corrected.length?`  [${r.corrected.join(',')}]`:''}\n   ${r.answer.replace(/\s+/g,' ').slice(0,220)}${r.problems.length?`\n   PROBLEMS: ${r.problems.map(x=>`${x.kind}(${x.detail})`).join('; ')}`:''}`);
  history.push({q:turn.q,a:(r.stop?'':r.answer).slice(0,300)});
  scene=after;
 }
 results.push(conv);
}
const kinds={},fixes={};for(const c of results)for(const t of c.turns){for(const p of t.problems)kinds[p.kind]=(kinds[p.kind]??0)+1;for(const f of t.corrected)fixes[f]=(fixes[f]??0)+1;}
writeFileSync(out,JSON.stringify({model,prompt:m.PROMPT_VERSION,at:new Date().toISOString(),turns,bad,usd,kinds,results},null,1));
console.log(`\n${turns} turns, ${bad} with problems, $${usd.toFixed(4)}\n${Object.entries(kinds).sort((a,b)=>b[1]-a[1]).map(([k,n])=>`${n}× ${k}`).join('\n')}\ncorrected by the planner/parser/fast paths: ${Object.entries(fixes).map(([k,n])=>`${n}× ${k}`).join(', ')||'none'}\nsaved ${out}`);
