import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fastPath, natural} from './fast.ts';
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
