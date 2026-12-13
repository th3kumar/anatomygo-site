import {test} from 'node:test';
import assert from 'node:assert/strict';
import {termsIn} from './followups.ts';
import {pack} from './test-fixtures.ts';

const none = {structures: [], pins: []};
const links = (answer: string) => termsIn(pack, answer, none, []).map((t) => `${t.text.toLowerCase()} → ${t.label}`);

// Wrong links seen in real answers (14 Dec 2026 log read): each word opened a different structure.
test('links only what the answer names: no typo fixes or word starts on the model’s own words', () => {
  const bad = [
    'Above the knee it splits into the tibial and common fibular nerves.', // tibialis anterior
    'The femoral nerve supplies it.', // femoral vein
    'Push the arm forward against resistance.', // forearm
    'The muscles on screen attach to the scapula.', // spleen
    'Lymph drains to the parasternal nodes.', // nose
    'It sits on the inner side of the joint.', // innermost intercostal
    'It helps rotate the scapula.', // rotator muscle
  ];
  for (const a of bad) assert.ok(!links(a).some((l) => /tibialis|femoral vein|forearm|spleen|nose|innermost|rotator/.test(l)), `${a} → ${links(a).join(', ')}`);
});

test('a name followed by a landmark, nerve or vessel word is another thing: no link', () => {
  for (const a of [
    'The deep fibres reach the gluteal tuberosity of the femur.',
    'It arises from the obturator membrane.',
    'It is supplied by the pectoral nerves.',
    'The groove carries the intercostal vessels.',
    'It inserts on the deltoid tuberosity of the humerus.',
    'They join into three trunks, upper, middle and lower.',
  ])
    assert.ok(!links(a).some((l) => /gluteal|obturator|pectoral|intercostal|→ deltoid$|trunk/.test(l)), `${a} → ${links(a).join(', ')}`);
});

test('real names still link, and a muscle’s short name links to the muscle', () => {
  const got = links('Biceps bends the elbow and the triceps, at the back, straightens it; the deltoid covers the humerus, and the smaller gluteal muscles lie under gluteus maximus.');
  for (const want of ['biceps → biceps brachii', 'triceps → triceps brachii', 'deltoid → deltoid', 'humerus → humerus', 'gluteus maximus → gluteus maximus'])
    assert.ok(got.includes(want), `${want} in ${got.join(', ')}`);
});
