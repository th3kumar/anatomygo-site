// Questions that are really commands, answered without the model: free, instant and always the same.
//  - "quiz me" / "test me (on …)": a tap quiz on the structure asked about, or the one on screen;
//  - "zoom out", "start over", "whole body": back to the whole body;
//  - "put it back", "undo": the peeled parts come back.
// The model was unreliable at these (it wrote quizzes as text, called "zoom out" off-topic, and had no way to put a
// peeled part back). Anything longer or less plain than these patterns still goes to the model.
import {QUIZ_ENABLED, SYSTEM_IDS, type AskAction, type AskRequest, type SystemId} from './contract.ts';
import type {Pack} from './pack.ts';
import type {Retrieval} from './retrieve.ts';

export interface Fast {
  kind: 'quiz' | 'view' | 'restore' | 'hide' | 'peel';
  actions: AskAction[];
  text: string;
}

const QUIZ = /\bquiz\b|\btest (me|myself)\b/i;
const VIEW = /^\s*(please\s+)?(zoom out|reset( the)?( view| model| camera)?|start (over|again)|show (me )?(the )?(whole|full|entire) body|(go )?back to (the )?(whole |full )?body|whole body|full body)\s*(please)?\s*[.!?]*\s*$/i;
const RESTORE = /\b(put (it|them|that|those|everything|all|the \w+) back|bring (it|them|that) back|undo|unpeel|restore)\b/i;
const words = (q: string) => q.trim().split(/\s+/).length;
/** "peel this", "peel it", "remove the chest muscles", "cut away the deltoid": the scalpel, without the model. */
const PEEL = /^\s*(please\s+)?(peel|remove|cut|lift)( away| off)?\b(.*)$/i;
const POINTS = /^\s*(it|this|that|these|those|them|the selected( one| part)?|this (one|part|muscle|bone))?\s*(please)?[.!?]*\s*$/i;
/** "hide the skin", "remove the muscles": that system off, the rest as it was. */
const HIDE = /^\s*(please\s+)?(hide|remove|turn off|switch off|take away|without)( the| all( the)?)? (skin|muscles?|bones?|skeleton|nerves?|arteries|artery|veins?|organs|blood vessels)\s*(please)?[.!?]*\s*$/i;
const HIDE_SYSTEMS: Record<string, SystemId[]> = {skin: ['integumentary'], muscle: ['muscular'], muscles: ['muscular'], bone: ['skeletal'], bones: ['skeletal'], skeleton: ['skeletal'], nerve: ['nervous'], nerves: ['nervous'], arteries: ['arterial'], artery: ['arterial'], vein: ['venous'], veins: ['venous'], 'blood vessels': ['arterial', 'venous'], organs: ['digestive', 'respiratory', 'urinary', 'reproductive', 'endocrine', 'lymphatic', 'cardiac']};

/** "Pectoralis major (right)" → "right pectoralis major". */
export const natural = (label: string) => {
  const m = label.match(/^(.*) \((left|right)\)$/);
  return (m ? `${m[2]} ${m[1].charAt(0).toLowerCase()}${m[1].slice(1)}` : label.charAt(0).toLowerCase() + label.slice(1)).trim();
};

export function fastPath(req: Pick<AskRequest, 'q' | 'scene'>, found: Retrieval, pack: Pick<Pack, 'index'>): Fast | null {
  const q = req.q.trim();
  if (words(q) > 10) return null;
  if (VIEW.test(q)) return {kind: 'view', actions: [{type: 'reset'}], text: 'Back to the whole body.'};
  const hide = q.match(HIDE);
  if (hide) {
    const what = hide[5].toLowerCase();
    const off = HIDE_SYSTEMS[what] ?? [];
    const now = req.scene.visible.length ? req.scene.visible : SYSTEM_IDS.filter((s) => s !== 'integumentary');
    const systems = now.filter((s) => !off.includes(s));
    if (systems.length && systems.length < now.length) return {kind: 'hide', actions: [{type: 'only', systems}], text: `The ${what} ${/s$/.test(what) ? 'are' : 'is'} hidden.`};
    if (systems.length) return {kind: 'hide', actions: [], text: `The ${what} ${/s$/.test(what) ? 'are' : 'is'} already hidden.`};
  }
  if (RESTORE.test(q) && req.scene.peeled.length) {
    const names = [...new Set(req.scene.peeled.map((id) => pack.index.byPart.get(id)?.name).filter((n): n is string => !!n))];
    const list = names.length <= 2 ? names.join(' and ') : `${names.length} parts`;
    return {kind: 'restore', actions: [{type: 'restore', ids: [...req.scene.peeled], label: list}], text: `${list.charAt(0).toUpperCase()}${list.slice(1)} ${names.length === 1 ? 'is' : 'are'} back in place.`};
  }
  const peel = q.match(PEEL);
  if (peel && !/\b(layer|next|back|undo)\b/i.test(q)) {
    const rest = peel[4] ?? '';
    // "peel this": what is on screen; "peel the chest muscles": every structure the question names (not the scene).
    const named = POINTS.test(rest) ? [] : found.via === 'question' ? found.evidence.structures.filter((s) => s.parts.length <= 150) : [];
    const ids = POINTS.test(rest) ? req.scene.selected : named.flatMap((s) => s.parts);
    const fresh = ids.filter((id) => !req.scene.peeled.includes(id));
    if (POINTS.test(rest) || named.length) {
      if (!fresh.length) return {kind: 'peel', actions: [], text: POINTS.test(rest) ? 'Pick a part on the model first, then ask to peel it.' : 'That is already peeled.'};
      const label = named.length ? named.map((s) => s.label).join(' and ') : undefined;
      const what = named.length ? named.map((s) => natural(s.label)).join(', ') : 'it';
      return {kind: 'peel', actions: [{type: 'peel', ids: fresh, label}], text: named.length ? `Peeled the ${what}. Ask “what’s under it?” to see what lies beneath.` : 'Peeled. Ask “what’s under it?” to see what lies beneath.'};
    }
  }
  if (QUIZ.test(q.split(/\s+/).slice(0, 4).join(' '))) {
    if (!QUIZ_ENABLED) return {kind: 'quiz', actions: [], text: 'Quizzes are coming soon. For now, ask about any part and it’s shown on the model.'};
    const wantMuscle = /\bmuscles?\b/i.test(q);
    const pool = found.evidence.structures.filter((s) => s.parts.length <= 150);
    const target = (wantMuscle && pool.find((s) => s.system === 'muscular')) || pool[0];
    if (!target) return {kind: 'quiz', actions: [], text: 'Pick a part on the model first, or ask “quiz me on the deltoid”.'};
    return {kind: 'quiz', actions: [{type: 'quiz', ids: target.parts, label: target.label}], text: `Find the ${natural(target.label)} and tap it on the model.`};
  }
  return null;
}
