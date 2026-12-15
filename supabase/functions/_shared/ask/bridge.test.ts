// The panel's "On the model" row for a systems switch (app/ask/bridge.ts), tested here with the rest of Ask.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {systemsRow} from '../../../../app/ask/bridge.ts';
import type {SystemId} from './contract.ts';

const BODY: SystemId[] = ['cardiac', 'sensory', 'skeletal', 'muscular', 'arterial', 'venous', 'nervous', 'respiratory', 'digestive', 'urinary', 'lymphatic', 'endocrine', 'reproductive', 'connective'];
const ORGANS: SystemId[] = ['cardiac', 'respiratory', 'digestive', 'urinary', 'reproductive', 'endocrine', 'lymphatic', 'sensory'];

test('a systems switch is said the short way, not as a list of every system left', () => {
  assert.equal(systemsRow(BODY, BODY.filter((s) => s !== 'muscular')), 'Hid the muscles');
  assert.equal(systemsRow(BODY, BODY.filter((s) => s !== 'arterial' && s !== 'venous')), 'Hid the arteries and veins');
  assert.equal(systemsRow(BODY.filter((s) => s !== 'muscular'), BODY), 'Added the muscles');
  assert.equal(systemsRow(['skeletal'], ['skeletal', ...ORGANS]), 'Added the organs');
  assert.equal(systemsRow(BODY, ['skeletal']), 'Showing only bones');
  assert.equal(systemsRow(BODY, ['nervous', 'arterial']), 'Showing only nerves and arteries');
  assert.equal(systemsRow(BODY, BODY.filter((s) => !ORGANS.includes(s))), 'Hid the organs');
});
