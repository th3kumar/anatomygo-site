import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lookupWith, LOOKUP_MODEL, parseNames} from './lookup.ts';
import type {ModelStream} from './model.ts';

test('the lookup’s one line becomes clean English names; NONE is none', () => {
  assert.deepEqual(parseNames('urinary bladder'), ['urinary bladder']);
  assert.deepEqual(parseNames('Talus; tibia; "fibula"\nextra line'), ['talus', 'tibia', 'fibula']);
  assert.deepEqual(parseNames('latissimus dorsi, teres major, latissimus dorsi'), ['latissimus dorsi', 'teres major']);
  assert.deepEqual(parseNames('NONE'), []);
  assert.deepEqual(parseNames('none.'), []);
  assert.deepEqual(parseNames(''), []);
  assert.deepEqual(parseNames('a; b; c; d; e; f'.replace(/\b(\w)\b/g, '$1$1$1')), ['aaa', 'bbb', 'ccc', 'ddd'], 'four at most');
  assert.deepEqual(parseNames('<script>; ok name'), ['ok name'], 'only plain names');
});

test('the lookup asks its model with a little thinking, and a failure is null', async () => {
  const seen: {model: string; effort: string; max: number}[] = [];
  const ok: ModelStream = async function* (req) {
    seen.push({model: req.model, effort: req.effort, max: req.maxTokens});
    yield {text: 'vermiform '};
    yield {text: 'appendix'};
    yield {usage: {in: 300, cached: 0, out: 4, usd: 0.00005}};
  };
  const got = await lookupWith(ok)('where is usus buntu');
  assert.deepEqual(got?.names, ['vermiform appendix']);
  assert.equal(got?.usd, 0.00005);
  assert.deepEqual(seen, [{model: LOOKUP_MODEL, effort: 'low', max: 1500}]);
  const broken: ModelStream = async function* () {
    throw new Error('HTTP 503');
  };
  assert.equal(await lookupWith(broken)('x'), null);
});
