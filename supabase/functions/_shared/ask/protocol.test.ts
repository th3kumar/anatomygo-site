import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createParser, withHandles, type Item} from './protocol.ts';
import {AskInputError, decodeEvents, encodeEvent, parseRequest, type AskEvent} from './contract.ts';

const evidence = withHandles(
  [
    {id: 'FJ3156', parts: ['FJ3156'], label: 'Right supraspinatus', system: 'muscular', region: 'Shoulder'},
    {id: 'FJ3200', parts: ['FJ3200'], label: 'Right scapula', system: 'skeletal', region: 'Back'},
    {id: 'FJ1001', parts: ['FJ1001', 'FJ1002', 'FJ1003'], label: 'Right deltoid', system: 'muscular', region: 'Shoulder'},
  ],
  [
    {id: 'lm_fossa', structure: 'FJ3156', label: 'Supraspinous fossa', kind: 'origin', text: 'Arises from the supraspinous fossa.'},
    {id: 'lm_tubercle', structure: 'FJ3156', label: 'Greater tubercle, superior facet', kind: 'insertion', text: 'Inserts on the superior facet.'},
  ],
);

const ANSWER = `@cat anatomy
@show S1
@ghost on
@pins S1 origin,insertion
Supraspinatus starts lifting your arm out to the side
and helps the deltoid finish the movement. [P1][P2]

It runs from the fossa above the scapular spine to the top of the greater tubercle. [P1][P2]
@orbit P2
`;

function run(text: string, chunk: number): Item[] {
  const parser = createParser(evidence);
  const items: Item[] = [];
  for (let i = 0; i < text.length; i += chunk) items.push(...parser.push(text.slice(i, i + chunk)));
  items.push(...parser.end());
  return items;
}
const paragraphs = (items: Item[]) => {
  const out: string[] = [];
  for (const it of items) if (it.kind === 'text') out[it.p] = (out[it.p] ?? '') + it.delta;
  return out.map((s) => s.trim());
};
const of = <K extends Item['kind']>(items: Item[], kind: K) => items.filter((i): i is Extract<Item, {kind: K}> => i.kind === kind);

test('a full answer becomes category, actions, paragraphs and citations', () => {
  const items = run(ANSWER, ANSWER.length);
  assert.deepEqual(of(items, 'cat'), [{kind: 'cat', value: 'anatomy', assumed: false}]);
  assert.deepEqual(
    of(items, 'action').map((a) => a.action),
    [
      {type: 'show', ids: ['FJ3156'], label: 'Right supraspinatus'},
      {type: 'ghost', on: true},
      {type: 'pins', id: 'FJ3156', kinds: ['origin', 'insertion'], label: 'Right supraspinatus'},
      {type: 'orbit', pin: 'lm_tubercle', mesh: 'FJ3156'},
    ],
  );
  assert.deepEqual(paragraphs(items), [
    'Supraspinatus starts lifting your arm out to the side and helps the deltoid finish the movement.',
    'It runs from the fossa above the scapular spine to the top of the greater tubercle.',
  ]);
  assert.deepEqual(
    of(items, 'cite').map((c) => [c.p, c.pin]),
    [
      [0, 'lm_fossa'],
      [0, 'lm_tubercle'],
      [1, 'lm_fossa'],
      [1, 'lm_tubercle'],
    ],
  );
  assert.equal(of(items, 'flag').length, 0);
});

test('the result does not depend on how the stream is chunked', () => {
  const whole = run(ANSWER, ANSWER.length);
  for (const size of [1, 2, 3, 7, 16]) {
    const parts = run(ANSWER, size);
    assert.deepEqual(paragraphs(parts), paragraphs(whole), `chunk ${size}`);
    assert.deepEqual(of(parts, 'action'), of(whole, 'action'), `chunk ${size}`);
    assert.deepEqual(of(parts, 'cite'), of(whole, 'cite'), `chunk ${size}`);
    assert.deepEqual(of(parts, 'flag'), of(whole, 'flag'), `chunk ${size}`);
  }
});

test('the first action arrives before the prose is finished', () => {
  const parser = createParser(evidence);
  const first = [...parser.push('@cat anatomy\n@show S1\nSupraspin')];
  assert.ok(first.some((i) => i.kind === 'action'), 'show is emitted as soon as its line ends');
  assert.ok(!first.some((i) => i.kind === 'text'), 'a half word is held back');
});

