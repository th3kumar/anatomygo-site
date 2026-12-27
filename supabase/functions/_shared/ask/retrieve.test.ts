import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PIN_TEXT_MAX, labelKey} from './pack.ts';
import {retrieve} from './retrieve.ts';
import {createParser} from './protocol.ts';
import {features, file, pack} from './test-fixtures.ts';

const none = {visible: [], selected: [] as string[], isolate: false, peeled: [] as string[], pin: null as string | null};
const ask = (q: string, scene: Partial<typeof none> = {}, history: string[] = []) => retrieve(pack, {q, scene: {...none, ...scene}, history: history.map((q) => ({q, a: ''}))});

test('pack: published pins only, kinds, short text, survives JSON', () => {
  assert.equal(pack.pins.length, features.length - 2, 'unpinned and off-model features are left out');
  assert.ok(!pack.pinById.has('unpinned-feature') && !pack.pinById.has('not-on-this-model'));
  assert.equal(pack.pinById.get('right-supraspinatus-origin-supraspinous-fossa')?.kind, 'origin');
  assert.equal(pack.pinById.get('right-gluteus-medius-insertion-greater-trochanter')?.kind, 'insertion');
  assert.equal(pack.pinById.get('lm-1f7eac07e438af33bf95')?.kind, 'origin', 'the pin shape role wins over the label');
  assert.equal(pack.pinById.get('right-femur-greater-trochanter')?.kind, 'landmark');
  assert.ok(pack.pinById.get('right-femur-greater-trochanter')!.text.length <= PIN_TEXT_MAX + 1);
  assert.equal(pack.index.entries.length, file.entries.length);
  assert.equal(labelKey('Insertion: greater tubercle of humerus (superior facet)'), 'greater tubercle humerus');
});

test('a named muscle: its side, all its meshes, attachments first, a cache key', () => {
  const r = ask('What does the supraspinatus do?');
  assert.equal(r.via, 'question');
  const [s1] = r.evidence.structures;
  assert.equal(s1.label, 'Supraspinatus (right)');
  assert.deepEqual(s1.parts, ['FJ1506']);
  assert.deepEqual(r.evidence.pins.slice(0, 2).map((p) => p.kind).sort(), ['insertion', 'origin']);
  assert.equal(r.intent, 'function|supraspinatus (right)');
  const left = ask('origin of the left supraspinatus');
  assert.deepEqual(left.evidence.structures[0].parts, ['FJ1506M']);
  assert.equal(left.intent, 'origin|supraspinatus (left)');
  assert.equal(left.evidence.pins[0].id, 'left-supraspinatus-insertion-greater-tubercle', 'only the left side’s pins');
});

test('a whole made of parts: every part shown, one pin per label', () => {
  const r = ask('origin and insertion of deltoid');
  assert.equal(r.evidence.structures[0].label, 'Deltoid (right)');
  assert.deepEqual([...r.evidence.structures[0].parts].sort(), ['FJ1467', 'FJ1468', 'FJ1513']);
  assert.equal(r.evidence.pins.filter((p) => p.label === 'Insertion: deltoid tuberosity').length, 1);
  assert.equal(r.intent, 'attach|deltoid (right)');
});

test('a pin label finds the bone it is on; an attachment question adds the muscles', () => {
  const where = ask('where is the greater trochanter');
  assert.equal(where.evidence.structures[0].label, 'Femur (right)');
  assert.equal(where.evidence.pins[0].label, 'Greater trochanter');
  assert.equal(where.intent, null, 'pin questions are not cached');
  const attach = ask('which muscles attach to the greater trochanter?');
  assert.deepEqual(attach.names.slice(0, 2), ['femur', 'gluteus medius']);
  assert.ok(attach.evidence.pins.some((p) => p.id === 'right-gluteus-medius-insertion-greater-trochanter'));
});

test('everyday names, typos and groups use the search box rules', () => {
  assert.equal(ask('kneecap').names[0], 'patella');
  assert.equal(ask('supraspinatous action').names[0], 'supraspinatus');
  assert.deepEqual(ask('biceps vs triceps').names, ['biceps brachii', 'triceps brachii']);
  assert.equal(ask('what does the bicep do').names.length, 1);
  assert.equal(ask('explain the rotator cuff').evidence.structures.length, 4);
});

