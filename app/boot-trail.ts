/** Where page loads stop, for the loads that end without a word. In Nov 2026, 17% of iPhone Safari loads (27% in iPhone
 * Chrome, 14% in Mac Safari) never showed the body and sent no error and no leave event; Playwright's WebKit loads the
 * same page fine, so the field has to say where they stop. Two signals:
 * - `atlas_stage` as each early stage is reached (catalogue read, 3D viewer started), sent at once: for a load that
 *   goes quiet, the last stage that arrived says how far it got.
 * - a trail in localStorage, cleared once the body is in. If a load never got there, the next page load, in any tab
 *   and on any day within a week, reports it as `previous_load_unfinished`: the stage, the download progress, the
 *   seconds it ran, and whether the page was hidden by then (the visitor left) or still on screen (it died in view).
 * Nothing in the trail identifies anyone; it is the same buckets the loading events already send. */
import {deviceHints,progressBucket,secondsBucket,track} from './analytics';

const KEY='anatomygo.boot',WEEK=7*24*3600*1000;
interface Trail {stage:string;progress:string;seconds:number;hidden:0|1;at:number}
const started=performance.now();
let trail:Trail|null=null;
const save=()=>{if(!trail)return;try{localStorage.setItem(KEY,JSON.stringify(trail));}catch{/* not kept */}};
const now=():Pick<Trail,'seconds'|'at'>=>({seconds:Math.round((performance.now()-started)/1000),at:Date.now()});

/** The previous load's trail, if it never reached the body: sent once, then replaced by this load's own trail. */
export function reportPreviousLoad(){
 try{
  const before=JSON.parse(localStorage.getItem(KEY)??'null') as Trail|null;
  if(before&&typeof before.stage==='string'&&Date.now()-before.at<WEEK)
   track('previous_load_unfinished',{stage:before.stage,progress:before.progress,seconds:secondsBucket(before.seconds),visible:before.hidden?0:1,...deviceHints()});
 }catch{/* unreadable: nothing to report */}
 trail={stage:'start',progress:'0',hidden:document.visibilityState==='hidden'?1:0,...now()};save();
}
/** A stage reached; `send` also tells analytics at once. */
export function loadStage(stage:'catalogue'|'renderer',send=true){
 if(!trail)return;trail={...trail,stage,...now()};save();
 if(send)track('atlas_stage',{stage,...deviceHints()});
}
/** Download progress, kept in the trail only (the loading events already report it); written when its bucket changes. */
export function loadProgress(percent:number){
 if(!trail)return;const progress=progressBucket(percent);if(progress===trail.progress)return;trail={...trail,progress,...now()};save();
}
/** The page was hidden or shown again before the body was in. */
export function loadHidden(hidden:boolean){if(!trail)return;trail={...trail,hidden:hidden?1:0,...now()};save();}
/** The body is in: this load finished, so there is nothing to report next time. */
export function loadDone(){trail=null;try{localStorage.removeItem(KEY);}catch{/* nothing kept */}}
