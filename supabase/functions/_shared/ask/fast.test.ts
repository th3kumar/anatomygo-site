import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fastPath, mightBeCommand, natural} from './fast.ts';
import type {SystemId} from './contract.ts';
import {retrieve} from './retrieve.ts';
import {pack} from './test-fixtures.ts';

const none = {visible: [] as SystemId[], selected: [] as string[], isolate: false, peeled: [] as string[], pin: null as string | null};
const fast = (q: string, scene = none) => fastPath({q, scene}, retrieve(pack, {q, scene, history: []}), pack);

test('quiz, view and restore commands are answered without the model', () => {
  const quiz = fast('quiz me on the supraspinatus');
  // The quiz is switched off for now (QUIZ_ENABLED): a "coming soon" reply, nothing on the model.
  assert.equal(quiz?.kind, 'quiz');
  assert.deepEqual(quiz?.actions, []);
  assert.match(quiz!.text, /coming soon/);
  assert.equal(fast('zoom out')?.actions[0].type, 'reset');
  assert.equal(fast('Start over!')?.kind, 'view');
  const back = fast('put it back', {...none, peeled: ['FJ1506']});
  assert.deepEqual(back?.actions, [{type: 'restore', ids: ['FJ1506'], label: 'supraspinatus'}]);
  assert.equal(fast('put it back'), null, 'nothing peeled: the model answers');
  assert.equal(fast('is this on the test tomorrow?'), null);
  assert.equal(fast('how do I zoom out on the femur and see the whole thing from the side please'), null);
  assert.equal(natural('Pectoralis major (right)'), 'right pectoralis major');
  const skin = fast('hide the skin', {...none, visible: ['skeletal', 'muscular', 'integumentary']});
  assert.deepEqual(skin?.actions, [{type: 'only', systems: ['skeletal', 'muscular']}]);
  assert.equal(fast('remove the muscles')?.actions[0].type, 'only');
});

test('peel commands: "peel this" peels what is selected, "peel the chest muscles" every structure named', () => {
  const sel = {...none, selected: ['FJ1506']};
  const it = fast('peel this', sel);
  assert.deepEqual(it?.actions, [{type: 'peel', ids: ['FJ1506'], label: undefined}]);
  assert.match(fast('peel this')!.text, /Pick a part/);
  const named = fast('peel the supraspinatus');
  assert.equal(named?.actions[0].type, 'peel');
  assert.match(named!.text, /right supraspinatus/);
  assert.equal(fast('peel the next layer'), null, 'the next layer is the browser’s');
  assert.match(fast('peel it', {...sel, peeled: ['FJ1506']})!.text, /already peeled|Pick/);
});

// ---------------------------------------------------------------- commands seen in the log (10–15 Dec)

/** The site's default body (app/anatomy.ts DEFAULT_VISIBLE): every system but the skin. */
const BODY: SystemId[] = ['cardiac', 'sensory', 'skeletal', 'muscular', 'arterial', 'venous', 'nervous', 'respiratory', 'digestive', 'urinary', 'lymphatic', 'endocrine', 'reproductive', 'connective'];
const body = {...none, visible: BODY};
const picked = {...body, selected: ['FJ1506']};
const only = (f: ReturnType<typeof fast>) => (f?.actions[0]?.type === 'only' ? [...f.actions[0].systems].sort() : null);

test('"Hide", "Hid this", "delete", "remove it": the selected part is peeled, nothing else', () => {
  for (const q of ['Hide', 'Hid this', 'hide it', 'Hide.', 'delete', 'delete this', 'remove', 'remove it', 'remove this muscle', 'can you hide this?', 'take away this part', 'get rid of it']) {
    const f = fast(q, picked);
    assert.deepEqual(f?.actions, [{type: 'peel', ids: ['FJ1506'], label: undefined}], q);
    assert.match(f!.text, /Peeled it away/, q);
  }
  assert.match(fast('Hide', body)!.text, /Pick a part/, 'nothing selected: nothing peeled, says how');
  assert.deepEqual(fast('Hide', body)!.actions, []);
  assert.match(fast('hide', {...picked, peeled: ['FJ1506']})!.text, /already peeled/);
});

test('whole systems off: "hide the muscles", "Peel muscles", "no skin", "turn the nerves off"', () => {
  assert.deepEqual(only(fast('Peel muscles', body)), BODY.filter((s) => s !== 'muscular').sort());
  assert.deepEqual(only(fast('hide the muscles please', body)), BODY.filter((s) => s !== 'muscular').sort());
  assert.deepEqual(only(fast('remove all the bones', body)), BODY.filter((s) => s !== 'skeletal').sort());
  assert.deepEqual(only(fast('turn the nerves off', body)), BODY.filter((s) => s !== 'nervous').sort());
  assert.deepEqual(only(fast('hide the arteries and veins', body)), BODY.filter((s) => s !== 'arterial' && s !== 'venous').sort());
  assert.deepEqual(only(fast('hide organs', body)), ['arterial', 'connective', 'muscular', 'nervous', 'skeletal', 'venous']);
  assert.match(fast('hide the muscles', body)!.text, /^Muscles hidden\. Say “add muscles”/);
  assert.match(fast('no skin', body)!.text, /already hidden/, 'the skin is off by default');
  assert.deepEqual(fast('no skin', body)!.actions, []);
  assert.deepEqual(only(fast('no skin', {...body, visible: [...BODY, 'integumentary']})), [...BODY].sort());
});

