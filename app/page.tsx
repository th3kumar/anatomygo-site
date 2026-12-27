import {fingerprint,forgetPins,useStructurePins,type PublishedPin} from './published-pins';
import type {Session} from '@supabase/supabase-js';
import {AUTH_CHANNEL,cloud,rpc,storedSession,watchSession} from './community/cloud';
import {useVotes} from './community/votes';
import {SignInDialog,type SignInReason} from './community/sign-in-dialog';
import {Dialog} from './community/dialog';
import type {MenuItem} from './community/pin-menu';
import {Profile} from './community/account';
import {newShare,openedShare,pinKind,pinLink,shareInUrl,sharePin,viaShare} from './community/share';
import {rest} from './supabase-rest';
import {useFeatureDetail,type Spot} from './community/feature-detail';
import {FeatureExtras} from './community/feature-extras';
import {ReviewQueue} from './community/admin';
import {PlaceSteps,type Refusal} from './community/place-card';
import {dropDraft,ensureName,keepDraft,keptDrafts,myName,reopen,submit,toSaved,unusable,uuid,type Draft,type Saved} from './community/placing';
import {flushSync} from 'react-dom';
import {registerAtlasTools} from './agent-tools';
import {useEffect,useMemo,useRef,useState} from 'react';
import {AnimatePresence,LazyMotion,MotionConfig,domMax,m} from 'motion/react';
import {ArrowUpRight,ChevronRight,Focus,Info,Layers3,Pin,X} from 'lucide-react';
import {useFeatureCounts} from './feature-counts';
import {Tip} from './tips';
import {COACH_MARKS} from './coach';
import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {AboutCard} from './about-card';
import AnatomyScene from './scene';
import {track,setContext,type Params,bucket,queryKind,statsEnabled,setStatsEnabled,secondsBucket,progressBucket,deviceHints,modelTransfer} from './analytics';
import {preloadStream,storedChunks} from './model-stream';
import {searchTerms} from './search-terms';
import {FeedbackForm,FeedbackPrompt,type FeedbackContext} from './feedback';
import {APP_SEEN,PLAY_PUBLIC,appAudience,platform,playUrl} from './play';
import {useFlag} from './flags';
import LightPad from './light-pad';
import {DEFAULT_LIGHT,isDefaultLight,type Light} from './lighting';
import {setAppearance,useAppearance} from './theme';
import {loadDone,loadHidden,loadProgress,loadStage,reportPreviousLoad} from './boot-trail';
import {DEFAULT_VISIBLE,PANEL_ORDER,SYSTEMS,EXPLANATIONS,explanation,fixAtlas,kindOf,type Atlas,type Concept,type SceneState,type SystemId,type View} from './anatomy';
import {Arrive,BackButton,FocusPill,GlassButton,Hint,ThemeButton,ViewPill,Wordmark,type FocusToggle} from './chrome';
import {StructureCard,type CardFacts,type CardMode,type CardTab} from './structure-card';
import {SystemsBody,presetOf,presetSystems,type Preset} from './systems-panel';
import {SearchPanel,SearchPill} from './search';
import {useSearch} from './search/use-search';
import {conceptFor} from './search/atlas-index';
import {lastSide,remember,rememberSide,SHUFFLE_STARTERS} from './search/memory';
import {sideOf} from './search/text';
import type {Row} from './search/assemble';
import {LANDSCAPE,PHONE,useMedia} from './media';
import {spring,tween} from './motion';
import {arrival,keepPlace,keptPlace,type Place,type Pose} from './place';
import {loadNewVersion,useNewVersion} from './update';
import {introDue,markIntro,markUsed,peelMemory,visitorKind} from './peel';
import {PeelIntro,PeelList,PeelSheet,PhoneScalpelRow,ScalpelTools} from './peel-ui';
import {AskBox,AskPanel} from './ask/panel';
import {AskIntro,AskPill,AskTool} from './ask/entry-ui';
import {askEntryMemory,askIntroDue,askMet,markAskIntro,markAskOpened} from './ask/entry';
import {useAsk} from './ask/use-ask';
import {displayName,type Viewer} from './ask/bridge';
// Touch screens pinch and tap; mice scroll and click.
const coarse=typeof matchMedia==='function'&&matchMedia('(pointer: coarse)').matches;
// Atlas names are lower case ("vascular tree"); the interface raises the first letter.
const capitalise=(name:string)=>name.charAt(0).toUpperCase()+name.slice(1);
const initial:SceneState={explode:0,visible:DEFAULT_VISIBLE,selected:[],isolate:false,view:'three-quarter',rotate:false,reset:0};
// A load still running in this tab; if it is there when the page starts again, the last load never finished (a reload, or on phones usually the browser closing the tab for memory).
const LOADING='anatomygo.loading';
// The place this tab was left in, when the page starts again after a reload or a restored tab (app/place.ts).
const place=keptPlace();
// The structure an address opens on: ?structure=<id>, or on a structure's own page (/anatomy/<name>/, written by
// scripts/build-seo.mjs) the ids in its anatomygo:structure meta tag: the right side of a pair first, then the left.
// A pair opens on the side used last.
const linkedStructure=()=>{const q=new URLSearchParams(location.search).get('structure');if(q)return q;
 const ids=document.querySelector<HTMLMetaElement>('meta[name="anatomygo:structure"]')?.content.split(' ').filter(Boolean)??[];return (lastSide()==='left'?ids[1]:undefined)??ids[0]??null;};
