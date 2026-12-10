import {PublishedPinLayer} from './published-pin-layer';
import {freeArea} from './insets';
import {PinLabels} from './pin-labels';
import {DUR,ease,reducedMotion,springAt} from './motion';
import {FocusBlur} from './focus-blur';
import type {PublishedPin} from './published-pins';
import {DraftPinLayer,anchorAt,type Anchor} from './draft-pin-layer';
import {useEffect,useRef} from 'react';
import * as T from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {createExplosionLayout} from './explosion-layout';
import {decodeModelResponse} from './model-download';
import {loadStreamChunk,matchesAtlas,preloadStream,pruneStore,type PartData,type Tier} from './model-stream';
import {PointerTap} from './pointer-tap';
import {SYSTEMS,type Atlas,type SceneState} from './anatomy';
import {PEEL} from './peel';
import type {Pose} from './place';
import {FILL_DIRECTION,RIG,RIM_DIRECTION,lightDirection,type Light} from './lighting';
import {track} from './analytics';
import {loadStage} from './boot-trail';
// The stage follows the page's appearance; the anatomy keeps its colours in both.
// Dark ("Graphite Soft") draws on a transparent canvas over the page's stage gradient, with a platform ring and a
// contact shadow instead of the floor.
const GHOSTLESS=new Set(['arterial','venous','nervous','lymphatic','integumentary']),MSK=new Set(['skeletal','muscular','connective']);
// Parts of the heart filed under muscles in the source data (papillary muscles and the like).
const HEART=/papillary|ventric|atri(um|al)|trabecul|chordae|myocard/i;
// The scalpel's cursor (app/peel.ts): the blade's tip is the hot spot. Fixed colours read on both themes.
const SCALPEL_SVG=`<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'><path d='M3 3C9 5 14 9 17.5 13.5L14.5 16.5C10 12 5.5 8 3 3Z' fill='#eceef0' stroke='#17191c' stroke-width='1.3' stroke-linejoin='round'/><path d='M15.2 15.8 18.2 12.8 29 23.6a2.1 2.1 0 0 1 0 3L27.6 28a2.1 2.1 0 0 1-3 0Z' fill='#7fd8b0' stroke='#17191c' stroke-width='1.3' stroke-linejoin='round'/></svg>`;
const SCALPEL_CURSOR=`url("data:image/svg+xml,${encodeURIComponent(SCALPEL_SVG)}") 3 3, crosshair`;
const NONE:string[]=[];
/** A scalpel tap that peeled nothing: one click on a part (people expecting a single click to peel), or a double-click on empty space. */
export type ScalpelTap={kind:'single'|'miss';touch:boolean};
const STAGE={light:{clear:'#f1f0ec',alpha:0,ring:0x8c969f,ringOpacity:.4,inner:0xa4aeb8,innerOpacity:.16,marker:0x64748b},dark:{clear:'#151618',alpha:0,ring:0xffffff,ringOpacity:.1,inner:0xffffff,innerOpacity:.04,marker:0xa4a9b0}};
/** What became of a tap made before the whole model had loaded (see the loading_tap event in page.tsx). */
export interface LoadingTap {result:'answered'|'missed'|'held'|'resolved'|'dropped';waitMs?:number;reason?:'moved'|'replaced'|'timeout'}
/** Placing a pin: where it is so far, and the structure's unusable triangles. A tap reports a new spot (or why not), a drag of the pin reports a nudge. */
export type PlaceResult={anchor:Anchor;moved:boolean}|{refused:'miss'|'back_face'|'degenerate'};
interface Props {
 /** Set by the scene: the parts now in front where the given parts are on screen (peeled and hidden ones skipped), nearest
  * first. Ask uses it after a peel ("now in view") and for "peel the next layer". */
 probeRef?:{current:((ids:string[])=>string[])|null};
 pins:PublishedPin[];selectedPin:string|null;onPinSelect:(id:string)=>void;placing?:{anchor:Anchor|null;invalid:number[]}|null;onPlace?:(r:PlaceResult)=>void;atlas:Atlas;state:SceneState;light:Light;dark:boolean;onSelect:(id:string)=>void;onProgress:(n:number)=>void;onError:(s:string)=>void;onPerf?:(p:{frameMs:number;renderMs:number})=>void;onMilestone?:(m:'outer'|'view'|'priority')=>void;priority?:string[];onLoadingTap?:(t:LoadingTap)=>void;startPose?:Pose|null;poseRef?:{current:(()=>Pose|null)|null};peeled?:string[];scalpel?:boolean;onPeel?:(id:string,method:'double_click'|'double_tap')=>void;onScalpelTap?:(t:ScalpelTap)=>void}
/** How long a lost 3D session may take to come back once the tab is visible, before the page says the viewer stopped. */
const RESTORE_WAIT=5000;
/** The 3D session was lost in this tab before: sessionStorage, so it lasts through a reload but not into a new visit. */
const GPU_LOST='anatomygo.gpu.lost';
const gpuLost=()=>{try{return Number(sessionStorage.getItem(GPU_LOST)??0);}catch{return 0;}};
const markGpuLost=()=>{try{sessionStorage.setItem(GPU_LOST,String(gpuLost()+1));}catch{/* not kept */}};

