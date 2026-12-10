import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {AskAction, AskScene} from './contract.ts';
import {createPlanner} from './plan.ts';

const pins = new Map<string, {kind: 'origin' | 'insertion' | 'landmark'}[]>([
  ['M1', [{kind: 'origin'}, {kind: 'insertion'}]],
  ['M2', [{kind: 'origin'}, {kind: 'insertion'}]],
  ['B1', [{kind: 'landmark'}]],
]);
const pack = {pinsByMesh: pins} as never;
const none: AskScene = {visible: [], selected: [], isolate: false, peeled: [], pin: null};
const run = (scene: AskScene, actions: AskAction[], evidence?: {parts: string[]; label: string}[]) => {
  const plan = createPlanner(scene, pack, evidence);
  const out: AskAction[] = [];
  const flags: string[] = [];
  for (const a of actions) {
    const r = plan(a);
    out.push(...r.actions);
    flags.push(...r.flags);
  }
  return {out, flags};
};

test('a second structure joins the first instead of replacing it', () => {
  const {out, flags} = run(none, [
    {type: 'show', ids: ['M1'], label: 'Biceps (right)'},
    {type: 'show', ids: ['M2'], label: 'Triceps (right)'},
    {type: 'pins', id: 'M1', kinds: ['origin']},
  ]);
  assert.deepEqual(out.map((a) => a.type), ['show', 'show']);
  assert.deepEqual(out[1], {type: 'show', ids: ['M1', 'M2'], label: 'Biceps (right) and Triceps (right)'});
  assert.deepEqual(flags, ['merged_focus', 'pins_on_group']);
});

test('pins on one structure after another is a jump: dropped', () => {
  const {out, flags} = run({...none, selected: ['B1'], isolate: true}, [
    {type: 'show', ids: ['M1']},
    {type: 'pins', id: 'M1', kinds: ['origin', 'insertion']},
    {type: 'pins', id: 'M2', kinds: ['origin', 'insertion']},
  ]);
  assert.deepEqual(out.map((a) => a.type), ['show', 'pins']);
  assert.ok(flags.includes('pins_jump'));
});

test('a run of pins with no view first keeps the first structure only', () => {
  const {out} = run({...none, selected: ['B1']}, [
    {type: 'pins', id: 'M1', kinds: ['origin']},
    {type: 'pins', id: 'M2', kinds: ['origin']},
  ]);
  assert.deepEqual(out.map((a) => (a.type === 'pins' ? a.id : a.type)), ['M1']);
});

test('ghost needs focus; an isolate is kept when the model then shows the same thing', () => {
  assert.deepEqual(run(none, [{type: 'show', ids: ['M1']}, {type: 'ghost', on: true}]).flags, ['ghost_without_focus']);
  const kept = run(none, [{type: 'isolate', ids: ['M1']}, {type: 'show', ids: ['M1']}, {type: 'ghost', on: true}]);
  assert.deepEqual(kept.out.map((a) => a.type), ['isolate', 'ghost']);
});

test('peeling the isolated structure brings it back into the body first, named from the evidence; never twice', () => {
  const {out, flags} = run({...none, selected: ['M1', 'M2'], isolate: true}, [{type: 'peel', ids: ['M1', 'M2']}], [{parts: ['M1', 'M2'], label: 'Pectoralis major (right)'}]);
  assert.deepEqual(out[0], {type: 'show', ids: ['M1', 'M2'], label: 'Pectoralis major (right)'});
  assert.equal(out[1].type, 'peel');
  assert.deepEqual(flags, ['unisolate_for_peel']);
  assert.deepEqual(run({...none, peeled: ['M1']}, [{type: 'peel', ids: ['M1']}]).flags, ['peel_again']);
});

test('pin kinds are those the mesh has; pins inside the whole on screen keep the whole', () => {
  assert.deepEqual(run(none, [{type: 'pins', id: 'B1', kinds: ['insertion']}]).flags, ['pins_kind_missing']);
  const trimmed = run(none, [{type: 'pins', id: 'B1', kinds: ['landmark', 'insertion']}]);
  assert.deepEqual(trimmed.out, [{type: 'pins', id: 'B1', kinds: ['landmark']}]);
  const whole = run(none, [{type: 'isolate', ids: ['M1', 'M2']}, {type: 'pins', id: 'M2', kinds: ['insertion']}, {type: 'orbit', pin: 'p', mesh: 'M1'}]);
  assert.deepEqual(whole.out.map((a) => a.type), ['isolate', 'pins', 'orbit']);
});

test('one line naming several structures is a group: no pins on one of them', () => {
  const {out, flags} = run(none, [{type: 'isolate', ids: ['M1', 'M2'], label: 'A and B'}, {type: 'pins', id: 'M1', kinds: ['origin']}]);
  assert.deepEqual(out.map((a) => a.type), ['isolate']);
  assert.deepEqual(flags, ['pins_on_group']);
});
