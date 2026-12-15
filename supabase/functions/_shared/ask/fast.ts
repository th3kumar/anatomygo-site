// Questions that are really commands, answered without the model: free, instant and always the same. They don't count
// towards the daily questions, and they still work after those are used up (handler.ts).
//  - "quiz me" / "test me (on …)": a tap quiz on the structure asked about, or the one on screen;
//  - "zoom out", "start over", "show everything": back to the whole body;
//  - "put it back", "undo", "unhide": the peeled parts come back;
//  - "hide", "remove", "delete", "peel this": the selected part is cut away (the scalpel);
//  - "hide the others", "isolate it", "show only this": the selected part on its own;
//  - "hide the muscles", "peel muscles", "no skin": that system off, the rest as it was;
//  - "add organs", "turn the nerves on", "bring back the muscles": that system on, the rest as it was;
//  - "show only the bones", "just the nerves and arteries": only those systems.
// The model was unreliable at these (it wrote quizzes as text, called "zoom out" off-topic, answered "Hide" with a
// paragraph after five seconds, and "Add organs" with a description of the organs). Anything longer or less plain than
// these patterns still goes to the model.
import {QUIZ_ENABLED, SYSTEM_IDS, type AskAction, type AskRequest, type SystemId} from './contract.ts';
import type {Pack} from './pack.ts';
import type {Retrieval} from './retrieve.ts';
import {EXCEPT, ISOLATE, OFF, ON, ONLY, ONLY_AFTER, PEEL, POINTS, QUIZ, RESTORE, TURN_OFF, TURN_ON, VIEW, systemsIn, words} from './commands.ts';
export {mightBeCommand} from './commands.ts';

export interface Fast {
  kind: 'quiz' | 'view' | 'restore' | 'hide' | 'peel' | 'systems' | 'isolate';
  actions: AskAction[];
  text: string;
}

const list = (names: string[]) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const are = (names: string[]) => (names.length > 1 || /s$/.test(names[0]) ? 'are' : 'is');

/** "Pectoralis major (right)" → "right pectoralis major". */
export const natural = (label: string) => {
  const m = label.match(/^(.*) \((left|right)\)$/);
  return (m ? `${m[2]} ${m[1].charAt(0).toLowerCase()}${m[1].slice(1)}` : label.charAt(0).toLowerCase() + label.slice(1)).trim();
};

function systemsCommand(q: string, visibleNow: SystemId[]): Fast | null {
  // What is on now; an empty list (an old client) means the default body.
  const now = visibleNow.length ? visibleNow : SYSTEM_IDS.filter((s) => s !== 'integumentary');
  const only = q.match(ONLY) ?? q.match(ONLY_AFTER);
  const onlyWhat = only && systemsIn(only[1]);
  if (onlyWhat) return {kind: 'systems', actions: [{type: 'only', systems: onlyWhat.systems}], text: `Showing only the ${list(onlyWhat.names)}. Say “show everything” to bring the rest back.`};
  const on = q.match(TURN_ON) ?? q.match(ON);
  const onWhat = on && systemsIn(on[1]);
  if (onWhat) {
    const add = onWhat.systems.filter((s) => !now.includes(s));
    if (!add.length) return {kind: 'systems', actions: [], text: `The ${list(onWhat.names)} ${are(onWhat.names)} already showing.`};
    return {kind: 'systems', actions: [{type: 'only', systems: [...now, ...add]}], text: `Added the ${list(onWhat.names)}.`};
  }
  const off = q.match(TURN_OFF) ?? q.match(OFF);
  const offWhat = off && systemsIn(off[1]);
  if (offWhat) {
    const keep = now.filter((s) => !offWhat.systems.includes(s));
    if (keep.length === now.length) return {kind: 'hide', actions: [], text: `The ${list(offWhat.names)} ${are(offWhat.names)} already hidden.`};
    if (!keep.length) return {kind: 'hide', actions: [], text: 'That would hide everything. Say “show only the bones” (or another system) instead.'};
    return {kind: 'hide', actions: [{type: 'only', systems: keep}], text: `${cap(list(offWhat.names))} hidden. Say “add ${offWhat.names[0]}” to bring ${offWhat.names.length > 1 || /s$/.test(offWhat.names[0]) ? 'them' : 'it'} back.`};
  }
  return null;
}

export function fastPath(req: Pick<AskRequest, 'q' | 'scene'>, found: Retrieval, pack: Pick<Pack, 'index'>): Fast | null {
  const q = req.q.trim();
  if (words(q) > 10) return null;
  if (VIEW.test(q)) return {kind: 'view', actions: [{type: 'reset'}], text: 'Back to the whole body.'};
  const sys = systemsCommand(q, req.scene.visible);
  if (sys) return sys;
  if (ISOLATE.test(q)) {
    if (!req.scene.selected.length) return {kind: 'isolate', actions: [], text: 'Pick a part on the model first, then ask to see it on its own.'};
    if (req.scene.isolate) return {kind: 'isolate', actions: [], text: 'It’s already on its own. Say “show everything” to bring the body back.'};
    return {kind: 'isolate', actions: [{type: 'isolate', ids: [...req.scene.selected]}], text: 'Showing it on its own. Say “show everything” to bring the body back.'};
  }
  if (RESTORE.test(q) && req.scene.peeled.length) {
    const names = [...new Set(req.scene.peeled.map((id) => pack.index.byPart.get(id)?.name).filter((n): n is string => !!n))];
    const what = names.length <= 2 ? names.join(' and ') : `${names.length} parts`;
    return {kind: 'restore', actions: [{type: 'restore', ids: [...req.scene.peeled], label: what}], text: `${cap(what)} ${names.length === 1 ? 'is' : 'are'} back in place.`};
  }
  const peel = q.match(PEEL);
  if (peel && !/\b(layer|next|back|undo)\b/i.test(q)) {
    const rest = peel[3] ?? '';
    const here = POINTS.test(rest);
    // "peel this": what is on screen; "peel the chest muscles": every structure the question names (not the scene).
    const named = here || EXCEPT.test(rest) ? [] : found.via === 'question' ? found.evidence.structures.filter((s) => s.parts.length <= 150) : [];
    const ids = here ? req.scene.selected : named.flatMap((s) => s.parts);
    const fresh = ids.filter((id) => !req.scene.peeled.includes(id));
    if (here || named.length) {
      if (!fresh.length) return {kind: 'peel', actions: [], text: here && !req.scene.selected.length ? 'Pick a part on the model first, then ask to hide it.' : 'That is already peeled away. Say “put it back” to bring it back.'};
      const label = named.length ? named.map((s) => s.label).join(' and ') : undefined;
      const what = named.length ? `the ${named.map((s) => natural(s.label)).join(', ')}` : 'it';
      return {kind: 'peel', actions: [{type: 'peel', ids: fresh, label}], text: `Peeled ${what} away. Say “put it back” to undo, or ask “what’s under it?”`};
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