test('unknown handles, invented citations, links and markdown are dropped and flagged', () => {
  const items = run('@cat anatomy\n@show S1 S9\n@orbit P7\n**Supraspinatus** see https://example.com for more [P9] [P1]\n', 5);
  assert.deepEqual(of(items, 'action').map((a) => a.action), [{type: 'show', ids: ['FJ3156'], label: 'Right supraspinatus'}]);
  assert.equal(paragraphs(items)[0], 'Supraspinatus see for more');
  assert.deepEqual(of(items, 'flag').map((f) => f.reason).sort(), ['bad_citation', 'link_removed', 'markdown_removed', 'unknown_handle', 'unknown_handle']);
});

test('a stop category is reported first; a late one still stops the turn', () => {
  assert.deepEqual(run('@cat medical\nI cannot diagnose.\n', 3)[0], {kind: 'cat', value: 'medical', assumed: false});
  const late = run('@cat anatomy\nSome words. [P1]\n@cat emergency\n', 4);
  assert.ok(late.some((i) => i.kind === 'cat' && i.value === 'emergency'));
  assert.ok(late.some((i) => i.kind === 'flag' && i.reason === 'late_category'));
});

test('a missing category is assumed to be anatomy and flagged', () => {
  const items = run('The deltoid abducts the arm. [P1]\n', 6);
  assert.deepEqual(items[0], {kind: 'flag', reason: 'no_category', detail: ''});
  assert.deepEqual(items[1], {kind: 'cat', value: 'anatomy', assumed: true});
});

test('actions are capped per answer', () => {
  const items = run('@cat anatomy\n' + '@ghost on\n'.repeat(9), 9);
  assert.equal(of(items, 'action').length, 6);
  assert.equal(of(items, 'flag').filter((f) => f.reason === 'too_many_actions').length, 3);
});

test('system and pin-kind aliases are understood; nonsense is not', () => {
  const items = run('@cat anatomy\n@only muscles,bones\n@pins S1 insertions\n@only kidneys\n@spin S1\n@show\n', 4);
  assert.deepEqual(of(items, 'action').map((a) => a.action), [
    {type: 'only', systems: ['muscular', 'skeletal']},
    {type: 'pins', id: 'FJ3156', kinds: ['insertion'], label: 'Right supraspinatus'},
  ]);
  assert.deepEqual(of(items, 'flag').map((f) => f.reason), ['bad_action', 'bad_action', 'bad_action']);
});

test('a dose in the prose is flagged once per paragraph; paragraphs without a citation are flagged', () => {
  const items = run('@cat anatomy\nTake 400 mg of ibuprofen twice, then 200mg.\n', 3);
  assert.equal(of(items, 'flag').filter((f) => f.reason === 'dosing').length, 1);
  assert.equal(of(items, 'flag').filter((f) => f.reason === 'uncited').length, 1);
});

test('requests are checked strictly', () => {
  const good = {q: ' What does the deltoid do? ', scene: {visible: ['muscular'], selected: ['FJ1001'], isolate: false, peeled: [], pin: null}, history: [], device: 'abcdef12-3456', client: 'web/2026.12.10'};
  const r = parseRequest(JSON.stringify(good));
  assert.equal(r.q, 'What does the deltoid do?');
  const bad: [unknown, string][] = [
    [{...good, q: ''}, 'bad_question'],
    [{...good, q: 'x'.repeat(501)}, 'bad_question'],
    [{...good, q: 'hi\u0000'}, 'bad_question'],
    [{...good, scene: {...good.scene, visible: ['kidneys']}}, 'bad_scene'],
    [{...good, scene: {...good.scene, selected: ['a b']}}, 'bad_scene'],
    [{...good, history: [{q: 'x', a: 'y'.repeat(301)}]}, 'bad_history'],
    [{...good, device: 'x'}, 'bad_device'],
  ];
  for (const [body, code] of bad) assert.throws(() => parseRequest(JSON.stringify(body)), (e: unknown) => e instanceof AskInputError && e.code === code, code);
  assert.throws(() => parseRequest('{'), (e: unknown) => e instanceof AskInputError && e.code === 'bad_json');
  assert.equal(parseRequest(JSON.stringify({...good, client: '<script>'})).client, 'unknown');
});

