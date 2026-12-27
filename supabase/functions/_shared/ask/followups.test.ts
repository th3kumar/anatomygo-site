import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chipsFor, termsIn} from './followups.ts';
import {retrieve} from './retrieve.ts';
import type {AskAction, AskRequest} from './contract.ts';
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

const scene = (selected: string[] = []): AskRequest['scene'] => ({visible: [], selected, isolate: false, peeled: [], pin: null});
const chips = (q: string, selected: string[], answer = '', actions: AskAction[] = []) => {
  const found = retrieve(pack, {q, scene: scene(selected), history: []});
  return chipsFor(pack, found, actions, [], answer);
};

// 23 Dec log: "show me the ATFL" with a neck muscle selected offered the neck muscle's origin and insertion, three times.
test('a question about something the atlas lacks gets no chips about what happens to be selected', () => {
  assert.deepEqual(chips('show me the ATFL', ['FJ1506']), []);
  assert.deepEqual(chips('背阔肌', ['FJ1506']), []);
  assert.deepEqual(chips('which nerve roots make the sciatic nerve on the femur?', [], 'L4 to S3 make the sciatic nerve.'), [], 'matched a word, never spoken of');
  assert.ok(chips('what does it do?', ['FJ1506']).length > 0, 'a question about the selected part keeps them');
});

test('chips name their structure, so another selection can’t change what they ask', () => {
  const got = chips('what does supraspinatus do?', [], 'Supraspinatus lifts the arm.');
  assert.deepEqual(got.map((c) => c.q), ['where are the origin and insertion of the supraspinatus?', 'what’s under the supraspinatus?']);
  for (const c of got) {
    const later = retrieve(pack, {q: c.q, scene: scene(['FJ3365']), history: []});
    assert.match(later.evidence.structures[0].label, /^Supraspinatus/, c.q);
  }
});

// Over the whole atlas: whatever a chip asks, with another part selected, comes back to the structure it was about.
test('every structure’s chips find that structure again', () => {
  const wrong: string[] = [];
  let named = 0;
  let its = 0;
  for (const e of pack.index.entries) {
    if (e.elements.length > 150) continue;
    const found = retrieve(pack, {q: 'what does it do?', scene: scene([e.elements[0]]), history: []});
    const main = found.evidence.structures[0];
    if (!main) continue;
    for (const c of chipsFor(pack, found, [], [], '')) {
      if (/\bits?\b/.test(c.q)) {
        its++;
        continue;
      }
      named++;
      const other = main.parts.includes('FJ3365') ? 'FJ1506' : 'FJ3365';
      const again = retrieve(pack, {q: c.q, scene: scene([other]), history: []}).evidence.structures[0];
      if (again?.label.replace(/ \((left|right)\)$/, '') !== main.label.replace(/ \((left|right)\)$/, '')) wrong.push(`${c.q} → ${again?.label}`);
    }
  }
  console.log(`chips by name ${named}, by "its" ${its}`);
  assert.deepEqual([...new Set(wrong)], []);
});