test('“it” and follow-ups: the scene first, then the last question', () => {
  const it = ask('what does it do?', {selected: ['FJ1506M']});
  assert.equal(it.via, 'scene');
  assert.equal(it.evidence.structures[0].label, 'Supraspinatus (left)');
  const both = ask('does it attach to the femur?', {selected: ['FJ1506']});
  assert.deepEqual(both.names, ['supraspinatus', 'femur']);
  const pin = ask('tell me more', {pin: 'right-femur-greater-trochanter'});
  assert.equal(pin.evidence.pins[0].id, 'right-femur-greater-trochanter');
  const follow = ask('and where does it insert?', {}, ['what is the supraspinatus']);
  assert.equal(follow.via, 'history');
  assert.equal(follow.names[0], 'supraspinatus');
  assert.equal(ask('what does it do?').via, 'none');
});

test('short forms and heads: "pec major", "glute med", the clavicular head', () => {
  const pec = ask('show me the clavicular head of pec major');
  assert.deepEqual(pec.names, ['clavicular part of pectoralis major']);
  assert.ok(!pec.names.some((n) => n.includes('alar')), 'a lone "major" never finds major alar cartilage');
  assert.deepEqual(pec.missing, []);
  assert.equal(ask('where does pec major insert').names[0], 'pectoralis major');
  assert.equal(ask('pec minor').names[0], 'pectoralis minor');
  assert.equal(ask('what does glute med do').names[0], 'gluteus medius');
  assert.equal(ask('sternal head of pectoralis major').names[0], 'sternocostal part of pectoralis major');
  // With pectoralis major on screen the part needs no whole: the part first, then what is selected.
  const onScreen = ask('show me the clavicular head', {selected: ['FJ1446', 'FJ1464']});
  assert.deepEqual(onScreen.names, ['clavicular part of pectoralis major', 'pectoralis major']);
  assert.equal(onScreen.via, 'question');
});

test('names the atlas lacks are reported, never guessed', () => {
  for (const [q, word] of [
    ['where is the brachial plexus', 'plexus'],
    ['what does the internal oblique do', 'oblique'],
    ['quadratus lumborum origin', 'lumborum'],
    ['what is the axillary nerve', 'axillary'],
  ] as const) {
    const r = ask(q);
    assert.equal(r.via, 'none', q);
    assert.ok(r.missing.some((m) => m.split(' ').includes(word)), `${q}: ${r.missing}`);
  }
});

test('a whole name with letters wrong is found, with another part selected', () => {
  const scene = {visible: [], selected: ['FJ1468'], isolate: false, peeled: [], pin: null};
  for (const [q, name] of [
    ['Gliteus medius', 'gluteus medius'],
    ['Flexor digitorium superficialis', 'flexor digitorum superficialis'],
    ['origin of gliteus medius', 'gluteus medius'],
  ] as const) {
    const r = retrieve(pack, {q, scene, history: []});
    assert.deepEqual([r.via, r.names], ['question', [name]], q);
  }
  // Half of a name the atlas lacks is still never taken for something else.
  assert.deepEqual(retrieve(pack, {q: 'quadratus lumborum', scene, history: []}).unsure, ['quadratus lumborum']);
});

test('a name nothing matched, with a part selected, asks for a second look; ordinary follow-ups do not', () => {
  const scene = {visible: [], selected: ['FJ1468'], isolate: false, peeled: [], pin: null};
  const unsure = (q: string) => retrieve(pack, {q, scene, history: []}).unsure;
  for (const q of ["Palmer's longus", 'Flexor digitarium superficialis -', 'Latissimus dorsi', 'the cruciate ligaments', '背阔肌']) assert.ok(unsure(q).length, q);
  for (const q of ['Location', 'Parts', 'why?', 'Clinicals', 'fiber direction', 'Blood supply and relations', 'Origin and insertion', 'Joint', 'Ligaments', 'IN LATIN NAME', 'What does it do?', 'how far does it stretch', 'deltoid']) assert.deepEqual(unsure(q), [], q);
});