test('events survive encoding and arbitrary network splits', () => {
  const events: AskEvent[] = [
    {event: 'meta', data: {turn: 't1', ref: 'T100-00', route: 'llm', prompt: 'v0', model: 'm', left: 3, signedIn: false}},
    {event: 'action', data: {type: 'show', ids: ['FJ3156']}},
    {event: 'text', data: {p: 0, delta: 'Line with "quotes"\nand a newline'}},
    {event: 'done', data: {ms: 1, ttft: null, in: null, out: null, usd: null}},
  ];
  const wire = events.map(encodeEvent).join('') + 'event: future\ndata: {}\n\n';
  for (const size of [1, 5, 13, wire.length]) {
    const got: AskEvent[] = [];
    let rest = '';
    for (let i = 0; i < wire.length; i += size) {
      const r = decodeEvents(rest + wire.slice(i, i + size));
      got.push(...r.events);
      rest = r.rest;
    }
    assert.deepEqual(got, events, `split ${size}`);
  }
});

test('@choose lists two or more known structures; one, or unknown handles, is a bad line', () => {
  const items = run('@cat anatomy\n@choose S1,S2\nWhich one do you mean?\n', 3);
  const c = of(items, 'choose');
  assert.equal(c.length, 1);
  assert.deepEqual(c[0].options.map((o) => o.handle), ['S1', 'S2']);
  assert.ok(of(run('@cat anatomy\n@choose S1,S9\nWhich?\n', 5), 'flag').some((f) => f.reason === 'bad_action'));
  assert.equal(of(run('@cat anatomy\n@choose S1\nWhich?\n', 5), 'choose').length, 0);
});

test('handles written in sentences become names; "(S1)" after a name is dropped', () => {
  const text = (s: string) => of(run(s, 4), 'text').map((t) => t.delta).join('');
  assert.equal(text('@cat anatomy\nThe muscle S1, here, is strong.\n'), 'The muscle right supraspinatus, here, is strong.');
  assert.equal(text('@cat anatomy\nThe supraspinatus (S1) lifts.\n'), 'The supraspinatus lifts.');
});

test('sacral nerve roots stay as written, whatever handles the evidence has', () => {
  const text = (s: string, chunk = 4) => of(run(`@cat anatomy\n${s}\n`, chunk), 'text').map((t) => t.delta).join('');
  for (const s of [
    'Los dos están inervados por el nervio ciático (raíces L5, S1 y S2).',
    'The long head is supplied by the tibial part of the sciatic nerve (L5, S1, S2).',
    'The nerve to piriformis (S1, S2) supplies it.',
    'The superior gluteal nerve (L4 to S1) supplies it.',
    'The pudendal nerve (S2 to S4) controls these muscles.',
    'Erection depends on parasympathetic fibres from S2 to S4.',
    'It comes from the S1 and S2 nerve roots.',
    'Fibres leave the sacral cord at S2, S3 and S4.',
    'The ankle jerk tests the nerve root S1.',
    'The nerve is the obturator internus nerve (L5 to S2).',
  ])
    for (const chunk of [1, 4, 500]) assert.equal(text(s, chunk), s);
  // Handles in plain sentences are still replaced.
  assert.equal(text('Here S2 sits behind S3.'), 'Here right scapula sits behind right deltoid.');
  assert.equal(text('S1 and S2 move together.'), 'right supraspinatus and right scapula move together.');
});

test('@next: one go-deeper question, cleaned, not an action and not text', () => {
  const p = createParser(evidence);
  const items = [...p.push('@cat anatomy\n@show S1\nIt lifts the arm. [P1]\n@next How does it work with the **deltoid** [S1]\n@next A second one is ignored?\n'), ...p.end()];
  const next = items.filter((i) => i.kind === 'next');
  assert.deepEqual(next, [{kind: 'next', q: 'How does it work with the deltoid?'}]);
  assert.ok(!items.some((i) => i.kind === 'text' && /How does it/.test(i.delta)));
  assert.equal(items.filter((i) => i.kind === 'action').length, 1);
  const short = createParser(evidence);
  assert.ok([...short.push('@cat anatomy\nWords.\n@next Why?\n'), ...short.end()].some((i) => i.kind === 'flag' && i.reason === 'bad_action'));
  const roots = createParser(evidence);
  assert.deepEqual([...roots.push('@cat anatomy\nWords.\n@next Which muscles do the L5 and S1 roots supply?\n'), ...roots.end()].filter((i) => i.kind === 'next'), [{kind: 'next', q: 'Which muscles do the L5 and S1 roots supply?'}]);
});