test('whole systems on: "Add organs", "Add back muscle", "bring back the bones", "turn the skin on"', () => {
  const bones = {...body, visible: ['skeletal'] as SystemId[]};
  assert.deepEqual(only(fast('Add organs', bones)), ['cardiac', 'digestive', 'endocrine', 'lymphatic', 'reproductive', 'respiratory', 'sensory', 'skeletal', 'urinary']);
  assert.deepEqual(only(fast('Add back muscle', bones)), ['muscular', 'skeletal'], 'after hiding them: muscles back');
  assert.deepEqual(only(fast('bring back the muscles', bones)), ['muscular', 'skeletal']);
  assert.deepEqual(only(fast('turn the skin on', body)), [...BODY, 'integumentary'].sort());
  assert.match(fast('Add organs', body)!.text, /already showing/);
  assert.deepEqual(fast('Add organs', body)!.actions, []);
});

test('only some systems: "show only the bones", "just the nerves and arteries", "skeleton only"', () => {
  assert.deepEqual(only(fast('show only the bones', body)), ['skeletal']);
  assert.deepEqual(only(fast('just the nerves and arteries', body)), ['arterial', 'nervous']);
  assert.deepEqual(only(fast('skeleton only', body)), ['skeletal']);
  assert.deepEqual(only(fast('only muscles', body)), ['muscular']);
  assert.match(fast('show only the bones', body)!.text, /Showing only the bones\. Say “show everything”/);
});

test('the selected part on its own: "hide the others", "remove the neighbouring parts", "isolate it", "show only this"', () => {
  for (const q of ['hide the others', 'remove the neighboaring parts', 'remove the neighbouring parts', 'isolate it', 'isolate', 'show only this', 'only this one', 'hide everything else']) {
    const f = fast(q, picked);
    assert.deepEqual(f?.actions, [{type: 'isolate', ids: ['FJ1506']}], q);
  }
  assert.match(fast('isolate it', body)!.text, /Pick a part/);
  assert.match(fast('isolate it', {...picked, isolate: true})!.text, /already on its own/);
});

test('back to everything: "show everything", "show all", "unhide", "show it again"', () => {
  for (const q of ['show everything', 'show all', 'Show me everything please', 'bring everything back']) assert.deepEqual(fast(q, body)?.actions, [{type: 'reset'}], q);
  for (const q of ['unhide', 'unhide it', 'show it again']) assert.equal(fast(q, {...body, peeled: ['FJ1506']})?.actions[0].type, 'restore', q);
});

test('"put it all back" and "ok back to model" bring the whole body back', () => {
  for (const q of ['put it all back', 'Put all back', 'bring it all back', 'put everything back', 'put back everything', 'Ok back to model', 'go back to the model', 'back to normal', 'now put it all back please']) {
    const f = fast(q, {...none, selected: ['FJ1468'], peeled: ['FJ1506']});
    assert.deepEqual([f?.kind, f?.actions], ['view', [{type: 'reset'}]], q);
  }
});

test('not commands: questions, regions inside a system, and things the app can’t do go to the model', () => {
  for (const q of [
    'Remove all muscles except the back ones',
    'Can you make skin not see through in this app',
    'can i change posture of model?',
    'what muscles hide under the deltoid',
    'show me the nerves',
    'is it possible to remove some musckes?',
    'how can I hide',
    'can i delete muscles',
    'Go back one',
    'remove the neighbouring parts of the scapula and explain the rhomboids attachments to it please',
  ]) assert.equal(fast(q, picked), null, q);
});

test('the browser lets commands through after the daily limit, and only commands', () => {
  for (const q of ['Hide', 'hide the muscles', 'Add organs', 'show only the bones', 'zoom out', 'put it back', 'isolate it', 'remove teeth']) assert.ok(mightBeCommand(q), q);
  for (const q of ['what does it do?', 'Insertion and origin', 'where is the deltoid', 'Clinical aspects', 'hii']) assert.ok(!mightBeCommand(q), q);
});

// 25 Dec log: "how do i make you test me" reached the model, which promised a quiz and then gave a lecture.
test('asking to be tested is answered honestly wherever the words stand; clinical tests are not', () => {
  for (const q of ['quiz me', 'how do i make you test me', 'can you give me a quiz on the forearm', 'make some mcqs']) {
    const f = fast(q, picked);
    assert.deepEqual([f?.kind, f?.actions], ['quiz', []], q);
    assert.match(f!.text, /coming soon/);
  }
  for (const q of ['what does the anterior drawer test show', 'which nerve does this test']) assert.equal(fast(q, picked), null, q);
});