test('parts the atlas has under another name', () => {
  const first = (q: string) => ask(q).names;
  assert.deepEqual(first('where does profunda femoris come from'), ['deep femoral artery']);
  assert.deepEqual(first('profunda femoris vein'), ['deep femoral vein']);
  assert.deepEqual(first('Y EL BICEP FEMORAL/'), ['biceps femoris']);
  assert.deepEqual(first('cerebrum'), ['cerebral hemisphere']);
  assert.deepEqual(first('truncus brachiocephalicus'), ['brachiocephalic artery']);
  assert.deepEqual(first('L4-L5 disc bulge'), ['intervertebral disk of fourth lumbar vertebra']);
  assert.deepEqual(first('disc at L5/S1'), ['intervertebral disk of fifth lumbar vertebra']);
  assert.deepEqual(first('where is the penis').slice(0, 3), ['corpus cavernosum of penis', 'corpus spongiosum of penis', 'glans penis']);
  assert.deepEqual(first('funzione gran dentato'), ['serratus anterior']);
});

test('a full name beats a part of what is selected that shares one word of it', () => {
  const trunk = pack.index.entries.find((e) => e.name.toLowerCase() === 'trunk of thoraco-acromial artery')!;
  const r = retrieve(pack, {q: 'brachiocephalic trunk', scene: {visible: [], selected: [trunk.elements[0]], isolate: false, peeled: [], pin: null}, history: []});
  assert.equal(r.names[0], 'brachiocephalic artery');
});

test('missing names keep their phrase', () => {
  assert.deepEqual(ask('where is the axillary nerve').missing, ['axillary nerve']);
  assert.deepEqual(ask('where is the brachial plexus').missing, ['brachial plexus']);
});

test('evidence stays within the limits and the parser accepts it', () => {
  for (const q of ['explain the rotator cuff and the deltoid and the femur and the humerus', 'heart', 'thorax and lungs and heart and liver and spleen']) {
    const r = ask(q);
    assert.ok(r.evidence.structures.length <= 4 && r.evidence.pins.length <= 12, q);
    assert.equal(new Set(r.evidence.pins.map((p) => p.handle)).size, r.evidence.pins.length);
  }
  const r = ask('origin and insertion of deltoid');
  const items = [...createParser(r.evidence).push('@cat anatomy\n@isolate S1\n@orbit P1\nIt lifts the arm. [P1]\n')];
  const isolate = items.find((i) => i.kind === 'action' && i.action.type === 'isolate');
  assert.ok(isolate && isolate.kind === 'action' && isolate.action.type === 'isolate' && isolate.action.ids.length === 3, 'isolate acts on all three parts');
  const orbit = items.find((i) => i.kind === 'action' && i.action.type === 'orbit');
  assert.ok(orbit && orbit.kind === 'action' && orbit.action.type === 'orbit' && ['FJ1467', 'FJ1468', 'FJ1513'].includes(orbit.action.mesh));
});

test('retrieval is fast enough to run on every question', () => {
  const t = performance.now();
  for (let i = 0; i < 200; i++) ask(['what does the supraspinatus do', 'where is the greater trochanter', 'biceps vs triceps', 'what does it do'][i % 4]);
  assert.ok((performance.now() - t) / 200 < 10, 'under 10 ms each');
});

test('the scene: a whole stays whole, a group resolves to its wholes, the other side and both sides', () => {
  const heart = ask('what is this', {selected: pack.index.byKey.get('heart')!.elements, isolate: true});
  assert.deepEqual(heart.names, ['heart']);
  const both = ask('biceps vs triceps');
  const sel = both.evidence.structures.flatMap((s) => s.parts);
  const group = ask('what do they do', {selected: sel, isolate: true});
  assert.deepEqual(group.names.sort(), ['biceps brachii', 'triceps brachii']);
  const other = ask('the other side please', {selected: sel, isolate: true});
  assert.ok(other.evidence.structures.every((s) => s.label.endsWith('(left)')), other.evidence.structures.map((s) => s.label).join());
  assert.equal(other.side, 'left');
  assert.deepEqual(other.absent, [], 'ordinary words are not reported as missing');
  assert.equal(ask('show both sides', {selected: sel}).evidence.structures.length, 4);
});

test('Hinglish, groups, joints and abbreviations', () => {
  assert.deepEqual(ask('biceps kya karta hai').names, ['biceps brachii']);
  assert.ok(ask('intestine??').names.includes('small intestine'));
  assert.deepEqual(ask('which bones make the elbow joint?').names, ['humerus', 'radius', 'ulna']);
  assert.deepEqual(ask('list the muscles of the arm').names.length, 4);
  assert.equal(ask('meniscus of the knee', {}, ['show me the femur']).via === 'history', false, 'a new name is not answered with the last structure');
});