const fpsBucket=(fps:number)=>fps<20?'0_19':fps<30?'20_29':fps<45?'30_44':fps<58?'45_57':'58_plus';
/** A failure in plain words: a lost connection reads as one, never as the browser's own text ("Failed to fetch"). */
function problem(error:string):[string,string]{
 if(/fetch|network|load failed|timed? ?out|http \d|could not load|offline/i.test(error))return ['The 3D model didn’t load','Check your connection, then try again.'];
 return ['The 3D viewer stopped',error];
}
export default function Home(){
 const detailTitle=useRef<HTMLHeadingElement>(null),ready=useRef(false),usable=useRef(false),exploded=useRef(false),preExplodeView=useRef<View|null>(null);
 const {choice,dark}=useAppearance();
 const [stats,setStats]=useState(statsEnabled),[light,setLight]=useState<Light>(DEFAULT_LIGHT),[lighting,setLighting]=useState(false);
 // The scalpel (app/peel.ts): the parts peeled, in the order they were peeled; whether the scalpel is up; the Peeled list;
 // and the New card. peelMem is this device's memory of the scalpel, read once.
 const [peeled,setPeeled]=useState<string[]>([]),[scalpel,setScalpel]=useState(false),[peelList,setPeelList]=useState(false),[intro,setIntro]=useState(false);
 const peelMem=useMemo(()=>peelMemory(),[]),[scalpelFresh,setScalpelFresh]=useState(()=>!peelMem.used);
 // This time the scalpel is up: when it was picked up, peels, and single clicks on a part (people expecting one click to peel).
 const scalpelRun=useRef({at:0,peels:0,singles:0}),peelsSent=useRef(0);
 const [atlas,setAtlas]=useState<Atlas|null>(null),[state,setState]=useState(initial),[progress,setProgress]=useState(0),[error,setError]=useState(''),[panel,setPanel]=useState<'layers'|'search'|null>(null),[details,setDetails]=useState(false),[about,setAbout]=useState(false),[query,setQuery]=useState(''),[chosen,setChosen]=useState<Concept|null>(null);
 useEffect(()=>{const abort=new AbortController();setProgress(0);setError('');setAtlas(null);setChosen(null);setDetails(false);setState({...initial,visible:DEFAULT_VISIBLE});preloadStream();fetch('/models/atlas.json',{signal:abort.signal}).then(r=>{if(!r.ok)throw new Error('The anatomy catalogue could not be loaded.');return r.json();}).then(data=>{loadStage('catalogue');setAtlas(fixAtlas(data as Atlas));}).catch(e=>{if(e.name!=='AbortError'){setError(e.message);track('atlas_download_failed',{stage:'catalogue'});}});return()=>abort.abort();},[]);
 // Loading, measured: time while the page is visible, a load interrupted by leaving the page, and a restart after a load that never finished.
 const load=useRef({start:performance.now(),hidden:0,hiddenAt:0,progress:0,interrupted:false});
 // Taps made before the whole model is in, and what became of them (scene.tsx LoadingTap); capped per visit.
 const loadingTaps=useRef(0);
 const loadMs=()=>{const l=load.current,now=performance.now();return Math.round(now-l.start-l.hidden-(l.hiddenAt?now-l.hiddenAt:0));};
 // One summary of each visit, sent when the page is hidden and only when something new happened since the last one.
 const visit=useRef({structures:new Set<string>(),systems:new Set<string>(),explode:0,isolated:false,searches:0,peels:0,scalpel:false,visible:0,visibleSince:performance.now(),last:''});
 useEffect(()=>{
  reportPreviousLoad();
  try{const before=sessionStorage.getItem(LOADING);if(before!==null)track('atlas_load_restarted',{progress:before,...deviceHints()});sessionStorage.setItem(LOADING,'0');}catch{}
  const changed=()=>{
   const l=load.current,v=visit.current,now=performance.now();
   if(!usable.current)loadHidden(document.visibilityState!=='visible');
   if(document.visibilityState==='visible'){if(l.hiddenAt){l.hidden+=now-l.hiddenAt;l.hiddenAt=0;}v.visibleSince=now;return;}
   l.hiddenAt=now;v.visible+=now-v.visibleSince;
   // Interrupted means the visit ended before the body was usable (outer body in); after that it's a visit, summarised below.
   if(!usable.current){if(!l.interrupted){l.interrupted=true;track('atlas_load_interrupted',{progress:progressBucket(l.progress),seconds:secondsBucket(loadMs()/1000),...deviceHints()},{beacon:true});}return;}
   const activity={depth:bucket(v.structures.size),systems:bucket(v.systems.size),explode_max:v.explode<=0?'0':v.explode<.5?'1_49':v.explode<1?'50_99':'100',isolated:v.isolated?1:0,searches:bucket(v.searches),peels:bucket(v.peels),scalpel:v.scalpel?1:0},key=JSON.stringify(activity);
   if(key===v.last)return;v.last=key;track('visit_summary',{...activity,seconds:secondsBucket(v.visible/1000),stage:ready.current?'all':'outer'},{beacon:true});
  };
  document.addEventListener('visibilitychange',changed);return()=>document.removeEventListener('visibilitychange',changed);
 },[]);
 useEffect(()=>{if(state.isolate)visit.current.isolated=true;},[state.isolate]);
 useEffect(()=>{visit.current.explode=Math.max(visit.current.explode,state.explode);},[state.explode]);
 useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key==='/'&&!(e.target instanceof HTMLInputElement)&&!(e.target instanceof HTMLTextAreaElement)){e.preventDefault();if(panel!=='search')track('search_opened',{method:'key'});setPanel('search');setDetails(false);}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[]);
 const parts=useMemo(()=>new Map(atlas?.parts.map(p=>[p.id,p])),[atlas]);
 const counts=useMemo(()=>Object.fromEntries(SYSTEMS.map(s=>[s.id,atlas?.parts.filter(p=>p.system===s.id).length??0])),[atlas]);
 const activeSystems=PANEL_ORDER.map(id=>SYSTEMS.find(s=>s.id===id)!).filter(s=>counts[s.id]>0);
 const selectedParts=state.selected.map(id=>parts.get(id)).filter(p=>!!p),selected=selectedParts[0],system=SYSTEMS.find(s=>s.id===selected?.system);
 // Pins on an isolated single piece: published ones, then one community pin per remaining feature (marked as not yet reviewed).
 const [pinsVersion,setPinsVersion]=useState(0);
 // Pins on one mesh: the single isolated piece, or the piece Ask chose inside a whole it isolated (state.pinMesh).
 const pinsMesh=state.isolate?(selectedParts.length===1?selected.id:state.pinMesh&&state.selected.includes(state.pinMesh)?state.pinMesh:null):null;
 const shown=useStructurePins(pinsMesh,pinsVersion);
 // The contribute list, in the card (film K6). It belongs to one structure, so it closes when that changes.
 const [contributing,setContributing]=useState(false);
 useEffect(()=>{setContributing(false);},[selected?.id,state.isolate]);
 // Contributing. Signed-in Supabase loads only when needed: a session already kept here, a sign-in returning, or a first vote.
 const [cloudOn,setCloudOn]=useState(()=>storedSession()||new URLSearchParams(location.search).has('code')),[session,setSession]=useState<Session|null>(null);
 useEffect(()=>cloudOn?watchSession(setSession):undefined,[cloudOn]);
 // A sign-in finished in the small Google window (started by the old Playground) tells the page that opened it, then closes.
 useEffect(()=>{if(!session||new URLSearchParams(location.search).get('auth')!=='popup'||!window.opener)return;try{const c=new BroadcastChannel(AUTH_CHANNEL);c.postMessage('signed-in');c.close();}catch{/* the opener also sees the stored session */}window.close();},[session]);
 const votes=useVotes(session,shown.pins.flatMap(p=>p.proposal?[p.proposal]:[]));
 // Asked after the action lands (0.25 s), once a visit: Later means "not now", and the vote stays on this device.
 const [ask,setAsk]=useState<SignInReason|null>(null),later=useRef(false);
 useEffect(()=>{if(session&&ask){setAsk(null);track('sign_in_completed',{method:'google_button'});}},[session,ask]);
 const castVote=async(pin:PublishedPin,up=true)=>{if(!pin.proposal)return;const want=up?1:-1,next=votes.mine(pin.proposal)===want?0:want;
  if(await votes.vote(pin.proposal,next)==='kept'&&next!==0&&!later.current){setCloudOn(true);setTimeout(()=>{setAsk('vote');track('sign_in_prompted',{reason:'vote'});},250);}};
 const [selectedPin,setSelectedPin]=useState<string|null>(null);const pin=shown.pins.find(p=>p.id===selectedPin);
 useEffect(()=>{if(pin)setContributing(false);},[pin]);
 // Other spots for the open feature: choosing one shows it on the model, and the card's vote and byline follow it.
 // A suggestion is a point, so a chosen spot never carries the reviewed pin's line or area.
 const [pendingAlt,setPendingAlt]=useState<string|null>(null);
 const [alt,setAlt]=useState<Spot|null>(null),[detailVersion,setDetailVersion]=useState(0),[geometry,setGeometry]=useState<string|null>(null);
 useEffect(()=>{void fingerprint().then(setGeometry).catch(()=>{});},[]);
 useEffect(()=>{setAlt(null);},[selectedPin]);
 const viewPin=useMemo(()=>pin&&alt&&alt.proposal!==pin.proposal?{...pin,proposal:alt.proposal,label:alt.label||pin.label,latinName:alt.latinName||pin.latinName,description:alt.description,anchor:alt.anchor,by:alt.by,at:alt.at,upvotes:alt.upvotes,kind:'community' as const,shape:null}:pin,[pin,alt]);
 const detail=useFeatureDetail(pin?.id??null,viewPin?.proposal??null,geometry,detailVersion);
 useEffect(()=>{if(!pendingAlt)return;const s=detail.spots.find(x=>x.proposal===pendingAlt);if(s){setAlt(s);setPendingAlt(null);}},[detail.spots,pendingAlt]);
 // A shared pin's link (?structure=…&pin=…) opens on that feature once its pins arrive. Older Playground links name
 // the placement rather than the feature, so either is matched.
 const [linkPin,setLinkPin]=useState(()=>{const q=new URLSearchParams(location.search);return q.get('structure')?q.get('pin'):null;});
 // The share id the link carries (?s=, links sent from a pin's card since Nov 2026), reported with the open.
 const linkShare=useRef(shareInUrl());
 useEffect(()=>{if(!linkPin||!shown.pins.length&&!shown.error)return;const p=shown.pins.find(x=>x.id===linkPin||x.proposal===linkPin);
  if(!p&&/^[0-9a-f-]{36}$/i.test(linkPin)){const id=linkPin;setLinkPin(null);
   // A placement this list doesn't name (a published pin read without its placement id): ask which feature it is.
   void rest<{landmark_id:string}[]>(`pg_proposals?select=landmark_id&id=eq.${id}&limit=1`).then(r=>{if(r[0])setLinkPin(r[0].landmark_id);else track('shared_pin_opened',{found:0,published:0,...openedShare(linkShare.current),structure_id:selected?.id??''});}).catch(()=>{});return;}
  track('shared_pin_opened',{found:p?1:0,published:p?.kind==='published'?1:0,...(p?{kind:pinKind(p)}:{}),...openedShare(linkShare.current),structure_id:selected?.id??'',pin_id:p?.id??linkPin});if(p){setSelectedPin(p.id);setDetails(true);}setLinkPin(null);},[linkPin,shown.pins,shown.error]);
 // Placing a pin (films K7–K9): a draft for the open structure. Every suggestion is a point.
 const draftRef=useRef<string|null>(null);
 const [draft,setDraft]=useState<Draft|null>(null),[refused,setRefused]=useState<Refusal|null>(null),[saveState,setSaveState]=useState<'idle'|'saving'|'saved'>('idle'),[saveError,setSaveError]=useState(''),[invalidTris,setInvalidTris]=useState<number[]>([]);
 const [openProposal,setOpenProposal]=useState<string|null>(null);
 // Pins kept on this device (signed out, or not sent yet): drawn on the model in mint, marked Draft in the list, and
 // opened again where they were left.
 const [kept,setKept]=useState<Saved[]>(keptDrafts),syncKept=()=>setKept(keptDrafts());
 const keptHere=useMemo(()=>selected&&state.isolate&&selectedParts.length===1?kept.filter(k=>k.mesh===selected.id):[],[kept,selected?.id,state.isolate,selectedParts.length]);
 const scenePins=useMemo(()=>{const mine=keptHere.filter(k=>k.request!==draft?.request).map(k=>({id:`draft:${k.request}`,label:k.label,latinName:k.latin,description:k.description,anchor:k.anchor,kind:'draft' as const}));
  const base=viewPin&&viewPin!==pin?shown.pins.map(x=>x.id===viewPin.id?viewPin:x):shown.pins;
  return mine.length?[...base,...mine]:base;},[shown.pins,keptHere,draft?.request,viewPin,pin]);
 const resume=(k:Saved)=>{setDraft(reopen(k));setRefused(null);setSaveState('idle');setSaveError('');void unusable(k.mesh).then(setInvalidTris);track('draft_started',{kind:k.kind,practice:0});};
 // "Pin saved" (film K10), and your own name, so your pins read "Added by you".
 const [toast,setToast]=useState(''),[me,setMe]=useState<string|null>(null),[admin,setAdmin]=useState(false),[review,setReview]=useState(false);
 useEffect(()=>{setAdmin(false);if(session)void rpc<boolean>('pg_is_admin',{}).then(v=>setAdmin(!!v)).catch(()=>{});},[session]);
 const postRemark=async(text:string)=>{if(!viewPin?.proposal)return false;if(!session){setCloudOn(true);setAsk('comment');track('sign_in_prompted',{reason:'comment'});return false;}
  // A comment is signed with the author's public name (pg_comments.author_id → pg_profiles), so a new account's first
  // comment sets it first, from the Google first name, as a first pin does.
  try{const name=await ensureName(session);if(!me)setMe(name);await rpc('pg_comment',{p_proposal:viewPin.proposal,p_body:text,p_request:uuid()});setDetailVersion(v=>v+1);return true;}
  catch(e){setToast(e instanceof Error&&e.message.startsWith('Add a first name')?e.message:'That didn’t post. Please try again.');return false;}};
 const removeRemark=async(id:string)=>{try{await rpc('pg_remove_comment',{p_comment:id});track('comment_deleted');setDetailVersion(v=>v+1);}catch{setToast('That didn’t delete. Please try again.');}};
 // The pin's ⋯ menu: vote down, report (signed in), delete your own unpublished pin. Each asks in a small dialog.
 const [act,setAct]=useState<{kind:'report'|'delete';pin:PublishedPin}|null>(null),[reason,setReason]=useState(''),[actBusy,setActBusy]=useState(false),[actError,setActError]=useState('');
 const menuFor=(x:PublishedPin)=>{const mine=!!x.by&&x.by===me,items:MenuItem[]=[];if(!x.proposal)return items;
  if(!mine)items.push({label:'Doesn’t look right',checked:votes.mine(x.proposal)===-1,onSelect:()=>void castVote(x,false)});
  if(!mine)items.push({label:'Report a problem',onSelect:()=>{track('report_opened',{signed_in:session?1:0});if(!session){setCloudOn(true);setAsk('report');track('sign_in_prompted',{reason:'report'});return;}setReason('');setActError('');setAct({kind:'report',pin:x});}});
  if(mine&&x.kind!=='published')items.push({label:'Delete my pin',danger:true,onSelect:()=>{setActError('');setAct({kind:'delete',pin:x});}});
  return items;};
 const runAct=async()=>{if(!act?.pin.proposal||actBusy)return;setActBusy(true);setActError('');
  try{if(act.kind==='report'){await rpc('pg_report',{p_proposal:act.pin.proposal,p_reason:reason.trim()});track('report_sent');setToast('Thanks. We’ll take a look.');}
   else{await rpc('pg_withdraw',{p_proposal:act.pin.proposal});track('pin_deleted');setToast('Pin deleted');if(selected)forgetPins(selected.id);setPinsVersion(v=>v+1);setSelectedPin(null);}
   setAct(null);}catch{setActError(act.kind==='report'?'That didn’t send. Please try again.':'That didn’t delete. Please try again.');}finally{setActBusy(false);}};
 const saveName=async(v:string)=>{await rpc('pg_set_profile',{p_name:v});setMe(v);track('public_name_set',{first:me?0:1});};
 const signOut=async()=>{track('signed_out');await (await cloud()).auth.signOut();setAbout(false);setToast('Signed out');};
 useEffect(()=>{if(!toast)return;const t=setTimeout(()=>setToast(''),2400);return()=>clearTimeout(t);},[toast]);
 useEffect(()=>{setMe(null);if(session)void myName(session).then(setMe).catch(()=>{});},[session]);
 useEffect(()=>{setDraft(null);},[selected?.id,state.isolate]);
 draftRef.current=draft?.request??null;
 const startDraft=(d:Pick<Draft,'kind'|'landmark'|'supersedes'|'label'|'latin'|'description'>)=>{if(!selected)return;
  const left=d.landmark&&keptHere.find(k=>k.landmark===d.landmark&&k.kind===d.kind);if(left){resume(left);return;}
  setDraft({...d,request:uuid(),mesh:selected.id,anchor:null,note:''});setRefused(null);setSaveState('idle');setSaveError('');setInvalidTris([]);
  void unusable(selected.id).then(setInvalidTris);track('draft_started',{kind:d.kind,practice:0});};
 const cancelDraft=()=>{if(draft)track('draft_cancelled',{stage:draft.anchor?'placed':'placing'});setDraft(null);};
 const savePin=async()=>{if(!draft?.anchor||saveState!=='idle')return;setSaveState('saving');setSaveError('');
  try{const saved=toSaved(draft,await fingerprint());
   // Signed out: kept on this device, then sign-in is offered (Later keeps it here).
   if(!session){keepDraft(saved);syncKept();setSaveState('saved');setTimeout(()=>{setCloudOn(true);setAsk('pin');track('sign_in_prompted',{reason:'save'});},250);return;}
   const id=await submit(saved,session);dropDraft(saved.request);syncKept();setSaveState('saved');forgetPins(saved.mesh);void myName(session).then(setMe);
   setTimeout(()=>setToast('Pin saved'),700);
   setTimeout(()=>{setDraft(null);setPinsVersion(v=>v+1);setOpenProposal(id);if(saved.landmark)setSelectedPin(saved.landmark);},700);
  }catch(e){setSaveState('idle');setSaveError(e instanceof Error&&/name/.test(e.message)?e.message:'That didn’t save. Please try again.');}};
 // A new part has no feature id until it is saved: open it once its pin arrives.
 useEffect(()=>{if(!openProposal)return;const p=shown.pins.find(x=>x.proposal===openProposal);if(p){setSelectedPin(p.id);setOpenProposal(null);}},[shown.pins,openProposal]);
 // After sign-in, pins kept on this device are sent, then forgotten here.
 useEffect(()=>{if(!session)return;const list=keptDrafts();if(!list.length)return;
  void (async()=>{let sent=0,open:string|null=null;for(const k of list){try{const id=await submit(k,session);dropDraft(k.request);forgetPins(k.mesh);sent++;if(k.request===draftRef.current)open=id;}catch{/* kept for the next try */}}
   syncKept();setPinsVersion(v=>v+1);void myName(session).then(setMe);if(sent)setToast(sent>1?`${sent} pins saved`:'Pin saved');if(open)setOpenProposal(open);
   // A pin saved just before signing in is now sent: its step card closes.
   setDraft(d=>d&&!keptDrafts().some(k=>k.request===d.request)?null:d);})();},[session]);
 // `method`: a row of the Parts list, a feature's arrow or a swipe to it, or the pin on the model; `index` is its row.
 const selectPin=(id:string,source:'list'|'model',method:string=source)=>{setSelectedPin(id);const i=shown.pins.findIndex(x=>x.id===id),p=shown.pins[i];if(p)track('home_pin_selected',{kind:p.kind??'published',source,method,list:'parts',index:i+1});};
 useEffect(()=>{if(shown.pins.length)track('home_pins_shown',{structure_id:selected?.id??'',pins:bucket(shown.pins.length),published:bucket(shown.pins.filter(p=>p.kind!=='community').length)});},[shown.pins]);
 // Playground entry: a count of the structure's parts & features, a "New" tag and (with coach marks on) two one-time tips until the visitor has tried it.
 const featureCounts=useFeatureCounts(details?state.selected:[]),featureTotal=featureCounts?featureCounts.features:null;
 // Not isolated yet: say how many features are pinned and offer to show them on the model.
 const pinsOffer=!state.isolate&&selectedParts.length===1&&!!featureCounts&&featureCounts.pinned>0?featureCounts.pinned:0;
 useEffect(()=>{if(pinsOffer)track('home_pins_offered',{structure_id:selected?.id??'',pins:bucket(pinsOffer)});},[pinsOffer,selected?.id]);
 const featureHref=`/playground/?structure=${encodeURIComponent(selectedParts.length===1?selected?.id??'':chosen?.id??selected?.id??'')}&from=details`;
 const [tipsSeen,setTipsSeen]=useState<string[]>(()=>{try{return JSON.parse(localStorage.getItem('anatomygo.home.tips')??'[]');}catch{return [];}});
 // Tried: the Playground has been opened (its own flag), or its practice was finished or skipped (older visitors).
 const triedPlayground=useMemo(()=>{try{return !!(localStorage.getItem('anatomygo.playground.visited')||localStorage.getItem('anatomygo.playground.practice'));}catch{return true;}},[]);
 const seeTips=(...ids:string[])=>setTipsSeen(s=>{const next=[...new Set([...s,...ids])];try{localStorage.setItem('anatomygo.home.tips',JSON.stringify(next));}catch{}return next;});
 const [settled,setSettled]=useState(false),[viewReady,setViewReady]=useState(false),[outerIn,setOuterIn]=useState(false);
 // The structure a shared link opens on, so the viewer downloads its parts first.
 const linked=useMemo(()=>{if(!atlas)return [];if(place)return place.selected.filter(id=>atlas.parts.some(p=>p.id===id));const id=linkedStructure();if(!id)return [];const c=atlas.concepts.find(x=>x.id===id);return c?c.elements:atlas.parts.some(p=>p.id===id)?[id]:[];},[atlas]);useEffect(()=>{if(progress<100)return;const t=setTimeout(()=>setSettled(true),1500);return()=>clearTimeout(t);},[progress]);
 // The Android app's launch: a badge on About, once the model has settled, until the visitor opens About. Apple devices can't install it, so they get no badge.
 const [appNews,setAppNews]=useState(()=>{if(!PLAY_PUBLIC||platform==='ios')return false;try{return !localStorage.getItem(APP_SEEN);}catch{return false;}});
 const [appFresh,setAppFresh]=useState(false),appBadge=appNews&&settled;
 useEffect(()=>{if(appBadge)track('app_badge_shown');},[appBadge]);
 // The app, offered in the loading card: behind a switch in Supabase (off by default), and only for the visitors who
 // use the Play button (app/play.ts). Counted when it is really seen, while the card is still up.
 const appLine=useFlag('android_app_loading',appAudience);
 useEffect(()=>{if(appLine&&!ready.current)track('app_offer_shown',{source:'loading'});},[appLine]);
 const featureTip=COACH_MARKS&&!triedPlayground&&details&&selectedParts.length>0&&!tipsSeen.includes('features');
 const entryTip=COACH_MARKS&&!triedPlayground&&settled&&!details&&!panel&&!about&&!lighting&&!tipsSeen.includes('entry')&&!tipsSeen.includes('features');
 useEffect(()=>{if(entryTip)track('home_tip_shown',{tip:'entry'});},[entryTip]);useEffect(()=>{if(featureTip)track('home_tip_shown',{tip:'features'});},[featureTip]);
 useEffect(()=>setSelectedPin(null),[state.selected]);
 // A feature chosen in search: its structure opens in focus, and the feature opens as soon as its pins are in.
 const [wantPin,setWantPin]=useState<string|null>(null);
 useEffect(()=>{if(wantPin&&shown.pins.some(p=>p.id===wantPin)){selectPin(wantPin,'list');setWantPin(null);}},[shown.pins,wantPin]);
 const visibleCount=atlas?.parts.filter(p=>state.isolate?state.selected.includes(p.id):state.visible.includes(p.system)||state.selected.includes(p.id)).length??0;

 // Feedback. The card asks once per device: after three minutes of visible use, once the body is usable and the visitor
 // has done something, at a calm moment (nothing open, no input for four seconds). About always offers the same form.
 const FEEDBACK='anatomygo.feedback',[feedbackPrompt,setFeedbackPrompt]=useState(false),[aboutFeedback,setAboutFeedback]=useState(false);
 const lastInput=useRef(0),calm=useRef(false);
 const visibleMs=()=>{const v=visit.current;return v.visible+(document.visibilityState==='visible'?performance.now()-v.visibleSince:0);};
 const feedbackContext=():FeedbackContext=>({device:innerWidth<768?'mobile':'desktop',minutes:Math.round(visibleMs()/60000),structures:visit.current.structures.size});
 // Returns whether the choice was really stored: if it can't be remembered, the card isn't shown at all (no repeat asks).
 const markFeedback=(state:'shown'|'dismissed'|'sent')=>{try{localStorage.setItem(FEEDBACK,JSON.stringify({state,at:new Date().toISOString().slice(0,10)}));return !!localStorage.getItem(FEEDBACK);}catch{return false;}};
 useEffect(()=>{const input=()=>{lastInput.current=performance.now();};for(const e of ['pointerdown','wheel','keydown'])addEventListener(e,input,{capture:true,passive:true});return()=>{for(const e of ['pointerdown','wheel','keydown'])removeEventListener(e,input,{capture:true});};},[]);
 // Local dev only (`npm run dev`, then ?feedback_preview): show the card at once to review it. Not in production builds.
 useEffect(()=>{if(import.meta.env.DEV&&atlas&&new URLSearchParams(location.search).has('feedback_preview'))setFeedbackPrompt(true);},[atlas]);
 useEffect(()=>{if(!atlas)return;let asked=true;try{asked=!!localStorage.getItem(FEEDBACK);}catch{}if(asked)return;
  // The marker is read again on every check, so a card shown (or sent, or dismissed) in another tab stops this one too.
  const t=setInterval(()=>{try{if(localStorage.getItem(FEEDBACK)){clearInterval(t);return;}}catch{clearInterval(t);return;}
   const v=visit.current,acted=lastInput.current>0||v.structures.size>0||v.systems.size>0||v.searches>0;
   if(!usable.current||!acted||!calm.current||visibleMs()<180000||performance.now()-lastInput.current<4000)return;
   clearInterval(t);if(!markFeedback('shown'))return;setFeedbackPrompt(true);track('feedback_prompt_shown',{seconds:secondsBucket(visibleMs()/1000)});},5000);
  return()=>clearInterval(t);},[atlas]);
 calm.current=!panel&&!about&&!lighting&&!details&&!entryTip&&!featureTip&&!scalpel&&!peelList&&!intro;
 // Picked from search: the rest of the body turns to glass so the structure shows wherever it sits (until Learn more,
 // another pick, or closing).
 const [seeThrough,setSeeThrough]=useState(false);
 const choose=(c:Concept,source:string,more:Params={})=>{if(scalpel)closeScalpel(source);setSeeThrough(source==='search');visit.current.structures.add(c.id);track('structure_selected',{...more,source,structure_id:c.id,system_id:parts.get(c.elements[0])?.system??'concept',count:bucket(c.elements.length)});setChosen(c);setState(s=>({...s,selected:c.elements,isolate:false,rotate:false,look:undefined,pinMesh:undefined}));setDetails(true);setPanel(null);};
 useEffect(()=>{if(!atlas)return;return registerAtlasTools(atlas,c=>flushSync(()=>choose(c,'agent')));},[atlas]);
 const choosePart=(id:string,source:string,more:Params={})=>{const p=parts.get(id);if(!p)return;if(scalpel)closeScalpel(source);setSeeThrough(false);visit.current.structures.add(id);track('structure_selected',{...more,source,structure_id:id,system_id:p.system,count:1});setChosen({id:p.conceptId,name:p.name,elements:[id]});setState(s=>({...s,selected:[id],isolate:false,rotate:false,look:undefined,pinMesh:undefined}));setDetails(true);setPanel(null);};
 const toggle=(id:SystemId)=>{setSeeThrough(false);visit.current.systems.add(id);track('system_toggled',{system_id:id,visible:state.visible.includes(id)?0:1});setDetails(false);setState(s=>({...s,selected:[],isolate:false,visible:s.visible.includes(id)?s.visible.filter(x=>x!==id):[...s.visible,id]}));};
 const reset=()=>{track('view_reset');restoreAll('reset');closeScalpel('reset');setState(s=>({...initial,visible:DEFAULT_VISIBLE,reset:s.reset+1}));setChosen(null);setDetails(false);setPanel(null);};
 // Back where the tab was left (a reload, or the browser restoring the tab): the systems, the structure and how it was
 // open, then its feature and the card's tab once they can be shown. It replaces the address's own structure, which
 // is older. Nothing is counted as a pick: the visitor didn't choose again.
 const placed=useRef(false),poseRef=useRef<(()=>Pose|null)|null>(null),restoreTab=useRef<CardTab|null>(null),[restorePin,setRestorePin]=useState<string|null>(null);
 useEffect(()=>{if(!atlas||placed.current)return;placed.current=true;if(!place)return;
  const ids=place.selected.filter(id=>parts.has(id)),visible=place.visible.filter(id=>SYSTEMS.some(s=>s.id===id)),first=parts.get(ids[0]);
  const c=first?atlas.concepts.find(x=>x.id===place.chosen)??{id:first.conceptId,name:first.name,elements:[first.id]}:null;
  setState(s=>({...s,visible,view:place.view,selected:c?ids:[],isolate:!!c&&place.isolate}));setPeeled(place.peeled.filter(id=>parts.has(id)));
  setFocusOptions(o=>({...o,...Object.fromEntries(Object.entries(place.focus).filter(([k,v])=>k in o&&typeof v==='boolean'))}));
  if(c){setChosen(c);setDetails(true);setSeeThrough(place.glass&&!place.isolate);visit.current.structures.add(c.id);if(place.isolate){restoreTab.current=place.tab==='parts'?'parts':null;setRestorePin(place.pin);}}
  track('place_restored',{arrival:arrival(),mode:!c?'body':!place.isolate?'peek':place.pin?'feature':'focus',structure_id:c?.id??''});},[atlas]);
 useEffect(()=>{if(!restorePin||!shown.pins.length&&!shown.error)return;if(shown.pins.some(p=>p.id===restorePin))setSelectedPin(restorePin);setRestorePin(null);},[restorePin,shown.pins,shown.error]);
 useEffect(()=>{if(!atlas||place)return;const q=new URLSearchParams(location.search),id=linkedStructure();if(!id)return;const c=atlas.concepts.find(x=>x.id===id);if(c)choose(c,'link');else if(parts.has(id))choosePart(id,'link');else return;if(q.get('isolate')!=='0')setState(s=>({...s,isolate:true,explode:0}));},[atlas]);
 const failed=(message:string)=>{setError(message);loadDone();if(/WebGL/.test(message))track('renderer_failed',{reason:'webgl'});else if(/paused/.test(message))track('renderer_failed',{reason:'context_lost'});else track('atlas_download_failed',{stage:'models'});};
 const closeLighting=()=>{track('lighting_closed',{custom:isDefaultLight(light)?0:1});setLighting(false);};
 const toggleLighting=()=>{if(lighting){closeLighting();return;}track('lighting_opened');setPanel(null);setLighting(true);};
 const openAbout=(source:'top_bar'|'footer')=>{track('about_opened',{source:appBadge?`${source}_badge`:source});if(appNews){setAppNews(false);setAppFresh(true);try{localStorage.setItem(APP_SEEN,'1');}catch{}}setDetails(false);setPanel(null);setAbout(true);};
 const playClicked=()=>track('play_clicked',{source:'about',platform});
 const openPanel=(next:'layers'|'search')=>{if(panel!==next)track(next==='search'?'search_opened':'display_toggled',next==='search'?{method:'pill'}:{setting:'systems_panel',on:1});setDetails(false);setPanel(p=>p===next?null:next);};
 const phone=useMedia(PHONE),sideways=useMedia(LANDSCAPE),loaded=viewReady||progress===100,chromeReady=outerIn||loaded||!!error;
 // On <html> too, so sheets and dialogs (rendered outside <main>) take the phone layout.
 useEffect(()=>{document.documentElement.classList.toggle('is-phone',phone);},[phone]);
 // "All" is the default view: every system but the body surface, which would hide everything else.
 // The structure card: peek after a tap, focus after Learn more (isolated), feature once a part is open.
 const [returning,setReturning]=useState(false),[linkedReady,setLinkedReady]=useState(false),[sheetRest,setSheetRest]=useState(0),[cardMini,setCardMini]=useState(false);
 const [tab,setTab]=useState<CardTab>('about'),[hoverPin,setHoverPin]=useState<string|null>(null);
 const [focusOptions,setFocusOptions]=useState<Record<FocusToggle,boolean>>({neighbours:true,labels:true,behind:true});
 const mode:CardMode|null=!(details&&selectedParts.length>0)?null:!state.isolate?'peek':draft?'place':pin?'feature':contributing?'contribute':'focus';
 // A structure link opens in focus, but its chrome waits until that structure has loaded (the bar under the wordmark shows the way).
 const linkWaiting=linked.length>0&&!linkedReady&&!viewReady;
 const focused=(mode==='focus'||mode==='feature'||mode==='contribute'||mode==='place')&&!linkWaiting;
 useEffect(()=>{setTab('about');setHoverPin(null);},[state.selected]);
 useEffect(()=>{if(restoreTab.current&&state.selected.length){setTab(restoreTab.current);restoreTab.current=null;}},[state.selected]);
 // The place is kept as it changes, and once more with the camera when the page is hidden (a reload hides it first).
 const keep=()=>{if(!placed.current)return;const p:Place={visible:state.visible,view:state.view,chosen:chosen?.id??null,selected:details||state.isolate?state.selected:[],isolate:state.isolate,glass:seeThrough,pin:selectedPin,tab,focus:focusOptions,pose:poseRef.current?.()??null,peeled};keepPlace(p);};
 const keepRef=useRef(keep);keepRef.current=keep;
 useEffect(keep,[atlas,state.visible,state.view,state.selected,state.isolate,details,chosen,seeThrough,selectedPin,tab,focusOptions,peeled]);
 useEffect(()=>{const hidden=()=>{if(document.visibilityState==='hidden')keepRef.current();},leave=()=>keepRef.current();document.addEventListener('visibilitychange',hidden);addEventListener('pagehide',leave);return()=>{document.removeEventListener('visibilitychange',hidden);removeEventListener('pagehide',leave);};},[]);
 const clearing=useRef(0);
 const mid=useMedia('(min-width: 768px) and (max-width: 1099px)');
 // Back to the body: the card and pins leave, the camera returns, and the structure keeps its tint for 1.2 s.
 // Leaving a structure for the body, and how (`method`): the card's button, the Back button, Esc or a drag down. Calls
 // that aren't the visitor's own (no method) send nothing.
 // Half of desktop pickers click a part twice (BigQuery, 2-4 Nov): a tap on the part that is already open means
 // "tell me more", so it opens Learn more, and in focus it keeps focus instead of dropping back to the body.
 // The glide into focus moves parts under the pointer, so a third click right after (a double-click on top of a
 // first pick) is ignored instead of picking whatever slid there.
 const tapQuiet=useRef(0);
 const tapPart=(id:string)=>{if(askQuiz.current){const q=askQuiz.current,hit=q.ids.includes(id);askChat.quizResult(q.turn,hit?'right':'wrong');track('ask_quiz_tapped',{right:hit?1:0});if(hit){askQuiz.current=null;choosePart(id,'quiz');}return;}if(performance.now()<tapQuiet.current)return;if(details&&state.selected.length===1&&state.selected[0]===id){if(!state.isolate){tapQuiet.current=performance.now()+600;learnMore('tap_again');}return;}choosePart(id,'tap');};
 const backToBody=(method?:string)=>{if(method)track('structure_closed',{mode:mode??'focus',method});setSeeThrough(false);setSelectedPin(null);setDetails(false);setState(s=>({...s,isolate:false}));setReturning(true);const token=++clearing.current;setTimeout(()=>{if(clearing.current===token)setReturning(false);},1100);setTimeout(()=>{if(clearing.current===token)setState(s=>s.isolate?s:{...s,selected:[]});},2050);};
 const closeCard=(method='button')=>{if(focused){backToBody(method);return;}track('structure_closed',{mode:mode??'peek',method});setSeeThrough(false);setDetails(false);setState(s=>({...s,selected:[],isolate:false}));};
 const closeFeature=(method:string)=>{setSelectedPin(null);setTab('parts');track('feature_closed',{method});};
 const closeContribute=(method:string)=>{setContributing(false);track('contribute_closed',{method});};
 const closeSystems=(method:string)=>{setPanel(null);track('display_toggled',{setting:'systems_panel',on:0,method});};
 const closeAbout=(method:string)=>{setAbout(false);track('about_closed',{method});};
 const learnMore=(method='button')=>{track('structure_isolated',{isolated:1,system_id:selected?.system??'concept',source:'learn_more',method,xray:seeThrough?1:0});setState(s=>({...s,isolate:true,explode:0,rotate:false}));};
 const toggleFocus=(k:FocusToggle)=>{setFocusOptions(o=>{track('display_toggled',{setting:k,on:o[k]?0:1});return {...o,[k]:!o[k]};});};
 // The scalpel. Picking it up closes a peeked structure and brings an exploded body back together (it peels the body as
 // it stands); choosing a structure, exploding, Reset, Esc, Done or the button put it down. Peeled parts stay peeled.
 const openScalpel=(method:string)=>{if(scalpel)return;
  if(details&&selectedParts.length)track('structure_closed',{mode:mode??'peek',method:'scalpel'});
  setSeeThrough(false);setDetails(false);setPanel(null);setState(s=>({...s,selected:[],isolate:false,explode:0,rotate:false}));
  setScalpel(true);setScalpelFresh(false);markUsed();visit.current.scalpel=true;scalpelRun.current={at:performance.now(),peels:0,singles:0};
  track('scalpel_opened',{method,count:bucket(peeled.length)});};
 const closeScalpel=(method:string)=>{if(!scalpel)return;setScalpel(false);setPeelList(false);const r=scalpelRun.current;
  track('scalpel_closed',{method,peels:bucket(r.peels),misses:bucket(r.singles),seconds:secondsBucket((performance.now()-r.at)/1000),count:bucket(peeled.length)});};
 // `index`: this peel's place in the visit (1 for the first); events stop after 200 peels a visit.
 const peelPart=(id:string,method:string)=>{const p=parts.get(id);if(!p||peeled.includes(id))return;setPeeled(l=>l.includes(id)?l:[...l,id]);
  scalpelRun.current.peels++;visit.current.peels++;if(++peelsSent.current<=200)track('part_peeled',{method,structure_id:id,system_id:p.system,count:bucket(peeled.length+1),index:peelsSent.current});};
 const restorePart=(id:string,method:string)=>{if(!peeled.includes(id))return;const n=peeled.length-1;setPeeled(l=>l.filter(x=>x!==id));if(!n)setPeelList(false);
  track('part_restored',{method,structure_id:id,system_id:parts.get(id)?.system??'',count:bucket(n)});};
 const restoreAll=(method:string)=>{if(!peeled.length)return;track('peel_all_restored',{method,count:bucket(peeled.length)});setPeeled([]);setPeelList(false);};
 const undoPeel=(method:string)=>{const last=peeled[peeled.length-1];if(last)restorePart(last,method);};
 const togglePeelList=(source:string)=>{if(peelList){setPeelList(false);return;}if(!peeled.length)return;track('peel_list_opened',{source,count:bucket(peeled.length)});setPeelList(true);};
 const peeledItems=peeled.map(id=>({id,name:parts.get(id)?.name??id}));
 // Ask AnatomyGo (docs/ask/README.md), behind ?ask=1 (kept for the tab; ?ask=0 drops it) or the site flag "ask". The tutor
 // moves the model through `viewer`, which calls the same functions a visitor's taps do; askNow keeps it on the latest
 // render's state, since the actions arrive while the answer streams.
 const askWanted=useMemo(()=>{const q=new URLSearchParams(location.search).get('ask');try{if(q!==null)sessionStorage.setItem('anatomygo.ask',q==='0'?'0':'1');return sessionStorage.getItem('anatomygo.ask')==='1';}catch{return q==='1';}},[]);
 const askFlag=useFlag('ask',!askWanted),askOn=askWanted||askFlag;
 const [askOpen,setAskOpen]=useState(false),[askRest,setAskRest]=useState(0);
 const askNow=useRef({atlas,parts,state,peeled,shown,selectedPin,choose,choosePart,peelPart,restorePart,reset});
 askNow.current={atlas,parts,state,peeled,shown,selectedPin,choose,choosePart,peelPart,restorePart,reset};
 const askQuiz=useRef<{ids:string[];turn:number}|null>(null),askProbe=useRef<((ids:string[])=>string[])|null>(null);
 const viewer=useMemo<Viewer>(()=>{
  const now=()=>askNow.current;
  const same=(a:string[],b:string[])=>a.length===b.length&&a.every(x=>b.includes(x));
  const conceptOf=(ids:string[])=>now().atlas?.concepts.find(c=>same(c.elements,ids));
  const nameOf=(ids:string[])=>capitalise(conceptOf(ids)?.name??now().parts.get(ids[0])?.name??'this part');
  // A search pick (peek), then Learn more if isolated: one structure, every one of its meshes.
  const pick=(ids:string[],isolate:boolean,label?:string)=>{const c=now(),k=conceptOf(ids);
   if(k)c.choose(k,'ask');else if(ids.length===1)c.choosePart(ids[0],'ask');else c.choose({id:ids[0],name:label?displayName(label):nameOf(ids),elements:ids},'ask');
   setState(s=>isolate?{...s,isolate:true,explode:0,rotate:false}:{...s,look:ids});};
  // Pins show on one isolated mesh; they arrive from the network, so wait (5 s at most) for that mesh's list.
  const pinsOn=async(mesh:string)=>{const until=performance.now()+5000;
   while(performance.now()<until){const c=now(),on=c.state.isolate&&(c.state.selected.length===1?c.state.selected[0]===mesh:c.state.pinMesh===mesh);
    if(on&&(c.shown.pins.length||c.shown.error))return c.shown.error?null:c.shown.pins;await new Promise(r=>setTimeout(r,100));}
   const c=now();return c.state.selected.includes(mesh)?c.shown.pins:null;};
  // Pins of one mesh: inside the whole already in focus (the whole stays on screen), else that mesh on its own.
  const focusMesh=(mesh:string)=>{const c=now();if(c.state.selected.length>1&&c.state.selected.includes(mesh))setState(s=>({...s,isolate:true,explode:0,rotate:false,pinMesh:mesh}));else pick([mesh],true);};
  const kindOf=(p:PublishedPin)=>{const s=JSON.stringify(p.shape??'');return s.includes('"origin"')?'origin':s.includes('"insertion"')?'insertion':/^origins?\b/i.test(p.label)?'origin':/^insertions?\b/i.test(p.label)?'insertion':'landmark';};
  return {
   ready:()=>!!now().atlas,
   // Nothing selected but the camera still framed on what Ask showed (after a peel): that is what "it" means.
   scene:()=>{const c=now(),sel=c.state.selected.length?c.state.selected:(c.state.look??[]);return {visible:c.state.visible.slice(0,15),selected:sel.slice(0,400),isolate:c.state.isolate,peeled:c.peeled.slice(-200),pin:c.selectedPin};},
   nameOf,
   otherSide:ids=>{const n=nameOf(ids).toLowerCase(),side=/\b(right|left)\b/.exec(n);if(!side)return null;const want=n.replace(/\b(right|left)\b/,side[1]==='right'?'left':'right'),c=now().atlas?.concepts.find(x=>x.name.toLowerCase()===want);return c?c.elements:null;},
   show:(ids,label)=>pick(ids,false,label),
   isolate:(ids,label)=>pick(ids,true,label),
   probe:ids=>askProbe.current?.(ids)??[],
   quiz:ids=>{const c=now();for(const id of ids)if(c.peeled.includes(id))c.restorePart(id,'ask');setDetails(false);setSelectedPin(null);setState(s=>({...s,selected:[],isolate:false,look:ids}));},
   ghost:on=>setFocusOptions(o=>({...o,neighbours:on})),
   only:systems=>{setDetails(false);setState(s=>({...s,visible:systems,selected:[],isolate:false}));},
   // The scene never peels what is selected: let go of it first (the camera's look stays), then peel.
   peel:ids=>{const c=now();if(c.state.selected.some(id=>ids.includes(id))){setDetails(false);setSelectedPin(null);setState(st=>({...st,selected:[],isolate:false}));}for(const id of ids)c.peelPart(id,'ask');},
   restore:ids=>{for(const id of ids)now().restorePart(id,'ask');},
   reset:()=>now().reset(),
   openPins:async(mesh,kinds)=>{focusMesh(mesh);const pins=await pinsOn(mesh);if(!pins)return null;setTab('parts');
    const want=kinds.filter(k=>k!=='all'),match=pins.filter(p=>!want.length||(want as string[]).includes(kindOf(p))),one=want.length===1&&match.length===1?match[0]:null;
    if(one)setSelectedPin(one.id);return {count:match.length,opened:one?{id:one.id,label:one.label}:null};},
   openPin:async(mesh,pin)=>{focusMesh(mesh);const p=(await pinsOn(mesh))?.find(x=>x.id===pin);if(!p)return null;setSelectedPin(p.id);return {label:p.label};},
  };
 },[]);
 // Signed in: 15 questions a day instead of 3. The function checks this token with Supabase Auth itself.
 const askToken=useRef<string|null>(null);askToken.current=session?.access_token??null;
 const askChat=useAsk(viewer,askOn,()=>askToken.current,session?.access_token??null);
 // Entry points (app/ask/entry.ts): the toolbar button's New dot until Ask is first opened, and the phone pill once
 // this device has met Ask (the launch card seen, or the panel opened).
 const [askEntry,setAskEntry]=useState(()=>askEntryMemory()),askLive=askOn&&askChat.status==='on';
 const openAsk=(q:string|null,source:string)=>{setPanel(null);if(!askEntry.opened){markAskOpened();setAskEntry(askEntryMemory());}if(!askOpen){askChat.opened(source);askChat.refresh();}setAskOpen(true);track('ask_opened',{source});if(q)void askChat.send(q,source);};
 const closeAsk=()=>{askChat.closed();setAskOpen(false);track('ask_closed',{turns:bucket(askChat.turns.length)});};
 // "Quiz me": the next tap on the model is the answer, while the panel is open.
 useEffect(()=>{const t=askChat.turns.at(-1);askQuiz.current=askOpen&&t?.quiz?.result==='waiting'?{ids:t.quiz.ids,turn:t.id}:null;},[askChat.turns,askOpen]);
 // Esc closes the Peeled list, else puts the scalpel down (before any other Esc). Ctrl/Cmd+Z puts back the last part.
 useEffect(()=>{const key=(e:KeyboardEvent)=>{
  const typing=e.target instanceof HTMLInputElement||e.target instanceof HTMLTextAreaElement;
  if(e.key==='Escape'){if(peelList){e.stopImmediatePropagation();setPeelList(false);return;}if(scalpel&&!panel&&!lighting&&!about){e.stopImmediatePropagation();closeScalpel('escape');}return;}
  if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='z'&&!typing&&(scalpel||peelList)&&peeled.length){e.preventDefault();undoPeel('undo_key');}};
  addEventListener('keydown',key,{capture:true});return()=>removeEventListener('keydown',key,{capture:true});});
 useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key!=='Escape'||panel||lighting)return;if(about){closeAbout('escape');return;}if(mode==='place'){cancelDraft();}else if(mode==='feature'){closeFeature('escape');}else if(mode==='contribute'){closeContribute('escape');}else if(focused)backToBody('escape');else if(mode==='peek')closeCard('escape');};addEventListener('keydown',key);return()=>removeEventListener('keydown',key);});
 const KIND:Record<string,string>={skeletal:'Bone',muscular:'Muscle',arterial:'Artery',venous:'Vein'};
 const side=chosen?/\bleft\b/i.test(chosen.name)?'Left':/\bright\b/i.test(chosen.name)?'Right':null:null;
 const counterpart=(()=>{if(!atlas||!selected||selectedParts.length!==1||!side)return null;const want=selected.name.replace(/\b(Left|Right|left|right)\b/,w=>({Left:'Right',Right:'Left',left:'right',right:'left'} as Record<string,string>)[w]);const p=atlas.parts.find(x=>x.name===want);return p?{id:p.id,name:p.name}:null;})();
 const facts:CardFacts|null=chosen&&selected?{kind:kindOf(chosen.name,selected.system,KIND[selected.system]??system?.name??'Structure'),title:capitalise(chosen.name),description:explanation(chosen.name,selected.system),curated:!!EXPLANATIONS[chosen.name.toLowerCase()],system:system?.name??'Anatomy',side,pieces:selectedParts.length,features:featureCounts?featureCounts.pinned:null,reference:chosen.id}:null;
 const pinHref=(p:{proposal?:string})=>`/playground/?structure=${encodeURIComponent(selected?.id??'')}${p.proposal?`&pin=${encodeURIComponent(p.proposal)}`:''}&from=home_pin`;
 const systemIds=DEFAULT_VISIBLE.filter(id=>activeSystems.some(s=>s.id===id));
 // What the body shows, sent with every event (`layers`), so an action can be read against it: a bone tapped once the
 // muscles are hidden. A preset by its name, one system as only_<id>, the body without its muscles as no_muscles.
 // Set while rendering, so an event sent from an effect in the same update already carries it. Until the atlas index
 // is in, the systems are the default ones.
 const layers=(()=>{const v=state.visible,all=systemIds.length?systemIds:DEFAULT_VISIBLE,preset=presetOf(v,all);if(preset)return preset;if(!v.length)return 'none';if(v.length===1)return `only_${v[0]}`;
  const rest=all.filter(id=>id!=='muscular');return rest.length===v.length&&rest.every(id=>v.includes(id))?'no_muscles':'custom';})();
 setContext({layers,peeled:bucket(peeled.length)});
 const applyPreset=(p:Preset)=>{setSeeThrough(false);track('preset_applied',{preset:p});setDetails(false);setState(s=>({...s,selected:[],isolate:false,visible:presetSystems(p,systemIds)}));};
 const showOnly=(id:SystemId)=>{track('preset_applied',{preset:'only',system_id:id});setDetails(false);setState(v=>({...v,visible:[id],isolate:false,selected:[]}));};
 const explodeTo=(value:number)=>{if(scalpel&&value>0)closeScalpel('explode');if(!exploded.current){exploded.current=true;track('explode_used');}setState(s=>{if(s.explode<=.8&&value>.8)preExplodeView.current=s.view;const view=s.explode>.8&&value<=.8?preExplodeView.current??s.view:value>.8?'front':s.view;return {...s,explode:value,view,rotate:false};});};
 const setView=(v:View)=>{track('camera_view',{view:v});setState(s=>({...s,view:v,reset:s.reset+1,rotate:false}));};
 // The theme button: the whole page eases to the other theme in one cross-fade (a View Transition where the browser has one).
 const toggleTheme=()=>{const next=dark?'light':'dark';track('appearance_changed',{mode:next});const apply=()=>flushSync(()=>setAppearance(next));const doc=document as Document&{startViewTransition?:(cb:()=>void)=>unknown};if(doc.startViewTransition&&!matchMedia('(prefers-reduced-motion: reduce)').matches)doc.startViewTransition(apply);else apply();};
 // Search: rows from search/, picks open here. A structure opens one side of a pair (the side typed, else the one
 // used last); a feature opens its structure on that pin; a system row shows only that system.
 const search=useSearch(atlas,query,panel==='search',phone?'phone':'website');
 const searchWords=(()=>{const r=search.matched?.rescue;if(r&&(r.kind==='typo'||r.kind==='layout'))return r.shown.split(' ');const q=search.matched?.query;return q?[...q.raw,...q.match]:[];})();
 const chooseRow=(row:Row,at:number)=>{
  visit.current.searches++;search.picked();
  const list=row.kind==='starter'?'start_with':row.kind==='recent'?'recent':row.kind==='feature'?'features':row.kind==='system'?'systems':'results';
  const pick:Params={list,index:at+1,row_type:row.kind,rescue:search.panel?.rescueKind??'none',...(row.kind==='starter'?{order:SHUFFLE_STARTERS?'shuffled':'fixed'}:{})};
  track('search_performed',{...pick,query_kind:queryKind(query),result_count:bucket(search.panel?.rows.length??0),...(atlas?{search_terms:searchTerms(query,atlas)}:{})});
  if(row.system){setPanel(null);if(row.system.kind==='organs')applyPreset('organs');else showOnly(row.system.id);return;}
  if(row.feature){
   // The same feature on the side used last (or typed), when the pin exists on both.
   const f=row.sides?.[search.matched?.query.side??lastSide()]??row.feature,p=parts.get(f.mesh);if(!p)return;
   const s=sideOf(p.name);if(s)rememberSide(s);
   if(row.entry)remember(row.entry.key);
   choosePart(f.mesh,'search',pick);setState(v=>({...v,isolate:true,explode:0,rotate:false,visible:v.visible.includes(p.system)?v.visible:[...v.visible,p.system]}));setWantPin(f.id);return;
  }
  if(!row.entry)return;
  const c=conceptFor(row.entry,search.matched?.query.side,lastSide()),s=sideOf(c.name);if(s)rememberSide(s);
  remember(row.entry.key);choose(c,'search',pick);
  // A result whose system is hidden switches that system back on.
  setState(v=>v.visible.includes(row.entry!.system)?v:{...v,visible:[...v.visible,row.entry!.system]});
 };
 const tap=coarse?'Tap':'Click',inspecting=details&&selectedParts.length>0;
 // Body chrome waits for the camera to land after Back; focus chrome arrives as the Learn more move lands.
 const bodyDelay=returning?.75:0,focusDelay=phone?.7:.8;
 const sceneState={...state,seeThrough:seeThrough&&state.selected.length>0&&state.explode<.05,inspectorOpen:inspecting,neighbours:focusOptions.neighbours,behind:focusOptions.behind,labels:(!focusOptions.labels?'off':mode==='focus'&&tab==='about'?'soft':'full') as 'off'|'soft'|'full',hoverPin,frame:`${mode}:${tab}:${focused?1:0}:${phone?sheetRest:0}:${cardMini?1:0}:${askOpen?askRest:0}`};
 const hintId=scalpel?'scalpel':state.explode>.8?'pan':inspecting?'switch':'learn';
 const peeledShown=state.isolate?0:peeled.filter(id=>{const p=parts.get(id);return !!p&&state.visible.includes(p.system)&&!state.selected.includes(id);}).length;
 const systemsBody=<SystemsBody systems={activeSystems} allSet={systemIds} counts={counts} visible={state.visible} shown={visibleCount-peeledShown} peeled={peeled.length} explode={state.explode} onPreset={applyPreset} onToggle={toggle} onOnly={showOnly} onExplode={explodeTo}/>;
 const aboutPages={
  about:<div className="about-copy">
   <p className="t-body">A free 3D atlas of the adult male body: 2,234 parts to explore, isolate and pin.</p>
   {PLAY_PUBLIC?<section className={`tile app-card ${appFresh?'is-fresh':''}`} aria-labelledby="app-card-title">
   <div className="app-card-head"><img src="/app-icon.png" alt="" width={48} height={48}/><div><h3 id="app-card-title" className="t-body">AnatomyGo for Android{appFresh&&<b className="new-tag">New</b>}</h3><p className="t-meta">Works offline. No account.</p></div></div>
   {platform==='ios'?<p className="t-meta app-card-note">Android only for now.</p>
   :coarse||platform==='android'?<a className="btn-accent app-card-cta" href={playUrl('site')} target="_blank" rel="noreferrer" onClick={playClicked}>Get it on Google Play<ArrowUpRight size={16}/></a>
   :<div className="app-card-qr"><img src="/app-qr.svg" alt="QR code for AnatomyGo on Google Play" width={104} height={104}/><div><strong className="t-body">Scan with your Android phone</strong><a className="link-mint" href={playUrl('site')} target="_blank" rel="noreferrer" onClick={playClicked}>Or open Google Play <ArrowUpRight size={13}/></a></div></div>}
  </section>:undefined}
   <p className="t-meta">For learning, not for diagnosis or surgery.</p>
   <p className="t-meta about-credits">Anatomy: BodyParts3D © DBCLS (<a href="https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html" target="_blank" rel="noreferrer">CC BY 4.0</a>) · Viewer: Human Atlas (<a href="/human-atlas-license.txt" target="_blank" rel="noreferrer">MIT</a>) · <a href="/privacy/" target="_blank" rel="noreferrer">Privacy</a> · <a href="/terms/" target="_blank" rel="noreferrer">Terms</a></p>
  </div>,
  feedback:<div className="about-copy">
   <section className="feedback-about" aria-label="Feedback"><p className="t-body2">What helped, what didn’t, what’s missing?</p>
    {aboutFeedback?<FeedbackForm source="about" context={feedbackContext} onSent={()=>markFeedback('sent')}/>:<button type="button" className="btn-quiet feedback-open" onClick={()=>{setAboutFeedback(true);track('feedback_opened',{ui_source:'about'});}}>Write feedback</button>}</section>
   <div className="stats-choice"><span className="t-body">Share usage statistics<small className="t-meta">Visits, features used and load speed. Searches keep only anatomy words, plus the words of searches that find nothing.</small></span><Switch checked={stats} onCheckedChange={on=>{setStats(on);setStatsEnabled(on);}} aria-label="Share usage statistics"/></div>
  </div>,
 };

 // A newer build is live (app/update.ts): offered on laptops and tablets, where tabs stay open for days, at a moment
 // that breaks nothing (no pin half placed, no dialog open). Later holds until the next release.
 const newBuild=useNewVersion(import.meta.env.DEV&&new URLSearchParams(location.search).has('update_preview')),[updateLater,setUpdateLater]=useState<string|null>(null);
 const updateOffer=newBuild&&newBuild!==updateLater&&!phone&&mode!=='place'&&!ask&&!act&&!review&&!feedbackPrompt?newBuild:null;
 useEffect(()=>{if(updateOffer)track('update_offered',{seconds:secondsBucket(performance.now()/1000)});},[updateOffer]);
 // The New card (app/peel.ts introDue): once per device, new or returning, when the body has settled and nothing is
 // open or being done (no input for 3 s, 8 s of visible time). Local dev: ?peel_intro shows it at once.
 const introReady=useRef(false);introReady.current=settled&&!scalpel&&!feedbackPrompt&&!updateOffer&&!ask&&!act&&!review&&!error&&calm.current;
 useEffect(()=>{if(!atlas)return;
  if(import.meta.env.DEV&&new URLSearchParams(location.search).has('peel_intro')){const t=setInterval(()=>{if(introReady.current){clearInterval(t);setIntro(true);}},500);return()=>clearInterval(t);}
  if(!introDue(peelMem))return;
  const t=setInterval(()=>{if(launchCard.current||askIntroWanted.current)return;if(!introReady.current||!usable.current||visibleMs()<8000||performance.now()-lastInput.current<3000)return;clearInterval(t);
   // Read again now: another tab may have shown it (or the scalpel been used) since this page loaded.
   if(!introDue(peelMemory())||!markIntro('shown'))return;launchCard.current=true;introAt.current=performance.now();setIntro(true);
   track('peel_intro_shown',{visitor:visitorKind(peelMem),seconds:secondsBucket(visibleMs()/1000)});},2000);
  return()=>clearInterval(t);},[atlas]);
 // `visitor`: first or returning; `seconds`: on shown, the visible time before it came; on a choice, how long it was read.
 const introAt=useRef(0),introSeconds=()=>secondsBucket((performance.now()-introAt.current)/1000);
 const tryIntro=()=>{markIntro('tried');track('peel_intro_accepted',{visitor:visitorKind(peelMem),seconds:introSeconds()});openScalpel('intro');};
 const laterIntro=(method:string)=>{setIntro(false);markIntro('later');track('peel_intro_dismissed',{method,visitor:visitorKind(peelMem),seconds:introSeconds()});};
 // Ask's launch card (app/ask/entry.ts): once per device, under the same quiet conditions as the scalpel's, with nothing
 // else open and questions left. It goes first: the scalpel's card waits for a later visit. Local dev: ?ask_intro.
 const [askIntro,setAskIntro]=useState(false),launchCard=useRef(false),askIntroAt=useRef(0);
 const askIntroWanted=useRef(false);askIntroWanted.current=askLive&&!askChat.needsSignIn&&askIntroDue(askEntry);
 const askIntroReady=useRef(false);askIntroReady.current=introReady.current&&askLive&&!askChat.needsSignIn&&!askOpen&&!panel&&!intro&&!mode;
 useEffect(()=>{if(!atlas||!askLive)return;
  const dev=import.meta.env.DEV&&new URLSearchParams(location.search).has('ask_intro');
  if(!dev&&!askIntroDue(askEntryMemory()))return;
  const t=setInterval(()=>{if(launchCard.current&&!dev)return clearInterval(t);if(!askIntroReady.current)return;
   if(!dev&&(!usable.current||visibleMs()<8000||performance.now()-lastInput.current<3000))return;clearInterval(t);
   if(!dev&&(!askIntroDue(askEntryMemory())||!markAskIntro('shown')))return;launchCard.current=true;askIntroAt.current=performance.now();setAskIntro(true);setAskEntry(askEntryMemory());
   track('ask_intro_shown',{visitor:visitorKind(peelMem),seconds:secondsBucket(visibleMs()/1000)});},dev?500:2000);
  return()=>clearInterval(t);},[atlas,askLive]);
 const askIntroSeconds=()=>secondsBucket((performance.now()-askIntroAt.current)/1000);
 const askFromIntro=(q:string,source:'intro'|'intro_chip')=>{setAskIntro(false);markAskIntro('asked');setAskEntry(askEntryMemory());track('ask_intro_accepted',{ui_source:source,seconds:askIntroSeconds()});openAsk(q,source);};
 const laterAskIntro=(method:string)=>{setAskIntro(false);markAskIntro('later');setAskEntry(askEntryMemory());track('ask_intro_dismissed',{method,seconds:askIntroSeconds()});};
 const askTool=askLive?<AskTool open={askOpen} fresh={!askEntry.opened} onToggle={()=>askOpen?closeAsk():openAsk(null,'toolbar')}/>:null;
 const askPill=phone&&askLive&&askMet(askEntry)&&!askChat.needsSignIn&&!scalpel&&!lighting&&!askOpen&&state.explode<=.8;
 const scalpelTools=<ScalpelTools on={scalpel} count={peeled.length} fresh={scalpelFresh} listOpen={peelList} onToggle={()=>scalpel?closeScalpel('button'):openScalpel('button')} onCount={()=>togglePeelList('dock')} onUndo={()=>undoPeel('undo')}/>;
 return <LazyMotion features={domMax} strict><MotionConfig reducedMotion="user"><main className={`studio ${phone?'is-phone':'is-desk'} ${scalpel?'is-scalpel':''} ${peeled.length&&!focused?'has-peels':''}`}>
  {atlas&&<AnatomyScene startPose={place?.pose} poseRef={poseRef} probeRef={askProbe} peeled={peeled} scalpel={scalpel} onPeel={peelPart} onScalpelTap={t=>{if(t.kind==='single')scalpelRun.current.singles++;}} pins={scenePins} selectedPin={mode==='place'?null:selectedPin} onPinSelect={id=>{if(draft)return;if(id.startsWith('draft:')){const k=keptHere.find(x=>`draft:${x.request}`===id);if(k)resume(k);return;}selectPin(id,'model');setDetails(true);}}
   placing={mode==='place'&&draft?{anchor:draft.anchor,invalid:invalidTris}:null}
   onPlace={r=>{if('refused' in r){setRefused(r.refused);track('pin_refused',{reason:r.refused,practice:0});return;}setRefused(null);if(!r.moved)track('pin_placed',{kind:draft?.anchor?'moved':'placed',practice:0});setDraft(d=>d&&{...d,anchor:r.anchor});}} atlas={atlas} light={light} dark={dark} state={sceneState} onSelect={tapPart} onProgress={n=>{setProgress(n);load.current.progress=n;loadProgress(n);try{sessionStorage.setItem(LOADING,progressBucket(n));}catch{}if(n===100){setError('');if(!ready.current){ready.current=true;usable.current=true;try{sessionStorage.removeItem(LOADING);}catch{}track('atlas_ready',{duration_ms:Math.round(performance.now()),load_ms:loadMs(),...modelTransfer(storedChunks()),...deviceHints()});}}}} priority={linked} onLoadingTap={t=>{if(loadingTaps.current++<30)track('loading_tap',{result:t.result,progress:progressBucket(load.current.progress),...(t.waitMs===undefined?{}:{seconds:secondsBucket(t.waitMs/1000)}),...(t.reason?{reason:t.reason}:{})});}} onMilestone={m=>{if(m==='priority')setLinkedReady(true);else if(m==='view')setViewReady(true);else{usable.current=true;setOuterIn(true);loadDone();try{sessionStorage.removeItem(LOADING);}catch{}track('atlas_outer_ready',{arrival:arrival(),duration_ms:Math.round(performance.now()),load_ms:loadMs(),...modelTransfer(storedChunks()),...deviceHints()});}}} onPerf={p=>track('render_perf',{fps:fpsBucket(1000/p.frameMs),frame_ms:Math.round(p.frameMs*10)/10,render_ms:Math.round(p.renderMs*10)/10,...deviceHints()})} onError={failed}/>}
  <AnimatePresence>{lighting&&<LightPad key="light" light={light} onMove={setLight} onReset={()=>{track('lighting_reset');setLight(DEFAULT_LIGHT);}} onDone={closeLighting}/>}</AnimatePresence>
  {/* The header, with the intro also in web/index.html's first frame: keep the two in step. */}
  <header className="topbar" data-inset="top">
   <AnimatePresence initial={false} mode="popLayout">{focused
    ?mode==='place'?null:<m.div key="back" className="back-dock" initial={{opacity:0,y:-8}} animate={{opacity:1,y:0,transition:tween('out',.26,phone?.7:.15)}} exit={{opacity:0,transition:tween('in',.14)}}><BackButton esc={!phone&&mode==='focus'} label={phone&&mode==='feature'?facts?.title??'Back':phone?'Body':'Whole body'} onBack={()=>{if(phone&&mode==='feature')closeFeature('back');else backToBody('back');}}/></m.div>
    :<m.div key="mark" initial={{opacity:0}} animate={{opacity:1,transition:tween('out',.24)}} exit={{opacity:0,transition:tween('in',.18)}}><Wordmark compact={phone} progress={null}/></m.div>}</AnimatePresence>
   <p className="sr-only">A free 3D atlas of the human body, built from BodyParts3D. Explore, isolate and pin {atlas?atlas.parts.length.toLocaleString():'2,234'} bones, muscles, organs, vessels and nerves in your browser.</p>
   {!phone&&<Arrive ready={chromeReady&&!error&&!focused} delay={bodyDelay} edge="top" order={1} className="top-search"><SearchPill onOpen={()=>openPanel('search')} covered={panel==='search'}/></Arrive>}
   <AnimatePresence initial={false}>{phone&&focused?<Arrive key="focus-actions" ready delay={focusDelay} enter={.26} edge="top" order={0} className="top-actions focus-actions"><FocusPill compact view={state.view} options={focusOptions} onToggle={toggleFocus}/></Arrive>:<Arrive key="page-actions" ready={chromeReady&&!focused} delay={bodyDelay} edge="top" order={2} className="top-actions" role="group" aria-label="Page">
    <ThemeButton dark={dark} onToggle={toggleTheme}/>
    {phone
     ?<GlassButton icon={<Info size={18}/>} onClick={()=>openAbout('top_bar')} aria-label={appBadge?'About this atlas. New: the Android app':'About this atlas'}>{appBadge&&<span className="app-dot" aria-hidden="true"/>}</GlassButton>
     :<GlassButton label="About" onClick={()=>openAbout('top_bar')} aria-label={appBadge?'About this atlas. New: the Android app':'About this atlas'}>{appBadge&&<span className="app-dot" aria-hidden="true"/>}</GlassButton>}
   </Arrive>}</AnimatePresence>
  </header>
  {!phone&&<Arrive ready={chromeReady&&!error&&!focused&&!(mid&&inspecting)} delay={bodyDelay} edge="left" order={0} className="panel systems" data-inset={focused||(mid&&inspecting)?undefined:'left'} role="region" aria-label="Systems">{systemsBody}</Arrive>}
  <AnimatePresence>{phone&&panel==='layers'&&<>
   <m.div key="scrim" className="sheet-scrim" initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} transition={tween('out',.2)} onClick={()=>closeSystems('outside')}/>
   <m.section key="systems" className="sheet systems-sheet" role="dialog" aria-label="Systems" initial={{y:'100%'}} animate={{y:0}} exit={{y:'100%',transition:tween('in',.22)}} transition={spring.sheet} drag="y" dragConstraints={{top:0,bottom:0}} dragElastic={{top:0,bottom:.6}} onDragEnd={(_,i)=>{if(i.offset.y>80||i.velocity.y>500)closeSystems('drag');}}>
    <span className="grab" aria-hidden="true"/><button type="button" className="sheet-close" onClick={()=>closeSystems('button')} aria-label="Close systems"><X size={18}/></button>{systemsBody}
   </m.section>
  </>}</AnimatePresence>
  <AnimatePresence>{phone&&peelList&&<PeelSheet key="peel-sheet" items={peeledItems} onRestore={id=>restorePart(id,'list')} onAll={()=>restoreAll('list')} onClose={()=>setPeelList(false)}/>}</AnimatePresence>
  <AnimatePresence>{askIntro&&askLive&&<m.div key="ask-intro" exit={{opacity:0,transition:tween('in',.16)}}><AskIntro phone={phone} onAsk={askFromIntro} onLater={laterAskIntro}/></m.div>}</AnimatePresence>
  <AnimatePresence>{intro&&<m.div key="peel-intro" exit={{opacity:0,transition:tween('in',.16)}}><PeelIntro phone={phone} onTry={tryIntro} onDone={()=>setIntro(false)} onLater={laterIntro}/></m.div>}</AnimatePresence>
  <AnimatePresence>{panel==='search'&&<SearchPanel key="search" phone={phone} query={query} setQuery={setQuery} panel={search.panel} words={searchWords} asked={search.asked} onPick={chooseRow} onLiteral={search.searchLiteral} onAsk={search.ask} onClose={()=>setPanel(null)} tutor={askOn&&askChat.status==='on'?{paused:false,signIn:askChat.needsSignIn,onAsk:q=>openAsk(q,'search')}:null}/>}</AnimatePresence>
  {phone
   ?<>
    <Arrive ready={chromeReady&&!error&&!inspecting&&!about} delay={bodyDelay} edge={sideways?'left':'right'} order={1} className="view-dock is-phone" data-inset={inspecting?undefined:sideways?'left':'right'}><ViewPill vertical view={state.view} explode={state.explode} rotate={state.rotate} lighting={lighting} onView={setView} onRotate={()=>{track('display_toggled',{setting:'rotate',on:state.rotate?0:1});setState(s=>({...s,rotate:!s.rotate}));}} onLight={toggleLighting}/></Arrive>
    {<Arrive ready={chromeReady&&!error&&!panel&&!inspecting&&!about&&!lighting&&!(phone&&feedbackPrompt)&&!peelList&&!askOpen} delay={inspecting||returning?bodyDelay||.1:0} edge="bottom" order={3} className="bottom-bar" data-inset={!inspecting&&!panel?'bottom':undefined}>
     {/* With the scalpel up the line fades out (the bar says what to do), rather than vanishing. */}
     <AnimatePresence initial={false} mode="popLayout">{askPill?<AskPill key="ask-pill" onOpen={()=>openAsk(null,'pill')}/>:null}</AnimatePresence>
     {!lighting&&!askPill&&<Hint id={hintId} className="hint-phone">{scalpel?'':state.explode>.8?'Drag to pan · Pinch to zoom':`${tap} any part to learn about it`}</Hint>}
     <PhoneScalpelRow on={scalpel} count={peeled.length} fresh={scalpelFresh} onToggle={()=>scalpel?closeScalpel('button'):openScalpel('button')} onDone={()=>closeScalpel('done')} onCount={()=>togglePeelList('bar')} onUndo={()=>undoPeel('undo')}
      search={panel!=='search'?<SearchPill phone onOpen={()=>openPanel('search')}/>:<span className="search-pill-gap"/>} systems={<GlassButton className="systems-button" icon={<Layers3 size={18}/>} label="Systems" onClick={()=>openPanel('layers')} aria-expanded={panel==='layers'}/>}/>
    </Arrive>}
   </>
   :<>
    <AnimatePresence initial={false}>{focused?<Arrive key="focus-dock" ready delay={focusDelay} edge="bottom" order={1} className="view-dock is-focus" data-inset="bottom"><FocusPill view={state.view} options={focusOptions} onView={setView} onToggle={toggleFocus}/></Arrive>
    :<Arrive key="body-dock" ready={chromeReady&&!error} delay={bodyDelay} edge="bottom" order={3} className="view-dock" data-inset="bottom"><ViewPill view={state.view} explode={state.explode} rotate={state.rotate} lighting={lighting} onView={setView} onRotate={()=>{track('display_toggled',{setting:'rotate',on:state.rotate?0:1});setState(s=>({...s,rotate:!s.rotate}));}} onLight={toggleLighting} onReset={reset}>{scalpelTools}{askTool}</ViewPill></Arrive>}</AnimatePresence>
    <AnimatePresence>{peelList&&!focused&&<PeelList key="peel-list" items={peeledItems} onRestore={id=>restorePart(id,'list')} onAll={()=>restoreAll('list')} onClose={()=>setPeelList(false)}/>}</AnimatePresence>
    {<Arrive ready={chromeReady&&!error&&!focused&&!lighting} delay={bodyDelay} edge="bottom" order={4} className="hint-dock"><Hint id={hintId}>{scalpel?<>Drag to turn · <b>Double-click a part to peel it</b> · Esc puts the scalpel down</>:state.explode>.8?<>Drag to pan · Scroll to zoom</>:<>Drag to turn · Scroll to zoom · <b>{inspecting?`${tap} another part to switch`:`${tap} any part to learn about it`}</b></>}</Hint></Arrive>}
   </>}
  {/* Loading (about 30 s on a typical phone connection): one card in the middle, naming what is arriving as the model
     streams in from the outside, with the percentage. It stays until the organs and vessels are in, while the controls
     arrive with the outer layer (muscles and bones); taps pass through it. */}
  <AnimatePresence initial={false}>{!loaded&&!error&&<m.div key="loader" className="panel loader" role="status" aria-live="polite"
   initial={{opacity:0,scale:.97}} animate={{opacity:1,scale:1,transition:{...spring.card,opacity:tween('out',.24,.15)}}} exit={{opacity:0,scale:.98,transition:tween('in',.2)}}>
   <div className="loader-row"><p className="t-body">Preparing the anatomy</p><p className="t-meta loader-pc">{progress}%</p></div>
   <AnimatePresence mode="wait" initial={false}><m.p key={outerIn?progress>=90?'last':'inner':'outer'} className="t-meta" initial={{opacity:0,y:4}} animate={{opacity:1,y:0,transition:tween('out',.2)}} exit={{opacity:0,y:-4,transition:tween('in',.12)}}>
    {outerIn?progress>=90?'Last details':'Organs and vessels':'Muscles and bones'}</m.p></AnimatePresence>
   <span className="loader-bar" aria-hidden="true"><i style={{transform:`scaleX(${progress/100})`}}/></span>
   {appLine&&<a className="loader-app" href={playUrl('site_loading')} target="_blank" rel="noreferrer" onClick={()=>track('play_clicked',{source:'loading',platform})}>The Android app works offline<ArrowUpRight size={14}/></a>}
  </m.div>}</AnimatePresence>
  {error&&(()=>{const [title,line]=problem(error);return <div className="panel error-card" role="alert"><h2 className="t-title">{title}</h2><p className="t-body2">{line}</p><button type="button" className="btn-accent" onClick={()=>location.reload()}>Try again</button></div>;})()}
  <AnimatePresence>{about?<AboutCard key="about" phone={phone} onClose={()=>closeAbout('button')} pages={aboutPages}
   profile={session?{name:me??'',page:<Profile name={me??''} email={session.user.email??''} onSave={saveName} onSignOut={()=>void signOut()} onReview={admin?()=>{setAbout(false);setReview(true);track('display_toggled',{setting:'review_queue',on:1});}:undefined}/>}:null}/>:!askOpen&&mode&&facts&&<StructureCard key="card" mode={mode} phone={phone} facts={facts} askBox={askOn&&askChat.status==='on'&&mode==='peek'?<AskBox kind={facts.kind} onAsk={(q,source)=>openAsk(q,source)}/>:undefined} tab={tab} onTab={(t,method)=>{setTab(t);track('display_toggled',{setting:`tab_${t}`,on:1,method});}}
   members={selectedParts.length>1?selectedParts.map(p=>({id:p.id,name:p.name})):[]} pins={shown.pins} pinsLoading={state.isolate&&!shown.pins.length&&!shown.error&&!!featureCounts?.pinned} pinsError={shown.error}
   pin={viewPin??null} counterpart={counterpart} pinHref={pinHref}
   menu={menuFor}
   extras={viewPin&&<FeatureExtras key={viewPin.id} spots={detail.spots} current={viewPin.proposal??null} onPick={x=>{track('pin_alternative_viewed');setAlt(x);}}
    remarks={detail.remarks} more={detail.more} onOlder={()=>void detail.older()} me={session?.user.id??null} admin={admin} onPost={postRemark} onRemove={id=>void removeRemark(id)}/>}
   onShare={async x=>{
    // Each share has its own id in the link, so the open on the other end (shared_pin_opened.share_id) is matched to
    // this event, and to the person who sent it (user_pseudo_id in BigQuery). parent_share: the share this visit came in by.
    if(!selected){track('pin_shared',{source:'card',result:'failed',published:x.kind==='published'?1:0,kind:pinKind(x)});return 'failed';}
    const id=newShare(),{result,method}=await sharePin(pinLink(selected.id,x.id,id),x.label,phone);
    track('pin_shared',{source:'card',result,method,published:x.kind==='published'?1:0,kind:pinKind(x),share_id:id,parent_share:viaShare(),structure_id:selected.id,pin_id:x.id,signed_in:session?1:0});
    return result;}}
   needsPin={shown.needsPin} kept={keptHere} me={me} onResume={r=>{const k=keptHere.find(x=>x.request===r);if(k)resume(k);}} onOpenContribute={()=>{setContributing(true);track('playground_opened',{source:'details',count:bucket(featureTotal??0)});}} onCloseContribute={()=>closeContribute('button')}
 onPlace={f=>startDraft(f?{kind:'first_pin',landmark:f.id,supersedes:null,label:f.label,latin:f.latinName,description:''}:{kind:'new',landmark:null,supersedes:null,label:'',latin:'',description:''})}
   onSuggest={x=>startDraft({kind:'correction',landmark:x.id,supersedes:x.proposal??null,label:x.label,latin:x.latinName,description:x.description})}
   placeView={draft&&<PlaceSteps phone={phone} draft={draft} structure={facts?.title??''} refused={refused} state={saveState} error={saveError}
    onName={v=>setDraft(d=>d&&{...d,label:v})} onNote={v=>setDraft(d=>d&&{...d,note:v})} onSave={()=>void savePin()} onCancel={cancelDraft}/>}
   vote={x=>x.proposal?{on:votes.mine(x.proposal)===1,count:votes.count(x.proposal,x.upvotes??0)}:null} onVote={x=>void castVote(x)} voteError={votes.error}
   onLearnMore={()=>learnMore()} onClose={()=>closeCard('button')} onBack={()=>{if(focused)backToBody('drag');else closeCard('drag');}}
   onPin={(id,method)=>selectPin(id,'list',method)} onPinClose={()=>closeFeature('button')} onHoverPin={setHoverPin}
   onMember={(id,rank)=>{choosePart(id,'list',{list:'members',index:rank});setState(s=>({...s,isolate:true}));}} onCounterpart={()=>{if(counterpart){choosePart(counterpart.id,'list');if(focused)setState(s=>({...s,isolate:true}));}}}
   onRest={setSheetRest} onMinimise={setCardMini} onContribute={source=>{seeTips('entry','features');track('playground_opened',source==='home_pin'?{source:'home_pin'}:{source:'details',count:bucket(featureTotal??0)});}}/>}</AnimatePresence>
  {askOpen&&!about&&<AskPanel ask={askChat} phone={phone} subject={selected?{name:facts?.title??capitalise(selected.name),color:system?.color??'var(--text-3)'}:null} loading={loaded?null:progress}
   onClose={closeAsk} onTerm={t=>{viewer.show(t.ids);track('ask_term_opened');}} onPin={(pin,mesh)=>{void viewer.openPin(mesh,pin);track('ask_cite_opened');}}
   onRest={setAskRest} onQuizShow={ids=>viewer.show(ids)} onSignIn={()=>{setCloudOn(true);setAsk('ask');track('sign_in_prompted',{reason:'ask'});}}/>}
  <AnimatePresence>{updateOffer&&<m.section key="update" className="panel update-card" role="status" initial={{opacity:0,y:-14}} animate={{opacity:1,y:0,transition:spring.card}} exit={{opacity:0,y:-8,transition:tween('in',.16)}}>
   <h2 className="t-body">New version ready</h2>
   <button type="button" className="btn-quiet" onClick={()=>{track('update_dismissed');setUpdateLater(updateOffer);}}>Later</button>
   <button type="button" className="btn-accent" onClick={()=>{track('update_applied',{},{beacon:true});keepRef.current();loadNewVersion(updateOffer);}}>Reload</button>
  </m.section>}</AnimatePresence>
  <AnimatePresence>{toast&&<m.div key="toast" className="panel toast" role="status" initial={{opacity:0,y:-14}} animate={{opacity:1,y:0,transition:spring.card}} exit={{opacity:0,y:-8,transition:tween('in',.16)}}>{toast}</m.div>}</AnimatePresence>
  <AnimatePresence>{review&&atlas&&<ReviewQueue key="review" structures={atlas.parts} onClose={()=>setReview(false)}
   onOpen={(mesh,landmark,proposal)=>{setReview(false);choosePart(mesh,'link');setState(s=>({...s,isolate:true,explode:0}));setDetails(true);setLinkPin(landmark);setPendingAlt(proposal);}}/>}</AnimatePresence>
  <AnimatePresence>{act&&<Dialog key="act" title={act.kind==='report'?'Report this pin':'Delete your pin?'} line={act.kind==='report'?'What’s wrong? If it’s on the wrong part, say which.':'It disappears for everyone.'} onClose={()=>setAct(null)}>
   {act.kind==='report'&&<textarea className="field note" value={reason} onChange={e=>setReason(e.target.value)} maxLength={1000} rows={3} aria-label="What’s wrong?" autoFocus={!phone}/>}
   {actError&&<p className="t-meta dialog-problem" role="alert">{actError}</p>}
   <div className="action-row"><button type="button" className="btn-quiet" onClick={()=>setAct(null)}>Cancel</button>
    {act.kind==='report'?<button type="button" className="btn-accent" disabled={reason.trim().length<3||actBusy} onClick={()=>void runAct()}>{actBusy?'Sending…':'Send'}</button>
     :<button type="button" className="btn-quiet btn-danger" disabled={actBusy} onClick={()=>void runAct()}>{actBusy?'Deleting…':'Delete'}</button>}</div>
  </Dialog>}</AnimatePresence>
  <AnimatePresence>{ask&&<SignInDialog key="sign-in" kind={ask} dark={dark} onLater={()=>{if(ask==='pin')setDraft(null);else if(ask==='vote')later.current=true;setAsk(null);}}/>}</AnimatePresence>
  <AnimatePresence>{feedbackPrompt&&<FeedbackPrompt key="feedback" phone={phone} context={feedbackContext} onClose={sent=>{setFeedbackPrompt(false);if(!sent){markFeedback('dismissed');track('feedback_dismissed',{ui_source:'prompt'});}}}/>}</AnimatePresence>
  {featureTip&&<Tip target='[data-tip-target="features"]' side={phone?'top':'left'} onDone={()=>{track('home_tip_dismissed',{tip:'features'});seeTips('entry','features');}}><strong>New: parts & features</strong>See where each part of this structure sits, or pin one that’s missing.</Tip>}
  {entryTip&&<Tip target='[data-tip-target="entry"]' side="bottom" onDone={()=>{track('home_tip_dismissed',{tip:'entry'});seeTips('entry');}}><strong>New: Playground</strong>Pin the parts & features of any structure, and vote on other people’s pins.</Tip>}
 </main></MotionConfig></LazyMotion>;
}
