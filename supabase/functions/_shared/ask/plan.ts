// The scene planner: sits between the parser and the stream and turns the model's actions into ones that make sense
// one after another on the real viewer. The model writes actions line by line without seeing what each one does to the
// screen; the planner keeps track of the scene (starting from the student's) and:
//  - merges a second structure into the first instead of jumping away from it (comparisons, groups): one view of both;
//  - keeps an isolate when the model then "shows" the same structure (which would bring the body back);
//  - drops neighbour glass when nothing is isolated (it only draws in focus), so "Neighbours kept faint" is never false;
//  - brings an isolated structure back into the body before peeling it (peeling the only thing on screen shows nothing)
//    and never peels a part twice;
//  - asks for pin kinds the mesh really has, and drops pins/orbit that would leave a merged view or a different
//    structure.
// Each change is reported as a flag for the log. Pure and synchronous: the handler calls it per action.
import {QUIZ_ENABLED, type AskAction, type AskScene, type PinKind} from './contract.ts';
import type {Pack} from './pack.ts';

export interface Planned {
  actions: AskAction[];
  flags: string[];
}

const overlap = (a: string[], b: string[]) => a.some((x) => b.includes(x));
const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

/** `evidence` names a selection the answer didn't make (the student's, or the last answer's). */
export function createPlanner(scene: AskScene, pack: Pick<Pack, 'pinsByMesh'>, evidence: {parts: string[]; label: string}[] = []) {
  let selected = scene.selected;
  let isolate = scene.isolate;
  const labelFor = (ids: string[]) => evidence.find((s) => s.parts.length === ids.length && ids.every((id) => s.parts.includes(id)))?.label ?? evidence.find((s) => overlap(s.parts, ids))?.label;
  let label: string | undefined = labelFor(selected);
  const peeled = new Set(scene.peeled);
  /** This answer has already put something in view (a later different one merges instead of replacing it). */
  let focused = false;
  /** The view holds more than one structure: pins (one mesh) would break it. */
  let group = false;

  return function plan(a: AskAction): Planned {
    const flags: string[] = [];
    switch (a.type) {
      case 'show':
      case 'isolate': {
        if (focused && !overlap(selected, a.ids)) {
          const ids = union(selected, a.ids);
          const merged = {type: isolate || a.type === 'isolate' ? ('isolate' as const) : ('show' as const), ids, label: [label, a.label].filter(Boolean).join(' and ') || undefined};
          selected = ids;
          isolate = merged.type === 'isolate';
          label = merged.label;
          group = true;
          return {actions: [merged], flags: ['merged_focus']};
        }
        if (a.type === 'show' && isolate && overlap(selected, a.ids) && a.ids.every((id) => selected.includes(id))) return {actions: [], flags: ['kept_isolate']};
        selected = a.ids;
        isolate = a.type === 'isolate';
        label = a.label;
        focused = true;
        // One line naming several structures (@isolate S1,S2) is a group as much as two merged lines.
        group = !!a.label?.includes(' and ');
        return {actions: [a], flags};
      }
      case 'ghost':
        if (!isolate) return {actions: [], flags: ['ghost_without_focus']};
        return {actions: [a], flags};
      case 'peel': {
        const ids = a.ids.filter((id) => !peeled.has(id));
        if (!ids.length) return {actions: [], flags: ['peel_again']};
        const out: AskAction[] = [];
        if (isolate && overlap(selected, ids)) {
          // Back into the body first, framed where it is, so what lies beneath shows when it lifts away.
          out.push({type: 'show', ids: selected, label});
          isolate = false;
          flags.push('unisolate_for_peel');
        }
        for (const id of ids) peeled.add(id);
        out.push({...a, ids});
        focused = true;
        return {actions: out, flags};
      }
      case 'pins':
      case 'orbit': {
        const mesh = a.type === 'pins' ? a.id : a.mesh;
        if (peeled.has(mesh)) return {actions: [], flags: [`${a.type}_on_peeled`]};
        if (group) return {actions: [], flags: [`${a.type}_on_group`]};
        if (focused && !selected.includes(mesh)) return {actions: [], flags: [`${a.type}_jump`]};
        if (a.type === 'pins') {
          const have = new Set((pack.pinsByMesh.get(mesh) ?? []).map((p) => p.kind));
          if (have.size && !a.kinds.includes('all')) {
            const kinds = a.kinds.filter((k) => have.has(k as Exclude<PinKind, 'all'>));
            if (!kinds.length) return {actions: [], flags: ['pins_kind_missing']};
            if (kinds.length < a.kinds.length) flags.push('pins_kind_trimmed');
            a = {...a, kinds};
          }
        }
        // Inside a whole already on screen, the whole stays (the viewer shows that mesh's pins in it).
        if (!selected.includes(mesh)) selected = [mesh];
        isolate = true;
        focused = true;
        return {actions: [a], flags};
      }
      case 'reset':
        selected = [];
        isolate = false;
        peeled.clear();
        focused = false;
        group = false;
        return {actions: [a], flags};
      case 'only':
        selected = [];
        isolate = false;
        return {actions: [a], flags};
      case 'restore':
        for (const id of a.ids) peeled.delete(id);
        return {actions: [a], flags};
      case 'quiz':
        return QUIZ_ENABLED ? {actions: [a], flags} : {actions: [], flags: ['quiz_off']};
    }
  };
}
