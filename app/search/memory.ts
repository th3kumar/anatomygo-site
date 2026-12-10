/** What search remembers on this device: recent picks, the side used last, and the visit's Start with order. Storage
 * can be missing or full (private windows, blocked site data): every read falls back and every write may fail quietly. */
import type {Side} from './text';

const RECENT='anatomygo.search.recent',SIDE='anatomygo.side',STARTER_ORDER='anatomygo.starters';

/** Row keys of the structures picked last, newest first. */
export function recentKeys():string[]{
 try{const v=JSON.parse(localStorage.getItem(RECENT)??'[]');return Array.isArray(v)?v.filter((k):k is string=>typeof k==='string').slice(0,5):[];}catch{return [];}
}
export function remember(key:string){
 try{localStorage.setItem(RECENT,JSON.stringify([key,...recentKeys().filter(k=>k!==key)].slice(0,5)));}catch{/* not remembered */}
}

/** Paired structures open the side used last; the right until one is picked. */
export function lastSide():Side{try{return localStorage.getItem(SIDE)==='left'?'left':'right';}catch{return 'right';}}
export function rememberSide(side:Side){try{localStorage.setItem(SIDE,side);}catch{/* not remembered */}}

// Search's Start with list. It was 8 organs in a new order each visit (31 Oct – 8 Dec 2026), to split the pull of the
// row from the pull of the structure. Result (BigQuery 2 Nov – 2 Dec): row 1 took 66% of starter picks whatever it was,
// no organ pulled on its own, and after a starter pick 41% closed the card next (19% after a typed pick). What people
// typed for instead: clavicle, scapula, skull, humerus, deltoid, pectoralis… So the list is now those, in a fixed order.
export const STARTERS=['skull','clavicle','scapula','humerus','deltoid','pectoralis major','trapezius','heart'];
export const SHUFFLE_STARTERS=false;
export function starters(){
 if(!SHUFFLE_STARTERS)return STARTERS;
 try{const kept=JSON.parse(sessionStorage.getItem(STARTER_ORDER)??'null');if(Array.isArray(kept)&&kept.length===STARTERS.length&&STARTERS.every(n=>kept.includes(n)))return kept as string[];}catch{}
 const order=[...STARTERS];for(let i=order.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[order[i],order[j]]=[order[j],order[i]];}
 try{sessionStorage.setItem(STARTER_ORDER,JSON.stringify(order));}catch{}
 return order;
}