export default function AnatomyScene({atlas,state,light,dark,onSelect,onProgress,onError,onPerf,onMilestone,priority,onLoadingTap,pins,selectedPin,onPinSelect,placing=null,onPlace,startPose=null,poseRef,probeRef,peeled=NONE,scalpel=false,onPeel,onScalpelTap}:Props){
 const peelRef=useRef(peeled),scalpelRef=useRef(scalpel),peelCb=useRef(onPeel),scalpelTapCb=useRef(onScalpelTap);peelRef.current=peeled;scalpelRef.current=scalpel;peelCb.current=onPeel;scalpelTapCb.current=onScalpelTap;
 const placingRef=useRef(placing),placeCb=useRef(onPlace);placingRef.current=placing;placeCb.current=onPlace;
 const host=useRef<HTMLDivElement>(null),latest=useRef(state),select=useRef(onSelect),lamp=useRef(light),shade=useRef(dark);
 const published=useRef(pins),selectedPinRef=useRef(selectedPin),pickPin=useRef(onPinSelect);published.current=pins;selectedPinRef.current=selectedPin;pickPin.current=onPinSelect;
 const perf=useRef(onPerf),milestone=useRef(onMilestone),first=useRef(priority??[]),loadingTap=useRef(onLoadingTap);loadingTap.current=onLoadingTap;perf.current=onPerf;milestone.current=onMilestone;first.current=priority??[];
 latest.current=state;select.current=onSelect;lamp.current=light;shade.current=dark;
 // The body view a reload returns to (app/place.ts): read once, when the viewer starts.
 const pose0=useRef(startPose);
 useEffect(()=>{
  const el=host.current!;let disposed=false,frame=0,dirty=true,ready=false,lastView='',lastReset=-1,lastIsolate='',lastLook='',layoutKey='',amount=0;
  let lastState:SceneState|null=null;
  const abort=new AbortController();
  // A kept body view stands in for the framed one until the visitor moves the camera, changes the view or explodes.
  let held=pose0.current?{pos:new T.Vector3(...pose0.current.pos),target:new T.Vector3(...pose0.current.target)}:null;
  let renderer:T.WebGLRenderer;
  // After the device took the 3D session away in this tab (see contextLost below), the next viewer asks for less GPU
  // memory: one pixel per screen point and the browser's default GPU. In Nov 2026, 20 of 56 reloads after a loss lost it
  // again.
  const lean=gpuLost()>0,ratio=(narrow:boolean)=>Math.min(devicePixelRatio,lean?1:narrow?1.5:2);
  try{renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:lean?'default':'high-performance'});}catch{onError('This browser could not start the 3D viewer. Please try a browser with WebGL enabled.');return;}
  loadStage('renderer');
  renderer.setPixelRatio(ratio(innerWidth<768));renderer.setClearColor('#f1f0ec',0);renderer.outputColorSpace=T.SRGBColorSpace;renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=RIG.exposure;el.appendChild(renderer.domElement);
  renderer.domElement.setAttribute('aria-label','Interactive human anatomy. Drag to orbit, pinch or scroll to zoom, and tap a structure to inspect it.');
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(34,1,.005,100),controls=new OrbitControls(camera,renderer.domElement);
  camera.position.set(1.4,1.05,3.6);controls.target.set(0,.85,0);controls.enableDamping=true;controls.dampingFactor=.085;controls.zoomToCursor=true;controls.minDistance=.07;controls.maxDistance=40;controls.maxPolarAngle=Math.PI*.96;controls.addEventListener('change',()=>{dirty=true;});if(held){camera.position.copy(held.pos);controls.target.copy(held.target);}
  const publishedLayer=new PublishedPinLayer();scene.add(publishedLayer.group);
  // The pin being placed, and on a desktop the mint pin that floats with the cursor until it is dropped (film K7).
  const draftLayer=new DraftPinLayer();scene.add(draftLayer.group);let lastDraft:Anchor|null=null,dropNext=false,wasPlacing=false,dragging:{id:number;dx:number;dy:number}|null=null;
  const follower=document.createElement('div');follower.className='pin-cursor';follower.setAttribute('aria-hidden','true');follower.hidden=true;el.appendChild(follower);
 let lastPins:PublishedPin[]|null=null,lastPin:string|null=null;controls.addEventListener('start',()=>{fly=null;held=null;stopFloat();});
  const labels=new PinLabels(el,id=>pickPin.current(id));
  // Camera moves: one tween on the handoff's camera curve (no overshoot). Direction turns, distance eases in log space,
  // and the view offset (which keeps the subject clear of the panels) moves with them. Grabbing the model stops it.
  type Shot={pos:T.Vector3;target:T.Vector3;off:[number,number]};
  // After Learn more lands, the structure floats gently for a few seconds (as in the handoff), until anything is touched.
  const FLOAT={seconds:4,lift:3,period:2.8,breathe:.004};
  let floatPending=false,floatAt=0,floatStop=0;
  const stopFloat=()=>{floatPending=false;if(floatAt&&!floatStop)floatStop=performance.now();};
  for(const type of ['pointerdown','keydown','wheel'])addEventListener(type,stopFloat,{capture:true,passive:true});
  const applyFloat=()=>{
   if(!floatAt)return;const now=performance.now(),t=(now-floatAt)/1000,fade=floatStop?Math.max(0,1-(now-floatStop)/200):1;
   const w=el.clientWidth,h=el.clientHeight;
   if(t>=FLOAT.seconds||fade<=0){floatAt=0;floatStop=0;camera.zoom=1;camera.updateProjectionMatrix();setOffset(...off);dirty=true;return;}
   const env=Math.sin(Math.PI*t/FLOAT.seconds)*fade,wave=Math.sin(2*Math.PI*t/FLOAT.period);
   camera.setViewOffset(w,h,off[0],off[1]-FLOAT.lift*wave*env,w,h);camera.zoom=1+FLOAT.breathe*Math.sin(2*Math.PI*t/(FLOAT.period*1.6))*env;camera.updateProjectionMatrix();dirty=true;
  };
  let off:[number,number]=[0,0],fly:{from:Shot;to:Shot;t:number;dur:number}|null=null,bodyShot:Shot|null=null,isoShot:Shot|null=null;
  // The focus move (Learn more and Back) is one value, fp, from 0 (the body) to 1 (the structure). The camera, the body's
  // dissolve, the neighbours, the blur, the glow, the tint, pins and labels are all read from it, so nothing drifts
  // apart. Back plays it in reverse, and reversing mid-move turns round from where it is.
  let fp=0,fpTween:{from:number;to:number;t:number;dur:number}|null=null;const slowFrames:number[]=[];
  const startFocus=(to:number)=>{if(reducedMotion()){fp=to;fpTween=null;if(bodyShot&&isoShot)between(bodyShot,isoShot,fp);return;}fpTween={from:fp,to,t:0,dur:(to>fp?DUR.focusIn:DUR.focusBack)*Math.max(.35,Math.abs(to-fp))};controls.enabled=false;floatPending=to===1;dirty=true;};
  const setOffset=(x:number,y:number)=>{off=[x,y];const w=el.clientWidth,h=el.clientHeight;if(Math.abs(x)<.01&&Math.abs(y)<.01)camera.clearViewOffset();else camera.setViewOffset(w,h,x,y,w,h);};
  const shot=():Shot=>({pos:camera.position.clone(),target:controls.target.clone(),off:[...off]});
  // The body view to keep for a reload: the camera as it stands, or in focus the body view Back returns to.
  if(poseRef)poseRef.current=()=>{const b=latest.current.isolate||fp>0?bodyShot:amount<.05?shot():null;return b?{pos:b.pos.toArray(),target:b.target.toArray()}:null;};
  const lookKeyOf=(s:SceneState)=>s.look?.length?s.look.join(',')+':'+s.reset+':'+(s.frame??''):'';
  // Framing for Ask's look: the parts' box, from the body view's direction (not wherever focus left the camera).
  const lookShot=(ids:string[]):Shot|null=>{const box=new T.Box3();atlas.parts.forEach((p,i)=>{if(ids.includes(p.id))box.union(bounds[i]);});if(box.isEmpty())return null;
   const center=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3());const w=el.clientWidth,h=el.clientHeight,{left,right,top,bottom}=freeArea(el);
   const aw=Math.max(150,right-left),ah=Math.max(40,bottom-top);
   const distance=Math.max(.25,Math.max(size.y*h/ah,size.x*w/aw/camera.aspect,size.z)/(2*Math.tan(T.MathUtils.degToRad(camera.fov/2)))*1.9);
   const from=bodyShot??shot(),dir=from.pos.clone().sub(from.target).normalize();dir.y=T.MathUtils.clamp(dir.y,-.3,.45);dir.normalize();
   return {target:center,pos:center.clone().addScaledVector(dir,distance),off:[w/2-(left+right)/2,h/2-(top+bottom)/2]};};
  const flyTo=(to:Shot,dur:number)=>{stopFloat();if(dur<=0||reducedMotion()){fly=null;controls.target.copy(to.target);camera.position.copy(to.pos);setOffset(...to.off);controls.update();dirty=true;return;}fly={from:shot(),to,t:0,dur};dirty=true;};
  // A camera between two shots: the direction turns about the vertical (so front to back never rolls over the head),
  // the distance eases in log space, and the target and view offset move with it.
  const sph0=new T.Spherical(),sph1=new T.Spherical(),between=(f:Shot,g:Shot,e:number)=>{
   const d0=f.pos.clone().sub(f.target),d1=g.pos.clone().sub(g.target);sph0.setFromVector3(d0);sph1.setFromVector3(d1);
   let dth=sph1.theta-sph0.theta;dth=Math.atan2(Math.sin(dth),Math.cos(dth));const r=Math.exp(Math.log(Math.max(1e-4,sph0.radius))+(Math.log(Math.max(1e-4,sph1.radius))-Math.log(Math.max(1e-4,sph0.radius)))*e);
   controls.target.lerpVectors(f.target,g.target,e);camera.position.copy(controls.target).add(new T.Vector3().setFromSphericalCoords(r,sph0.phi+(sph1.phi-sph0.phi)*e,sph0.theta+dth*e));
   setOffset(f.off[0]+(g.off[0]-f.off[0])*e,f.off[1]+(g.off[1]-f.off[1])*e);controls.update();dirty=true;};
  const stepFly=(dt:number)=>{if(!fly)return;fly.t=Math.min(1,fly.t+dt/fly.dur);between(fly.from,fly.to,ease.cam(fly.t));if(fly.t>=1){fly=null;if(floatPending&&!reducedMotion()){floatPending=false;floatAt=performance.now();floatStop=0;}}};
  const pmrem=new T.PMREMGenerator(renderer),room=new RoomEnvironment(),env=pmrem.fromScene(room,.04);scene.environment=env.texture;room.dispose();pmrem.dispose();
  scene.add(new T.HemisphereLight(0xffffff,0x6d737a,RIG.hemisphere));
  const key=new T.DirectionalLight(0xfff5e8,RIG.key);key.position.set(-2,4,3);scene.add(key);
  const fill=new T.DirectionalLight(0xe6f0ff,RIG.fill);scene.add(fill);
  const rim=new T.DirectionalLight(0xd9e6ff,RIG.rim);rim.position.set(2,2,-3);scene.add(rim);
  // The key and rim lights follow the camera, as in the app, so the chosen light holds while orbiting.
  const rimDirection=new T.Vector3(...RIM_DIRECTION).normalize(),fillDirection=new T.Vector3(...FILL_DIRECTION).normalize();let placedLight:Light|null=null;
  const placeLights=()=>{key.position.set(...lightDirection(lamp.current)).applyQuaternion(camera.quaternion).multiplyScalar(5);rim.position.copy(rimDirection).applyQuaternion(camera.quaternion).multiplyScalar(5);fill.position.copy(fillDirection).applyQuaternion(camera.quaternion).multiplyScalar(5);};
  const ground=new T.Mesh(new T.CircleGeometry(30,96),new T.MeshStandardMaterial({color:0xd5d9dc,roughness:1,envMap:env.texture}));ground.rotation.x=-Math.PI/2;ground.position.y=-.019;scene.add(ground);
  const platform=new T.Mesh(new T.CylinderGeometry(.68,.7,.028,100),new T.MeshStandardMaterial({color:0xeeeeec,metalness:.12,roughness:.67,envMap:env.texture}));platform.position.y=-.016;scene.add(platform);
  const shadowTexture=(()=>{const c=document.createElement('canvas');c.width=c.height=128;const g=c.getContext('2d')!,r=g.createRadialGradient(64,64,0,64,64,64);r.addColorStop(0,'rgba(0,0,0,.35)');r.addColorStop(.5,'rgba(0,0,0,.2)');r.addColorStop(1,'rgba(0,0,0,0)');g.fillStyle=r;g.fillRect(0,0,128,128);return new T.CanvasTexture(c);})();
  const contact=new T.Mesh(new T.CircleGeometry(.6,64),new T.MeshBasicMaterial({map:shadowTexture,transparent:true,depthWrite:false,toneMapped:false}));contact.rotation.x=-Math.PI/2;contact.position.y=.0005;contact.visible=false;scene.add(contact);
  const ring=new T.Mesh(new T.RingGeometry(.63,.632,128),new T.MeshBasicMaterial({color:0x8c969f,transparent:true,opacity:.4,side:T.DoubleSide}));ring.rotation.x=-Math.PI/2;ring.position.y=.001;scene.add(ring);
  const innerRing=new T.Mesh(new T.RingGeometry(.55,.551,128),new T.MeshBasicMaterial({color:0xa4aeb8,transparent:true,opacity:.16,side:T.DoubleSide}));innerRing.rotation.x=-Math.PI/2;innerRing.position.y=.001;scene.add(innerRing);
  const width=T.MathUtils.ceilPowerOfTwo(atlas.parts.length),data=new Float32Array(width*4),partTexture=new T.DataTexture(data,width,1,T.RGBAFormat,T.FloatType);partTexture.needsUpdate=true;
  const selectedData=new Uint8Array(width*4),selectionTexture=new T.DataTexture(selectedData,width,1);selectionTexture.needsUpdate=true;
  const materials:T.Material[]=[],geometries:T.BufferGeometry[]=[],pickers:(T.Mesh|undefined)[]=[],centers=atlas.parts.map(p=>new T.Vector3().fromArray(p.bounds[0]).add(new T.Vector3().fromArray(p.bounds[1])).multiplyScalar(.5));
  const offsets:T.Vector3[]=[],bounds=atlas.parts.map(p=>new T.Box3(new T.Vector3().fromArray(p.bounds[0]),new T.Vector3().fromArray(p.bounds[1])));
  let packingWidth=1,packingHeight=1;
  const markerPositions=new Float32Array(atlas.parts.length*3),markerGeometry=new T.BufferGeometry();markerGeometry.setAttribute('position',new T.BufferAttribute(markerPositions,3));
  const markerMaterial=new T.PointsMaterial({color:0x64748b,size:5,sizeAttenuation:false,transparent:true,opacity:.72,depthTest:false});
  markerMaterial.onBeforeCompile=shader=>{shader.fragmentShader=shader.fragmentShader.replace('#include <clipping_planes_fragment>','#include <clipping_planes_fragment>\nif (distance(gl_PointCoord, vec2(0.5)) > 0.5) discard;');};
  const markers=new T.Points(markerGeometry,markerMaterial);markers.frustumCulled=false;markers.renderOrder=10;markers.visible=false;scene.add(markers);
  // Peeling (app/peel.ts). peelAt: each part's progress in time, from 0 (in place) to 1 (gone); peelGoal: where it is
  // heading; peelBack: whether it is on its way back. Going out, the part lifts and pales on the film's ease-out and
  // dissolves a beat later, so the lift reads before it is gone; coming back it reappears first and settles into place.
  // base: the part's offset and visibility before the lift, so a lift sits on top of whatever else moves it. The lift is
  // the film's: up and towards the viewer (a little out from the body's axis), paling as it fades, a screen-door
  // dissolve like the focus move's. Its direction is fixed when it starts, so putting back retraces it.
  const N=atlas.parts.length,peelAt=new Float32Array(N),peelGoal=new Uint8Array(N),peelBack=new Uint8Array(N),peelDir=new Float32Array(N*3),peelReach=new Float32Array(N),base=new Float32Array(N*4);
  const peelMoves=new Map<number,{from:number;to:number;at:number;dur:number}>();let lastPeeled:string[]|null=null,lastPeelSel:string[]|null=null;
  const bodyMid=(()=>{const b=new T.Box3();bounds.forEach(x=>b.union(x));return b.getCenter(new T.Vector3());})(),peelTmp=new T.Vector3();
  bounds.forEach((b,i)=>{peelReach[i]=T.MathUtils.clamp(b.getSize(peelTmp).length()*.12,.008,.04);});
  const writePart=(i:number)=>{const t=peelAt[i],back=peelBack[i],sm=T.MathUtils.smoothstep,p=back?1-ease.out(1-t):ease.out(t),fade=back?1-sm(1-t,0,.6):sm(t,.15,.85),r=peelReach[i]*p,o=i*4;data[o]=base[o]+peelDir[i*3]*r;data[o+1]=base[o+1]+peelDir[i*3+1]*r;data[o+2]=base[o+2]+peelDir[i*3+2]*r;data[o+3]=base[o+3]*(1-fade);selectedData[o+3]=Math.round(p*255);
   const c=centers[i];if(data[o+3]>.5)markerPositions.set([c.x+data[o],c.y+data[o+1],c.z+data[o+2]],i*3);else markerPositions.set([1e4,1e4,1e4],i*3);};
  const aimPeel=(i:number)=>{const c=centers[i].clone().add(peelTmp.set(base[i*4],base[i*4+1],base[i*4+2])),toViewer=camera.position.clone().sub(c).normalize(),out=new T.Vector3(c.x-bodyMid.x,0,c.z-bodyMid.z);
   if(out.lengthSq()>1e-6)out.normalize();const up=new T.Vector3(0,1,0).applyQuaternion(camera.quaternion),d=toViewer.add(up.multiplyScalar(.35)).add(out.multiplyScalar(.4)).normalize();peelDir.set([d.x,d.y,d.z],i*3);};
  const stepPeel=(now:number)=>{
   const list=peelRef.current,sel=latest.current.selected;let touched=false;
   // A part chosen elsewhere (search, a link) shows even while peeled, and goes back to peeled when it is let go.
   if(list!==lastPeeled||sel!==lastPeelSel){lastPeeled=list;lastPeelSel=sel;const want=new Set(list),keep=new Set(sel),still=reducedMotion();
    atlas.parts.forEach((p,i)=>{const g=want.has(p.id)&&!keep.has(p.id)?1:0;if(g===peelGoal[i])return;peelGoal[i]=g;if(g&&peelAt[i]<.01)aimPeel(i);peelBack[i]=g?0:1;
     if(still||!added[i]){peelMoves.delete(i);peelAt[i]=g;writePart(i);touched=true;}
     else peelMoves.set(i,{from:peelAt[i],to:g,at:now,dur:(g?PEEL.out:PEEL.back)*Math.max(.35,Math.abs(g-peelAt[i]))});});
    if(hoverIdx>=0&&peelGoal[hoverIdx])clearHover();}
   peelMoves.forEach((m,i)=>{const u=Math.min(1,(now-m.at)/1000/m.dur);peelAt[i]=m.from+(m.to-m.from)*u;writePart(i);if(u>=1)peelMoves.delete(i);touched=true;});
   if(touched){partTexture.needsUpdate=true;selectionTexture.needsUpdate=true;markerGeometry.attributes.position.needsUpdate=true;dirty=true;}
  };
  // The scalpel's hover: once the pointer rests (90 ms) the part under it lights, and after 400 ms its name shows with
  // what to do; while it sweeps, the light follows at most every 110 ms, and only on machines where finding the part is
  // cheap. On a phone one tap lights and names the part instead. Two clicks or taps on it peel it.
  const scalpelTag=document.createElement('div');scalpelTag.className='scalpel-tag';scalpelTag.setAttribute('aria-hidden','true');scalpelTag.hidden=true;scalpelTag.appendChild(document.createElement('b'));scalpelTag.appendChild(document.createElement('span'));el.appendChild(scalpelTag);
  const rest={x:0,y:0,at:0,cast:true,inside:false};let hoverIdx=-1,lastLit=-1,hoverGlow=0,tagFor=-1,tagAt={x:0,y:0},tagUntil=0,lastCastAt=0,castMs=0,wasScalpel=false,singleTimer=0;
  let lastScalpelTap:{at:number;x:number;y:number;i:number}|null=null;
  const hideTag=()=>{if(tagFor<0)return;tagFor=-1;scalpelTag.classList.remove('is-on');};
  const clearHover=()=>{hoverIdx=-1;tagUntil=0;hideTag();dirty=true;};
  const light=(i:number)=>{if(i===hoverIdx)return;hoverIdx=i;if(i>=0){lastLit=i;hoverGlow=0;}hideTag();dirty=true;};
  const showTag=(i:number,x:number,y:number,touch:boolean)=>{const name=atlas.parts[i].name;scalpelTag.firstElementChild!.textContent=name.charAt(0).toUpperCase()+name.slice(1);scalpelTag.lastElementChild!.textContent=touch?'Double-tap to peel':'Double-click to peel';scalpelTag.hidden=false;
   const w=scalpelTag.offsetWidth||200,h=scalpelTag.offsetHeight||44,left=Math.max(8,Math.min(x+18,el.clientWidth-w-8)),top=Math.max(8,Math.min(touch?y-h-30:y+20,el.clientHeight-h-8));
   scalpelTag.style.transform=`translate(${left.toFixed(1)}px,${top.toFixed(1)}px)`;tagFor=i;tagAt={x,y};scalpelTag.classList.remove('is-on');void scalpelTag.offsetWidth;scalpelTag.classList.add('is-on');};
  // The nearest part under a screen point that can be peeled: boxes first, nearest first, so most parts are never tested.
  const castAt=(x:number,y:number)=>{const t0=performance.now();aim(x,y);const solid=atlas.parts.some((p,i)=>p.system!=='integumentary'&&data[i*4+3]>.5),near:[number,number][]=[];
   pickers.forEach((mesh,i)=>{if(!mesh||data[i*4+3]<.5||peelGoal[i]||(solid&&atlas.parts[i].system==='integumentary'))return;worldBox.copy(bounds[i]).translate(mesh.position);if(raycaster.ray.intersectBox(worldBox,hitPoint))near.push([hitPoint.distanceTo(raycaster.ray.origin),i]);});
   near.sort((a,b)=>a[0]-b[0]);let nearest=Infinity,found=-1;for(const [d,i] of near){if(d>nearest)break;const h=raycaster.intersectObject(pickers[i]!,false)[0];if(h&&h.distance<nearest){nearest=h.distance;found=i;}}
   castMs=castMs*.7+(performance.now()-t0)*.3;return found;};
  if(probeRef)probeRef.current=(ids:string[])=>{const box=new T.Box3(),b=new T.Box3();atlas.parts.forEach((p,i)=>{const m=pickers[i];if(m&&ids.includes(p.id))box.union(b.copy(bounds[i]).translate(m.position));});
   if(box.isEmpty())return [];const c=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3()),rect=renderer.domElement.getBoundingClientRect(),out:string[]=[];
   for(const [dx,dy] of [[0,0],[-.2,0],[.2,0],[0,-.2],[0,.2]]){const q=c.clone().add(new T.Vector3(dx*size.x,dy*size.y,0)).project(camera);if(Math.abs(q.x)>1||Math.abs(q.y)>1)continue;
    const i=castAt((q.x+1)/2*rect.width,(1-q.y)/2*rect.height);if(i>=0&&!out.includes(atlas.parts[i].id))out.push(atlas.parts[i].id);}
   return out;};
  const stepScalpel=(now:number,dt:number)=>{
   const on=scalpelRef.current;
   if(on!==wasScalpel){wasScalpel=on;renderer.domElement.style.cursor=on?SCALPEL_CURSOR:'';if(!on){clearHover();lastScalpelTap=null;clearTimeout(singleTimer);}dirty=true;}
   if(on&&rest.inside&&!rest.cast&&now-rest.at>=PEEL.lightAfter*1000){rest.cast=true;light(castAt(rest.x,rest.y));}
   if(on&&rest.inside&&hoverIdx>=0&&tagFor!==hoverIdx&&rest.cast&&now-rest.at>=PEEL.nameAfter*1000)showTag(hoverIdx,rest.x,rest.y,false);
   if(tagUntil&&now>tagUntil)clearHover();
   const goal=hoverIdx>=0?1:0;if(hoverGlow!==goal){hoverGlow=reducedMotion()?goal:T.MathUtils.clamp(hoverGlow+(goal?1:-1)*dt/.14,0,1);dirty=true;}
   focusFx.uHover.value=ease.out(hoverGlow);focusFx.uHoverIndex.value=lastLit;};
  const peelNow=(i:number,touch:boolean)=>{clearHover();rest.at=performance.now()+PEEL.out*500;rest.cast=false;peelCb.current?.(atlas.parts[i].id,touch?'double_tap':'double_click');};
  const scalpelMove=(e:PointerEvent)=>{const rect=renderer.domElement.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top,now=performance.now();
   if(e.buttons){rest.inside=false;if(hoverIdx>=0)clearHover();return;}
   rest.inside=true;if(Math.hypot(x-rest.x,y-rest.y)>3){rest.x=x;rest.y=y;rest.at=now;rest.cast=false;}
   if(tagFor>=0&&Math.hypot(x-tagAt.x,y-tagAt.y)>14)hideTag();
   if(now-lastCastAt>110&&castMs<5){lastCastAt=now;light(castAt(x,y));}};
  const scalpelUp=(e:PointerEvent)=>{const rect=renderer.domElement.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top,touch=e.pointerType==='touch',now=performance.now(),i=castAt(x,y),prev=lastScalpelTap;
   clearTimeout(singleTimer);
   if(prev&&now-prev.at<(touch?PEEL.doubleTapMs:PEEL.doubleMs)&&Math.hypot(x-prev.x,y-prev.y)<(touch?30:10)){lastScalpelTap=null;const j=i>=0?i:prev.i;if(j>=0)peelNow(j,touch);else scalpelTapCb.current?.({kind:'miss',touch});return;}
   lastScalpelTap={at:now,x,y,i};
   if(touch&&i>=0){light(i);showTag(i,x,y,true);tagUntil=now+1800;}
   if(i>=0)singleTimer=window.setTimeout(()=>scalpelTapCb.current?.({kind:'single',touch}),touch?PEEL.doubleTapMs:PEEL.doubleMs);};
  let staged:boolean|null=null;
  const stage=(dark:boolean)=>{const c=dark?STAGE.dark:STAGE.light;renderer.setClearColor(c.clear,c.alpha);const rim1=ring.material as T.MeshBasicMaterial,rim2=innerRing.material as T.MeshBasicMaterial;rim1.color.set(c.ring);rim1.opacity=c.ringOpacity;rim2.color.set(c.inner);rim2.opacity=c.innerOpacity;markerMaterial.color.set(c.marker);ghostMaterial.color.set(dark?0x8c969f:0x7d8892);shellMaterial.color.set(dark?0x8c969f:0x7d8892);focusFx.uGlowColour.value.setRGB(...(dark?[.5,.85,.69]:[.25,.63,.47]) as [number,number,number]);staged=dark;dirty=true;};
  // Peek marker (handoff T2): a pin pops where the part was tapped and its name pops beside it; both leave on Learn more,
  // on another selection, or when the selection clears.
  const peekDot=new T.Mesh(new T.SphereGeometry(1,14,12),new T.MeshBasicMaterial({color:0xf4f5f6,toneMapped:false,transparent:true,depthTest:false}));peekDot.renderOrder=11;peekDot.visible=false;scene.add(peekDot);
  const peekTag=document.createElement('div');peekTag.className='peek-tag';peekTag.hidden=true;el.appendChild(peekTag);
  let peekMark:{i:number;p:T.Vector3;n:T.Vector3;at:number}|null=null,peekShown=0;
  const placePeek=(s:SceneState,now:number)=>{
   const m=peekMark,keep=!!m&&s.selected.length===1&&s.selected[0]===atlas.parts[m.i].id&&!s.isolate&&fp<.01&&amount<.05;
   if(!keep){if(peekShown){peekShown=0;peekDot.visible=false;peekTag.hidden=true;}if(m&&s.selected[0]!==atlas.parts[m.i].id)peekMark=null;return false;}
   const host=pickers[m.i];if(!host)return false;
   const world=m.p.clone().add(host.position),unit=2*camera.position.distanceTo(world)*Math.tan(T.MathUtils.degToRad(camera.fov/2))/Math.max(1,el.clientHeight),t=(now-m.at)/1000,still=reducedMotion();
   const pop=still?1:T.MathUtils.lerp(.6,1,Math.min(1,springAt('snappy',t))),fade=still?1:Math.min(1,t/.12);
   peekDot.visible=true;peekDot.position.copy(world).addScaledVector(m.n,unit*2);peekDot.scale.setScalar(unit*4*pop);(peekDot.material as T.MeshBasicMaterial).opacity=fade;(peekDot.material as T.MeshBasicMaterial).color.set(shade.current?0xf4f5f6:0x2a2d31);
   const v=peekDot.position.clone().project(camera),x=(v.x+1)*el.clientWidth/2,y=(1-v.y)*el.clientHeight/2;
   const name=atlas.parts[m.i].name;if(peekTag.textContent!==name)peekTag.textContent=name.charAt(0).toUpperCase()+name.slice(1);
   const tt=still?1:Math.max(0,t-.04);peekTag.hidden=false;peekTag.style.opacity=String(Math.min(1,tt/.12));peekTag.style.transform=`translate(${(x+14).toFixed(1)}px,${y.toFixed(1)}px) translateY(-50%) scale(${(still?1:T.MathUtils.lerp(.92,1,Math.min(1,springAt('snappy',tt)))).toFixed(3)})`;
   peekShown=1;return t<.6;};
  const hover=document.createElement('div');hover.className='part-hover';hover.setAttribute('role','tooltip');hover.hidden=true;el.appendChild(hover);
  type Target={index:number;x:number;y:number;left:number;right:number;top:number;bottom:number};let targets:Target[]=[];
  const projected=new T.Vector3();
  const findTarget=(x:number,y:number,radius:number)=>{
   let best=-1,score=Infinity;
   for(const t of targets){const dx=Math.max(t.left-x,0,x-t.right),dy=Math.max(t.top-y,0,y-t.bottom),distance=Math.hypot(dx,dy);if(distance>radius)continue;const candidate=distance+Math.hypot(t.x-x,t.y-y)*.025;if(candidate<score){score=candidate;best=t.index;}}
   return best;
  };
  // The focus move, as shader inputs. dissolve: the rest of the body fades out (screen-door, so no organ shows
  // through); glow: a mint rim on the structure while it moves; tint: the peek's mint; subjectOnly/overlay: the pass
  // that draws the structure sharp over the blurred surroundings.
  const focusFx={uDissolve:{value:0},uGlow:{value:0},uTint:{value:1},uSubjectOnly:{value:0},uOverlay:{value:1},uGlowColour:{value:new T.Color(.5,.85,.69)},uHover:{value:0},uHoverIndex:{value:-1}};
  const DITHER='float bayer4(vec2 p){ ivec2 q=ivec2(mod(p,4.)); int i=q.x+q.y*4; float m[16]=float[16](0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.); return (m[i]+.5)/16.; }\n';
    // Kinds: the body itself; 'ghost', a neighbour's glass in focus; 'shell-depth' and 'shell', the search x-ray (the rest of
  // the body as one layer of glass, its nearest surface only, so layers never add up to an opaque block again).
  const materialFor=(system:string,kind:'body'|'ghost'|'shell-depth'|'shell'='body')=>{
   const ghost=kind!=='body',shell=kind==='shell'||kind==='shell-depth';
   const m=ghost
    // Neighbours in focus, as in the Playground: subdued grey glass that never hides the structure.
    ?new T.MeshStandardMaterial({color:0x8c969f,transparent:true,opacity:.2,depthWrite:false,roughness:.9,side:T.DoubleSide,envMap:env.texture,envMapIntensity:RIG.environment})
    :new T.MeshStandardMaterial({color:SYSTEMS.find(s=>s.id===system)?.color??'#aebbb8',metalness:.08,roughness:.53,envMap:env.texture,envMapIntensity:RIG.environment,side:T.DoubleSide,transparent:system==='integumentary',opacity:system==='integumentary'?.1:1,depthWrite:system!=='integumentary'});
   m.onBeforeCompile=shader=>{
    shader.uniforms.partState={value:partTexture};shader.uniforms.selectionState={value:selectionTexture};shader.uniforms.stateWidth={value:width};Object.assign(shader.uniforms,focusFx);
    shader.vertexShader='attribute float partIndex; uniform sampler2D partState; uniform sampler2D selectionState; uniform float stateWidth; varying float partVisible; varying float partSelected; varying float partGhost; varying float partSubject; varying float partPeel; varying float vPartIndex;\n'+shader.vertexShader;
    shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvec2 stateUv = vec2((partIndex + 0.5) / stateWidth, 0.5); vec4 state = texture2D(partState, stateUv); transformed += state.xyz; partVisible = state.w; vec4 sel = texture2D(selectionState, stateUv); partSelected = sel.r; partGhost = sel.g; partSubject = sel.b; partPeel = sel.a; vPartIndex = partIndex;');
    shader.fragmentShader='uniform float uDissolve; uniform float uGlow; uniform float uTint; uniform float uSubjectOnly; uniform float uOverlay; uniform vec3 uGlowColour; uniform float uHover; uniform float uHoverIndex; varying float partVisible; varying float partSelected; varying float partGhost; varying float partSubject; varying float partPeel; varying float vPartIndex;\n'+DITHER+shader.fragmentShader;
    shader.fragmentShader=shader.fragmentShader.replace('#include <clipping_planes_fragment>',shell?'#include <clipping_planes_fragment>\nif (partVisible < 0.5 || partSubject > 0.5 || uSubjectOnly > 0.5) discard;':ghost?'#include <clipping_planes_fragment>\nif (partVisible < 0.5 || partGhost < 0.5 || uSubjectOnly > 0.5) discard;':'#include <clipping_planes_fragment>\nfloat vis = uSubjectOnly > 0.5 ? partSubject * uOverlay : partVisible * mix(1.0, 1.0 - uDissolve, 1.0 - partSubject);\nif (vis < bayer4(gl_FragCoord.xy)) discard;');
    shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\nfloat leave = uDissolve * (1.0 - partSubject); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(.299,.587,.114))) * .7, leave * .8);\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.212, 0.686, 0.434), partSelected * 0.55 * uTint);\nfloat lit = uHover * (1.0 - step(0.5, abs(vPartIndex - uHoverIndex)));\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(.299,.587,.114))), partPeel * .9) * (1.0 + .3 * partPeel + .16 * lit);\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.212, 0.686, 0.434), lit * .16);');
    if(!ghost)shader.fragmentShader=shader.fragmentShader.replace('#include <dithering_fragment>','#include <dithering_fragment>\nfloat rim = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.4);\ngl_FragColor.rgb += uGlowColour * rim * uGlow * partSubject;');
   };
   // Both kinds share one onBeforeCompile, whose source text three.js uses as the program's cache key: without its own
   // key the neighbours' glass could be handed the body's program (which discards neighbours) and never show.
   if(kind==='shell-depth'){m.colorWrite=false;m.transparent=false;m.depthWrite=true;}
   m.customProgramCacheKey=()=>`anatomy-part-${kind}`;materials.push(m);return m;
  };
  const mats=new Map(SYSTEMS.map(s=>[s.id,materialFor(s.id)])),ghostMaterial=materialFor('ghost','ghost') as T.MeshStandardMaterial;
  // The search x-ray: after the body (whose other parts dissolve away), the depth of its nearest surface, then glass drawn
  // on that surface only. Shown while `see` is above zero.
  const shellDepth=materialFor('shell-depth','shell-depth'),shellMaterial=materialFor('shell','shell') as T.MeshStandardMaterial;
  const shellGroup=new T.Group();shellGroup.visible=false;scene.add(shellGroup);let see=0;
  // Neighbours: one glass mesh per neighbouring part, rebuilt only when the set changes.
  const ghostGroup=new T.Group();scene.add(ghostGroup);let ghostKey='';
  // Only parts that have arrived count towards the key, so neighbours still streaming in are added when they land.
  const setGhosts=(all:number[])=>{const list=all.filter(i=>pickers[i]),key=list.join(',');if(key===ghostKey)return;ghostKey=key;ghostGroup.clear();for(const i of list){const g=pickers[i];if(!g)continue;const m=new T.Mesh(g.geometry,ghostMaterial);m.frustumCulled=false;m.renderOrder=2;ghostGroup.add(m);}};
  // Parts arrive outside-in from the stream copy when this browser can use it (model-stream.ts), otherwise, or for
  // anything the stream fails to deliver, from the canonical chunks. Taps work from the first moment (a tap that a missing part might sit in front of is held, below); `outerIn` marks the outer body;
  // `ready` still means every part is in, as before.
  const added=new Uint8Array(atlas.parts.length),partIndex=new Map(atlas.parts.map((p,i)=>[p.id,i]));let outerIn=false,viewShown=false,shown=0,prioritySent=false;
  const addParts=(list:PartData[])=>{
   const groups=new Map<string,T.BufferGeometry[]>();
   for(const {index:i,positions,normals,indices} of list){
    if(added[i])continue;added[i]=1;const p=atlas.parts[i];
    const g=new T.BufferGeometry();g.setAttribute('position',new T.BufferAttribute(positions,3));
    // GPU normalized signed-short normals keep the complete atlas compact in memory.
    g.setAttribute('normal',new T.BufferAttribute(normals,3,true));g.setIndex(new T.BufferAttribute(indices,1));
    g.boundingBox=bounds[i].clone();g.computeBoundingSphere();const pick=new T.Mesh(g);pick.matrixAutoUpdate=false;pick.position.set(data[i*4],data[i*4+1],data[i*4+2]);pick.updateMatrix();pick.updateMatrixWorld(true);pickers[i]=pick;geometries.push(g);
    g.setAttribute('partIndex',new T.BufferAttribute(new Float32Array(p.vertexCount).fill(i),1));
    const list=groups.get(p.system)??[];list.push(g);groups.set(p.system,list);
   }
   groups.forEach((gs,system)=>{const geometry=mergeGeometries(gs,false);if(!geometry)throw new Error('Could not assemble anatomy geometry.');geometries.push(geometry);const mesh=new T.Mesh(geometry,mats.get(system as never));mesh.frustumCulled=false;scene.add(mesh);
    if(system==='integumentary')return;const depth=new T.Mesh(geometry,shellDepth),glass=new T.Mesh(geometry,shellMaterial);depth.frustumCulled=glass.frustumCulled=false;depth.renderOrder=1;glass.renderOrder=3;shellGroup.add(depth,glass);});
   lastState=null;dirty=true;retryTap();
   // A linked structure is in: the page can show its focus view without waiting for the rest of the body.
   if(!prioritySent&&first.current.length&&first.current.every(id=>{const i=partIndex.get(id);return i!==undefined&&!!added[i];})){prioritySent=true;milestone.current?.('priority');}
  };
  const report=(n:number)=>{n=Math.max(shown,Math.min(99,Math.floor(n)));if(n!==shown){shown=n;onProgress(n);}};
  const reached=(outer:boolean,view:boolean)=>{if(outer&&!outerIn){outerIn=true;milestone.current?.('outer');}if(view&&!viewShown){viewShown=true;milestone.current?.('view');}};
  const loadCanonical=async(ci:number)=>{
   const chunk=atlas.chunks[ci],compressed=!!chunk.gzip&&typeof DecompressionStream!=='undefined';const response=await fetch(compressed?chunk.gzip!:chunk.url,{signal:abort.signal});const buffer=await decodeModelResponse(response,chunk.bytes,compressed);if(disposed)return;
   addParts(atlas.parts.flatMap((p,index)=>p.chunk===ci?[{index,positions:new Float32Array(buffer,p.positions,p.vertexCount*3),normals:new Int16Array(buffer,p.normals,p.vertexCount*3),indices:new Uint32Array(buffer,p.indices,p.indexCount)}]:[]));
  };
  const loadStream=async()=>{
   const stream=await preloadStream();if(!stream||disposed||!matchesAtlas(stream,atlas))return;
   const m=stream;void pruneStore(m);const total=m.chunks.reduce((a,c)=>a+c.gzipBytes,0),taken=new Uint8Array(m.chunks.length),left:Record<Tier,number>={outer:0,inner:0,hidden:0};let bytes=0;
   m.chunks.forEach(c=>left[c.tier]++);
   // Next: a chunk holding a linked or selected structure that hasn't arrived (a shared link, a search during loading), else the next one outside-in.
   let failed=false;
   const next=()=>{if(failed)return -1;for(const id of [...first.current,...latest.current.selected]){const i=partIndex.get(id);if(i!==undefined&&!added[i]&&!taken[m.parts[i][0]])return m.parts[i][0];}return taken.indexOf(0);};
   try{await Promise.all(Array.from({length:2},async()=>{for(let c=next();c>=0&&!disposed;c=next()){taken[c]=1;const parts=await loadStreamChunk(m,atlas,c,abort.signal).catch(e=>{failed=true;throw e;});if(disposed)return;addParts(parts);left[m.chunks[c].tier]--;bytes+=m.chunks[c].gzipBytes;reached(!left.outer,!left.outer&&!left.inner);report(bytes/total*100);}}));}
   catch(e){if(disposed||(e instanceof DOMException&&e.name==='AbortError'))return;console.warn('Stream model failed; loading the remaining parts from the canonical files.',e);}
  };
  (async()=>{try{
   await loadStream();if(disposed)return;
   const missing=[...new Set(atlas.parts.flatMap((p,i)=>added[i]?[]:[p.chunk]))];let cursor=0,count=0;
   await Promise.all(Array.from({length:3},async()=>{while(cursor<missing.length&&!disposed){const ci=missing[cursor++];await loadCanonical(ci);count++;report(count/missing.length*100);}}));
   if(!disposed){reached(true,true);ready=true;dirty=true;onProgress(100);
    // Warm the focus blur once the body is in, in idle time, so the first Learn more starts at once.
    if('requestIdleCallback' in window)requestIdleCallback(()=>warmFocus(),{timeout:2000});else setTimeout(()=>warmFocus(),500);}
  }catch(e){if(!disposed)onError(e instanceof Error?e.message:'Could not load the anatomy.');}})();
  // The assembled body fills the screen space the panels leave free (app/insets.ts), centred in it; exploding blends
  // towards the inventory framing, which uses the whole screen.
  const BODY={centre:.86,height:1.86,width:.8};
  // Seconds, from the handoff: focus and feature moves, pin to pin, and back to the body.
  const DURATION={view:.9,focus:.95,feature:.9,next:.5,back:.85,reframe:.45};
  const fit=(view:string,extent=0,dur=0,apply=true):Shot=>{
   const w=el.clientWidth,h=el.clientHeight,mobile=w<768,tan=Math.tan(T.MathUtils.degToRad(camera.fov/2)),area=freeArea(el);
   const freeW=Math.max(120,area.right-area.left),freeH=Math.max(120,area.bottom-area.top);
   const bodyDistance=Math.max(BODY.height/2/tan*(h/freeH),BODY.width/2/tan/camera.aspect*(w/freeW));
   const reservedHeight=mobile?350:270;const availableAspect=Math.max(.35,(w-(mobile?40:340))/Math.max(160,h-reservedHeight));const atlasDistance=Math.max(packingHeight,packingWidth/availableAspect)/(2*tan)*(h/Math.max(160,h-reservedHeight))*1.08;
   const distance=T.MathUtils.lerp(bodyDistance,Math.max(.2,atlasDistance),extent);
   const viewDir=view==='front'?new T.Vector3(0,.02,1):view==='back'?new T.Vector3(0,.02,-1):view==='side'?new T.Vector3(1,.02,0):new T.Vector3(.35,.06,1).normalize();
   // Exploding turns the camera towards the front gradually (35% to 75%), rather than cutting to it at one point.
   const toFront=T.MathUtils.smoothstep(amount,.35,.75),direction=viewDir.clone().lerp(new T.Vector3(0,.02,1),toFront).normalize();
   // Centred on the screen as in the handoff, moved sideways only as far as a panel would otherwise cover the body.
   const bodyPx=BODY.width*h/(2*tan*bodyDistance),cx=freeW<bodyPx?(area.left+area.right)/2:Math.min(Math.max(w/2,area.left+bodyPx/2),area.right-bodyPx/2);
   const keep=1-Math.min(1,extent*1.5);
   const target=new T.Vector3(extent>.1&&!mobile?-packingWidth*.12*Math.min(1,extent*2):0,T.MathUtils.lerp(BODY.centre,.85,Math.min(1,extent*2)),0);
   const to:Shot={target,pos:target.clone().addScaledVector(direction,distance),off:[(w/2-cx)*keep,(h/2-(area.top+area.bottom)/2)*keep]};if(held&&!extent){to.target.copy(held.target);to.pos.copy(held.pos);}if(apply)flyTo(to,dur);return to;
  };
  const resize=()=>{layoutKey='';lastState=null;renderer.setPixelRatio(ratio(el.clientWidth<768||el.clientHeight<600));camera.aspect=el.clientWidth/el.clientHeight;camera.updateProjectionMatrix();renderer.setSize(el.clientWidth,el.clientHeight);if(!latest.current.isolate&&!fp)fit(latest.current.view,amount);};const observer=new ResizeObserver(resize);observer.observe(el);
  const raycaster=new T.Raycaster(),pointer=new T.Vector2(),tap=new PointerTap(),worldBox=new T.Box3(),hitPoint=new T.Vector3();
  // Placing: only the open structure takes the pin, wherever the tap lands on it (ghosts are glass, not in the way).
  const hostMesh=()=>{const s=latest.current;return s.isolate&&s.selected.length===1?pickers[atlas.parts.findIndex(p=>p.id===s.selected[0])]:undefined;};
  const aim=(x:number,y:number)=>{const rect=renderer.domElement.getBoundingClientRect();pointer.set(x/rect.width*2-1,-y/rect.height*2+1);raycaster.setFromCamera(pointer,camera);};
  const placeAt=(x:number,y:number,drop:boolean)=>{const m=hostMesh(),pl=placingRef.current;if(!m||!pl)return;aim(x,y);
   const hit=raycaster.intersectObject(m,false)[0];if(!hit){if(drop)placeCb.current?.({refused:'miss'});return;}
   const r=anchorAt(hit,m,raycaster.ray,new Set(pl.invalid));if(!r.ok){if(drop)placeCb.current?.({refused:r.reason});return;}
   dropNext=drop;placeCb.current?.({anchor:r.anchor,moved:!drop});};
  const down=(e:PointerEvent)=>{stopFloat();hover.hidden=true;
   // Grabbing the placed pin nudges it: the view holds still, and on a phone the pin rides 48 px above the finger.
   if(placingRef.current?.anchor){const rect=renderer.domElement.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top;
    if(draftLayer.near(camera,rect.width,rect.height,x,y,e.pointerType==='touch'?28:16)){const a=draftLayer.screen(camera,rect.width,rect.height);dragging={id:e.pointerId,dx:e.pointerType==='touch'?0:a.x-x,dy:e.pointerType==='touch'?-48:a.y-y};controls.enabled=false;renderer.domElement.setPointerCapture(e.pointerId);return;}}
   tap.down(e.pointerId,e.clientX,e.clientY,e.pointerType==='touch'?12:5);};
  const move=(e:PointerEvent)=>{
   if(scalpelRef.current&&!placingRef.current){tap.move(e.pointerId,e.clientX,e.clientY);hover.hidden=true;if(e.pointerType!=='touch')scalpelMove(e);return;}
   if(dragging&&e.pointerId===dragging.id){const rect=renderer.domElement.getBoundingClientRect();placeAt(e.clientX-rect.left+dragging.dx,e.clientY-rect.top+dragging.dy,false);return;}
   if(placingRef.current){tap.move(e.pointerId,e.clientX,e.clientY);hover.hidden=true;const rect=el.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top,mouse=e.pointerType==='mouse'&&!e.buttons;
    const free=mouse&&!placingRef.current.anchor;follower.hidden=!free;if(free){follower.style.transform=`translate(${x}px,${y}px)`;}
    const over=mouse&&!!placingRef.current.anchor&&draftLayer.near(camera,rect.width,rect.height,x,y,16);
    renderer.domElement.style.cursor=free?'none':over?'grab':e.buttons?'grabbing':'crosshair';return;}
   tap.move(e.pointerId,e.clientX,e.clientY);if(e.buttons||amount<.5||e.pointerType==='touch'){hover.hidden=true;return;}const rect=el.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top,index=findTarget(x,y,12);hover.hidden=index<0;renderer.domElement.style.cursor=index<0?'grab':'pointer';if(index>=0){hover.textContent=atlas.parts[index].name;hover.style.left=`${Math.max(8,Math.min(x+14,el.clientWidth-260))}px`;hover.style.top=`${Math.max(8,Math.min(y+18,el.clientHeight-55))}px`;}};
  const cancel=(e:PointerEvent)=>{tap.cancel(e.pointerId);if(dragging&&e.pointerId===dragging.id){dragging=null;controls.enabled=true;}};
  const leave=()=>{follower.hidden=true;rest.inside=false;if(hoverIdx>=0&&!tagUntil)clearHover();};renderer.domElement.addEventListener('pointerleave',leave);
  // A tap held because a part that might be in front of the hit is still on its way; tried again when parts arrive,
  // and dropped if the camera has moved since or it has waited longer than HOLD_MS (a late selection would surprise).
  const HOLD_MS=3000;
  let pendingTap:{ray:T.Ray;x:number;y:number;touch:boolean;camera:T.Matrix4;at:number}|null=null;const offset=new T.Vector3();
  const resolveTap=(x:number,y:number,touch:boolean,at=performance.now()):'held'|'answered'|'missed'=>{
   let nearest=Infinity,found=-1;const best:{hit:T.Intersection|null;seen:{i:number;hit:T.Intersection}|null}={hit:null,seen:null};const hasSolid=atlas.parts.some((p,i)=>p.system!=='integumentary'&&data[i*4+3]>.5);
   pickers.forEach((mesh,i)=>{if(!mesh||data[i*4+3]<.5||peelGoal[i]||(fp>.5&&!selectedData[i*4+2])||(hasSolid&&atlas.parts[i].system==='integumentary'))return;worldBox.copy(bounds[i]).translate(mesh.position);if(!raycaster.ray.intersectBox(worldBox,hitPoint))return;const hits=raycaster.intersectObject(mesh,false);if(hits[0]&&see>.5&&selectedData[i*4+2]&&(!best.seen||hits[0].distance<best.seen.hit.distance))best.seen={i,hit:hits[0]};if(hits[0]&&hits[0].distance<nearest){nearest=hits[0].distance;found=i;best.hit=hits[0];}});
   // In the search x-ray the chosen structure shows through the glass, so a tap on it keeps it rather than the glass in front.
   if(best.seen){nearest=best.seen.hit.distance;found=best.seen.i;best.hit=best.seen.hit;}
   if(!ready)for(let i=0;i<atlas.parts.length;i++){if(added[i]||data[i*4+3]<.5||peelGoal[i]||(hasSolid&&atlas.parts[i].system==='integumentary'))continue;worldBox.copy(bounds[i]).translate(offset.set(data[i*4],data[i*4+1],data[i*4+2]));if(raycaster.ray.intersectBox(worldBox,hitPoint)&&hitPoint.distanceTo(raycaster.ray.origin)<nearest){pendingTap={ray:raycaster.ray.clone(),x,y,touch,camera:camera.matrixWorld.clone(),at};return 'held';}}
   const pinHit=publishedLayer.hit(raycaster);if(pinHit&&pinHit.distance<=nearest){pickPin.current(pinHit.object.userData.pinId);return 'answered';}
   if(found<0&&amount>.45)found=findTarget(x,y,touch?24:16);if(found>=0&&added[found]){hover.hidden=true;
    // The peek's marker: a small pin and the part's name where the tap landed (in the part's own frame, so it follows an explode).
    const h=best.hit,n=h?.face?.normal;peekMark=h&&pickers[found]?{i:found,p:h.point.clone().sub(pickers[found]!.position),n:n?n.clone().transformDirection(pickers[found]!.matrixWorld):new T.Vector3(0,0,1),at:performance.now()}:null;
    select.current(atlas.parts[found].id);return 'answered';}
   return 'missed';
  };
  function retryTap(){if(!pendingTap)return;const t=pendingTap;pendingTap=null;const waitMs=performance.now()-t.at;if(waitMs>HOLD_MS){loadingTap.current?.({result:'dropped',reason:'timeout',waitMs});return;}if(!t.camera.equals(camera.matrixWorld)){loadingTap.current?.({result:'dropped',reason:'moved',waitMs});return;}raycaster.ray.copy(t.ray);if(resolveTap(t.x,t.y,t.touch,t.at)!=='held')loadingTap.current?.({result:'resolved',waitMs});}
  const up=(e:PointerEvent)=>{
   if(dragging&&e.pointerId===dragging.id){dragging=null;controls.enabled=true;return;}
   const validTap=tap.up(e.pointerId,e.clientX,e.clientY);if(!validTap)return;
   if(placingRef.current){const rect=renderer.domElement.getBoundingClientRect();placeAt(e.clientX-rect.left,e.clientY-rect.top,true);return;}
   if(scalpelRef.current){scalpelUp(e);return;}
   if(pendingTap){loadingTap.current?.({result:'dropped',reason:'replaced',waitMs:performance.now()-pendingTap.at});pendingTap=null;}const loading=!ready;const rect=renderer.domElement.getBoundingClientRect();pointer.set((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1);raycaster.setFromCamera(pointer,camera);
   const result=resolveTap(e.clientX-rect.left,e.clientY-rect.top,e.pointerType==='touch');if(loading)loadingTap.current?.({result});
  };
  renderer.domElement.addEventListener('pointerdown',down);renderer.domElement.addEventListener('pointermove',move);renderer.domElement.addEventListener('pointerup',up);renderer.domElement.addEventListener('pointercancel',cancel);
  const clock=new T.Clock();let lastExtent=-1;
  // Smoothness, measured once per visit after loading: frames drawn on consecutive ticks (the model moving), however slow,
  // so a struggling phone still reports, and the time to draw each.
  let lastHover:string|null|undefined,lastLabels:string|undefined,lastBehind:boolean|undefined,tintKey='',tintAt=0,tintFadeAt=0;
  const focusBlur=new FocusBlur(renderer,()=>el.clientWidth<768);
  // Everything the first Learn more draws for the first time (the blur, the neighbours' glass), compiled ahead: once the
  // body is in, and again as soon as a part is chosen (the peek always comes first).
  let warmed=false;const warmFocus=()=>{if(disposed||warmed)return;const g=pickers.find(Boolean);if(!g)return;warmed=true;const probe=new T.Mesh(g.geometry,ghostMaterial);probe.frustumCulled=false;ghostGroup.add(probe);const pins=publishedLayer.warmup(g.geometry);pins.objects.forEach(o=>scene.add(o));const was=ghostGroup.visible,wasShell=shellGroup.visible;ghostGroup.visible=shellGroup.visible=true;focusBlur.warm(scene,camera);ghostGroup.visible=was;shellGroup.visible=wasShell;ghostGroup.remove(probe);pins.objects.forEach(o=>scene.remove(o));dirty=true;};
  const VIEWS:Record<string,T.Vector3>={front:new T.Vector3(0,.02,1),back:new T.Vector3(0,.02,-1),side:new T.Vector3(1,.02,0),'three-quarter':new T.Vector3(.35,.06,1)};
  let tick=0,lastDrawnTick=-2,lastDrawn=0,perfSent=false;const gaps:number[]=[],costs:number[]=[];const median=(a:number[])=>[...a].sort((x,y)=>x-y)[a.length>>1];
  const animate=()=>{
   if(disposed)return;frame=requestAnimationFrame(animate);tick++;const dt=Math.min(clock.getDelta(),.05),s=latest.current;
   // Theme first: the stage visibility below depends on it, and a frame drawn in between would stay on screen.
   if(shade.current!==staged)stage(shade.current);
   const changed=lastState?.visible!==s.visible||lastState?.selected!==s.selected||lastState?.isolate!==s.isolate||lastState?.neighbours!==s.neighbours;
   const moving=Math.abs(amount-s.explode)>.0001;
   if(moving){amount=T.MathUtils.damp(amount,s.explode,8,dt);dirty=true;}
   if(changed||moving||lastExtent<0){
    const visible=new Set(s.visible),selection=new Set(s.selected);
    // Focus: the structure's real neighbours stay as glass, chosen to give context without clutter:
    // - the same side of the body only (the right femur never shows the left leg);
    // - related systems: a bone or muscle gets bones, muscles and connective tissue; an organ also gets organs (vessels,
    //   nerves and skin run the length of the body and are never neighbours; nor is the heart's own muscle, unless the
    //   structure is part of the heart);
    // - ranked by the gap between them, so parts that touch come first; up to 5 nearby bones are kept for orientation,
    //   16 in all; parts that wrap the structure are left out, since they would hide it.
    const ghosts=new Set<number>();
    if((s.isolate||fp>0)&&s.neighbours!==false){const box=new T.Box3();atlas.parts.forEach((p,i)=>{if(selection.has(p.id))box.union(bounds[i]);});
     const chosen=atlas.parts.filter(p=>selection.has(p.id)),names=chosen.map(p=>p.name.toLowerCase()).join(' ');
     if(!box.isEmpty()&&chosen.length){const size=box.getSize(new T.Vector3()),reach=Math.max(.03,.15*Math.max(size.x,size.y,size.z)),middle=box.getCenter(new T.Vector3());
      const volume=(b:T.Box3)=>{const v=b.getSize(new T.Vector3());return v.x*v.y*v.z;},own=Math.max(1e-9,volume(box));
      const ownSide=/\bright\b/.test(names)?'right':/\bleft\b/.test(names)?'left':null,other=ownSide==='right'?/\bleft\b/i:ownSide==='left'?/\bright\b/i:null;
      const musculoskeletal=chosen.every(p=>MSK.has(p.system)),inHeart=HEART.test(names);
      const near=atlas.parts.map((p,i)=>{if(selection.has(p.id)||GHOSTLESS.has(p.system)||(musculoskeletal&&!MSK.has(p.system))||(other&&other.test(p.name))||(!inHeart&&HEART.test(p.name)))return null;
       const b=bounds[i],gap=Math.hypot(Math.max(0,b.min.x-box.max.x,box.min.x-b.max.x),Math.max(0,b.min.y-box.max.y,box.min.y-b.max.y),Math.max(0,b.min.z-box.max.z,box.min.z-b.max.z));
       if(gap>reach||b.containsPoint(middle)||volume(b.clone().intersect(box))/own>=.4)return null;return {i,gap,d:centers[i].distanceToSquared(middle),bone:p.system==='skeletal'};}).filter(x=>!!x).sort((a,b)=>a.gap-b.gap||a.d-b.d);
      const bones=near.filter(n=>n.bone).slice(0,5);bones.forEach(n=>ghosts.add(n.i));for(const n of near){if(ghosts.size>=16)break;ghosts.add(n.i);}}}
    const visibleParts=atlas.parts.filter(p=>s.isolate?selection.has(p.id):visible.has(p.system)||selection.has(p.id));
    const nextLayoutKey=visibleParts.map(p=>p.id).join(',')+':'+camera.aspect.toFixed(3);
    if(nextLayoutKey!==layoutKey){const layout=createExplosionLayout(visibleParts,camera.aspect);packingWidth=layout.width;packingHeight=layout.height;atlas.parts.forEach((p,i)=>{const cell=layout.cells.get(p.id);offsets[i]=cell?new T.Vector3(cell.x,cell.y+.85,0):centers[i].clone();});layoutKey=nextLayoutKey;if(amount>.05&&!s.isolate)fit(s.view,Math.max(0,(amount-.3)/.7));}

    atlas.parts.forEach((p,i)=>{
     const c=centers[i],destination=offsets[i];let dx=0,dy=0,dz=0;
     if(amount<=.45){const t=amount/.45;const group=SYSTEMS.findIndex(sys=>sys.id===p.system);const angle=group/SYSTEMS.length*Math.PI*2;dx=Math.sin(angle)*t*.48;dy=(c.y-.85)*t*.28;dz=Math.cos(angle)*t*.48;}
     else {const t=(amount-.45)/.55,group=SYSTEMS.findIndex(sys=>sys.id===p.system),angle=group/SYSTEMS.length*Math.PI*2;dx=T.MathUtils.lerp(Math.sin(angle)*.48,destination.x-c.x,t);dy=T.MathUtils.lerp((c.y-.85)*.28,destination.y-c.y,t);dz=T.MathUtils.lerp(Math.cos(angle)*.48,-c.z,t);}
     const selected=selection.has(p.id),ghost=ghosts.has(i);base.set([dx,dy,dz,visible.has(p.system)||selected?1:0],i*4);writePart(i);selectedData[i*4]=selected?255:0;selectedData[i*4+1]=ghost?255:0;selectedData[i*4+2]=selected?255:0;
     const mesh=pickers[i];if(mesh){mesh.position.set(dx,dy,dz);mesh.updateMatrix();mesh.updateMatrixWorld(true);}
    });setGhosts([...ghosts]);partTexture.needsUpdate=true;selectionTexture.needsUpdate=true;markerGeometry.attributes.position.needsUpdate=true;lastState=s;lastExtent=amount;dirty=true;
   }
   {const now=performance.now();stepPeel(now);stepScalpel(now,dt);}
   if(s.view!==lastView||s.reset!==lastReset){
    if(lastView)held=null;
    if(!s.isolate)fit(s.view,amount,lastView?DURATION.view:0);
    else if(isoShot&&s.view!==lastView){const v=VIEWS[s.view]??VIEWS['three-quarter'],d=camera.position.distanceTo(controls.target);isoShot={target:controls.target.clone(),pos:controls.target.clone().addScaledVector(v.clone().normalize(),d),off:[...off]};flyTo(isoShot,DURATION.view);}
    lastView=s.view;lastReset=s.reset;}
   if(moving&&!s.isolate&&!fp){held=null;fit(s.view,Math.max(0,(amount-.3)/.7));}
   const isolateKey=s.isolate?s.selected.join(',')+':'+s.reset+':'+s.inspectorOpen+':'+camera.aspect+':'+(s.frame??''):'';
   if(isolateKey!==lastIsolate){
    if(s.isolate){const box=new T.Box3();atlas.parts.forEach((p,i)=>{if(s.selected.includes(p.id))box.union(bounds[i]);});
     if(!box.isEmpty()){
      // Learn more: remember the body view to come back to (unless turning round mid-Back), then frame the structure in
      // the space the card leaves. A later change (a tab, a detent, a resize) reframes from where the visitor has turned it.
      const entering=!lastIsolate,sameSelection=lastIsolate.split(':')[0]===s.selected.join(',');if(entering&&fp<=.001)bodyShot=shot();
      const center=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3());const w=el.clientWidth,h=el.clientHeight,{left,right,top,bottom}=freeArea(el);const availableWidth=Math.max(150,right-left),availableHeight=Math.max(40,bottom-top);
      const distance=Math.max(.07,Math.max(size.y*h/availableHeight,size.x*w/availableWidth/camera.aspect,size.z)/(2*Math.tan(T.MathUtils.degToRad(camera.fov/2)))*1.35);controls.maxDistance=Math.max(40,distance*2);
      const from=entering&&fp>.001&&isoShot?isoShot.pos.clone().sub(isoShot.target):entering&&bodyShot?bodyShot.pos.clone().sub(bodyShot.target):camera.position.clone().sub(controls.target);
      const dir=from.normalize();dir.y=T.MathUtils.clamp(dir.y,-.3,.45);dir.normalize();
      isoShot={target:center,pos:center.clone().addScaledVector(dir,distance),off:[w/2-(left+right)/2,h/2-(top+bottom)/2]};
      if(entering){fly=null;startFocus(1);}
      else if(!selectedPinRef.current)flyTo(isoShot,sameSelection?DURATION.reframe:DURATION.focus);
     }
    }else if(lastIsolate){
     // Back: from wherever the camera is now (the visitor may have turned it), to the exact body view that was left,
     // or straight to Ask's look when one comes with it.
     if(fp>=.999||!isoShot)isoShot=shot();if(!bodyShot)bodyShot=fit(s.view,0,0,false);
     const ls=s.look?.length?lookShot(s.look):null;if(ls){bodyShot=ls;lastLook=lookKeyOf(s);}
     fly=null;startFocus(0);
    }
    lastIsolate=isolateKey;
   }
   // Ask's "show": close in on the parts without isolating them (about three times the focus distance, so what lies
   // around them stays in view), from the body view's side. Leaving focus straight into a look is one move: the Back
   // above flies to it. Ignored while isolated, so Back still returns to the body view it left.
   if(!s.isolate&&fp<=.001){const lookKey=lookKeyOf(s);
    if(lookKey!==lastLook){const ls=lookKey?lookShot(s.look!):null;if(ls){held=null;flyTo(ls,DURATION.focus);}lastLook=lookKey;}}
   controls.enableRotate=amount<.8;controls.mouseButtons.LEFT=amount<.8?T.MOUSE.ROTATE:T.MOUSE.PAN;controls.touches.ONE=amount<.8?T.TOUCH.ROTATE:T.TOUCH.PAN;const onStage=amount<.5&&fp<.999,floorOn=false,contactOn=onStage;// The platform rings stay hidden, so they are not part of this check: comparing them with onStage redrew the whole
   // body every frame while nothing moved, which made low-end laptops (school Chromebooks) slow to use.
   if(ground.visible!==floorOn||contact.visible!==contactOn)dirty=true;ground.visible=platform.visible=floorOn;ring.visible=innerRing.visible=false;contact.visible=contactOn;markers.visible=amount>.75;stepFly(dt);applyFloat();if(fpTween){fpTween.t=Math.min(1,fpTween.t+dt/fpTween.dur);fp=fpTween.from+(fpTween.to-fpTween.from)*ease.glide(fpTween.t);if(bodyShot&&isoShot)between(bodyShot,isoShot,fp);
    if(fpTween.t>=1){const to=fpTween.to;fpTween=null;controls.enabled=true;fp=to;
     // A slow move means this device can't afford the blur: keep the frame rate instead.
     if(slowFrames.length>5&&[...slowFrames].sort((a,b)=>a-b)[slowFrames.length>>1]>28)focusBlur.enabled=false;slowFrames.length=0;
     if(to===1&&floatPending&&!reducedMotion()){floatPending=false;floatAt=performance.now();floatStop=0;}
     if(to===0){bodyShot=null;isoShot=null;lastState=null;tintFadeAt=performance.now()+1000;}}}
   {const sm=T.MathUtils.smoothstep,still=reducedMotion();see=still?(s.seeThrough?1:0):T.MathUtils.damp(see,s.seeThrough?1:0,10,dt);if(Math.abs(see-(s.seeThrough?1:0))>.001)dirty=true;else see=s.seeThrough?1:0;
    // The body's own dissolve is a dither, so it runs in the first few frames only; the glass fades in over the rest.
    focusFx.uDissolve.value=Math.max(sm(fp,.05,.8),sm(see,0,.55));ghostMaterial.opacity=.2*sm(fp,.4,.95);ghostGroup.visible=fp>.001;
    // The same glass as the neighbours in focus (and the Playground's): 20%.
    shellMaterial.opacity=.2*see*(1-sm(fp,.1,.6));shellGroup.visible=shellMaterial.opacity>.001;
    focusFx.uGlow.value=still||!fpTween?0:Math.sin(Math.PI*fp)*.55;(contact.material as T.MeshBasicMaterial).opacity=1-sm(fp,0,.4);
    // While a pin is placed, the others step back to 45% (film K7).
    const back=placingRef.current?.45:1;publishedLayer.opacity=sm(fp,.7,1)*back;labels.root.style.opacity=String(sm(fp,.7,1)*back);
    // The peek's mint: it rises as a part is chosen, gives way to the structure's own colours in focus, and after Back
    // holds a second before fading (the page clears the selection as it ends).
    const key=s.selected.join(','),now=performance.now();if(key!==tintKey){tintKey=key;tintAt=now;tintFadeAt=0;if(key)warmFocus();}
    const rise=still?1:Math.min(1,(now-tintAt)/140),fade=tintFadeAt?1-Math.min(1,Math.max(0,(now-tintFadeAt)/350)):1;
    focusFx.uTint.value=ease.out(rise)*fade*(1-sm(fp,0,.4));if(rise<1||(tintFadeAt&&now<tintFadeAt+400))dirty=true;}
   controls.autoRotate=s.rotate&&!s.isolate&&amount<.4;controls.autoRotateSpeed=.65;controls.update();if(controls.autoRotate)dirty=true;camera.updateMatrixWorld();
   if(lamp.current!==placedLight){placedLight=lamp.current;dirty=true;}
   const pinHost=(s.isolate||fp>.01)&&(s.selected.length===1||(!!s.pinMesh&&s.selected.includes(s.pinMesh)))?pickers[atlas.parts.findIndex(p=>p.id===(s.selected.length===1?s.selected[0]:s.pinMesh))]:undefined;
   if(lastPins!==published.current||lastPin!==selectedPinRef.current){
    const sel=selectedPinRef.current;
    if(published.current!==lastPins)publishedLayer.delay=fpTween?(1-fpTween.t)*fpTween.dur*.75:fly?(1-fly.t)*fly.dur*.75:0;
    // A feature: the camera turns to face its pin and comes 1.5x closer; pin to pin it glides; closing returns to the structure.
    if(lastPin!==sel&&s.isolate&&pinHost){publishedLayer.set(published.current,pinHost.geometry??null);publishedLayer.group.position.copy(pinHost.position);
     if(sel){const f=publishedLayer.facing(sel);if(f&&isoShot){const d=isoShot.pos.distanceTo(isoShot.target),n=f.normal.clone();n.y=T.MathUtils.clamp(n.y,-.5,.5);const dir=camera.position.clone().sub(controls.target).normalize().lerp(n.normalize(),.75).normalize(),target=f.point.clone().lerp(isoShot.target,.35);
      flyTo({target,pos:target.clone().addScaledVector(dir,d/1.5),off:isoShot.off},lastPin?DURATION.next:DURATION.feature);}}
     else if(isoShot)flyTo(isoShot,DURATION.feature);}
    lastPins=published.current;lastPin=sel;dirty=true;}
   publishedLayer.group.visible=!!pinHost&&published.current.length>0;publishedLayer.set(published.current,pinHost?.geometry??null);
   // Display toggles take effect at once, before this frame's labels and pins are placed.
   if(lastHover!==s.hoverPin||lastLabels!==s.labels||lastBehind!==s.behind){lastHover=s.hoverPin;lastLabels=s.labels;lastBehind=s.behind;dirty=true;}
   if(!!placingRef.current!==wasPlacing){wasPlacing=!!placingRef.current;dirty=true;if(!wasPlacing){follower.hidden=true;renderer.domElement.style.cursor='';}}
   let popping=false;
   const pl=placingRef.current;if(pl?.anchor&&!follower.hidden)follower.hidden=true;
   if(pinHost&&pl){if(pl.anchor!==lastDraft){draftLayer.set(pinHost.geometry,pl.anchor,dropNext&&!!pl.anchor);dropNext=false;lastDraft=pl.anchor;dirty=true;}if(draftLayer.group.visible&&draftLayer.update(camera,el.clientHeight,pinHost.position,shade.current))dirty=true;else if(dirty)draftLayer.update(camera,el.clientHeight,pinHost.position,shade.current);}
   else if(lastDraft||draftLayer.group.visible){draftLayer.set(null,null,false);lastDraft=null;dirty=true;}
   if(dirty&&pinHost)popping=publishedLayer.update(camera,el.clientHeight,pinHost.position,selectedPinRef.current,shade.current,s.behind??true);
   const labelled=!!pinHost&&published.current.length>0;
   labels.set(labelled?published.current.map(p=>({id:p.id,label:p.label})):[]);
   if(dirty&&labelled)labels.update(publishedLayer.points(),camera,el.clientWidth,el.clientHeight,{selected:selectedPinRef.current,mode:s.labels??'full',behind:s.behind??true,hover:s.hoverPin??null,delay:publishedLayer.delay+.16});
   if(placePeek(s,performance.now())||peekShown&&dirty)dirty=true;
   // render_perf needs 60 frames in a row: draw them once after loading (about a second), then go back to drawing on change.
   if(ready&&!perfSent)dirty=true;
   if(dirty){placeLights();const drawStart=performance.now();
    const blur=fpTween&&focusBlur.enabled&&!reducedMotion()?Math.sin(Math.PI*fp):0;
    if(blur>.02){focusBlur.render(scene,camera,blur,()=>{const off=[ghostGroup,publishedLayer.group,contact,markers].filter(o=>o.visible);off.forEach(o=>{o.visible=false;});focusFx.uSubjectOnly.value=1;focusFx.uOverlay.value=Math.min(1,blur*5);renderer.render(scene,camera);focusFx.uSubjectOnly.value=0;off.forEach(o=>{o.visible=true;});});slowFrames.push(performance.now()-drawStart);}
    else renderer.render(scene,camera);
    if(ready&&!perfSent){if(lastDrawnTick===tick-1){gaps.push(drawStart-lastDrawn);costs.push(performance.now()-drawStart);}lastDrawn=drawStart;lastDrawnTick=tick;if(gaps.length>=60){perfSent=true;perf.current?.({frameMs:median(gaps),renderMs:median(costs)});}}
    targets=[];if(amount>.45){const hasSolid=atlas.parts.some((p,i)=>p.system!=='integumentary'&&data[i*4+3]>.5);atlas.parts.forEach((p,i)=>{if(data[i*4+3]<.5||(hasSolid&&p.system==='integumentary'))return;let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;for(let corner=0;corner<8;corner++){projected.set(p.bounds[(corner&1)?1:0][0]+data[i*4],p.bounds[(corner&2)?1:0][1]+data[i*4+1],p.bounds[(corner&4)?1:0][2]+data[i*4+2]).project(camera);const x=(projected.x+1)*el.clientWidth/2,y=(1-projected.y)*el.clientHeight/2;left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}projected.copy(centers[i]).add(new T.Vector3(data[i*4],data[i*4+1],data[i*4+2])).project(camera);if(projected.z< -1||projected.z>1)return;targets.push({index:i,x:(projected.x+1)*el.clientWidth/2,y:(1-projected.y)*el.clientHeight/2,left,right,top,bottom});});}dirty=false;}
   if(popping)dirty=true;
  };animate();
  // The device can take the 3D session away, mostly while the tab is in the background and another app needs the memory
  // (Nov 2026: 140 page loads, 96 of them right after the tab was hidden or left idle). Browsers usually give it back,
  // often once the tab is shown again, and three.js then rebuilds its GPU copies on the next draw: so wait for that, and
  // say the viewer stopped only when it isn't back a few seconds after the tab is visible.
  let lostAt=0,giveUp=0;
  const waitWhileVisible=()=>{if(!lostAt||giveUp||document.visibilityState!=='visible')return;giveUp=window.setTimeout(()=>{giveUp=0;if(disposed||!lostAt)return;
   track('webgl_context_unrestored',{seconds:Math.round((performance.now()-lostAt)/1000)});onError('The 3D session was paused by your device. Reload to continue.');},RESTORE_WAIT);};
  const contextLost=(e:Event)=>{e.preventDefault();if(disposed||lostAt)return;lostAt=performance.now();markGpuLost();
   track('webgl_context_lost',{visible:document.visibilityState==='visible'?1:0});waitWhileVisible();};
  const contextRestored=()=>{if(!lostAt)return;clearTimeout(giveUp);giveUp=0;
   track('webgl_context_restored',{seconds:Math.round((performance.now()-lostAt)/1000)});lostAt=0;layoutKey='';lastState=null;dirty=true;};
  renderer.domElement.addEventListener('webglcontextlost',contextLost);renderer.domElement.addEventListener('webglcontextrestored',contextRestored);
  document.addEventListener('visibilitychange',waitWhileVisible);
  return()=>{disposed=true;clearTimeout(giveUp);document.removeEventListener('visibilitychange',waitWhileVisible);if(poseRef)poseRef.current=null;if(probeRef)probeRef.current=null;abort.abort();cancelAnimationFrame(frame);observer.disconnect();publishedLayer.group.removeFromParent();publishedLayer.dispose();draftLayer.dispose();follower.remove();renderer.domElement.removeEventListener('pointerleave',leave);controls.dispose();geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());scene.traverse(o=>{if(o instanceof T.Mesh&&!geometries.includes(o.geometry)){o.geometry.dispose();const ms=Array.isArray(o.material)?o.material:[o.material];ms.forEach(m=>m.dispose());}});env.dispose();shadowTexture.dispose();partTexture.dispose();selectionTexture.dispose();markerGeometry.dispose();markerMaterial.dispose();hover.remove();peekTag.remove();scalpelTag.remove();clearTimeout(singleTimer);labels.dispose();focusBlur.dispose();for(const type of ['pointerdown','keydown','wheel'])removeEventListener(type,stopFloat,{capture:true});renderer.dispose();renderer.domElement.remove();};
 },[atlas]);
 return <div className="scene" ref={host}/>;
}
