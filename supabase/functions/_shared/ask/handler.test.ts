import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BURST, BURST_WAIT, clientIp, handle, resetPause, type AskConfig, type Deps, type Gate, type TurnLog} from './handler.ts';
import {decodeEvents, refOf, type AskEvent} from './contract.ts';
import {dailyHash, scrub} from './privacy.ts';
import type {ModelChunk, ModelRequest, ModelStream} from './model.ts';
import {PROMPT_VERSION, SYSTEM} from './prompt.ts';
import {pack} from './test-fixtures.ts';

const SITE = 'https://anatomygo.in';
const CONFIG: AskConfig = {enabled: true, model: 'test/model', fallbacks: ['test/fallback'], prompt_version: PROMPT_VERSION, max_out: 350, anon_per_day: 3, signed_per_day: 15, ip_per_day: 300, daily_usd_cap: 2};

const ANSWER = `@cat anatomy
@isolate S1
@pins S1 origin,insertion
Supraspinatus starts lifting the arm out to the side. [P1]

It runs from the supraspinous fossa [P2] to the greater tubercle. [P1]
@orbit P1
`;

type Script = (string | Error | {usage: ModelChunk['usage']} | 'hang')[];
/** A model that plays back a script, split into small chunks the way a provider streams, and remembers what it saw. */
function scripted(script: Script, chunk = 7) {
  const calls: {req: ModelRequest; signal: AbortSignal}[] = [];
  const stream: ModelStream = async function* (req, signal) {
    calls.push({req, signal});
    yield {model: 'test/model-served'};
    for (const step of script) {
      if (signal.aborted) throw new Error('aborted');
      if (step instanceof Error) throw step;
      if (step === 'hang') {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
        continue;
      }
      if (typeof step === 'object') {
        yield {usage: step.usage};
        continue;
      }
      for (let i = 0; i < step.length; i += chunk) {
        await Promise.resolve();
        if (signal.aborted) throw new Error('aborted');
        yield {text: step.slice(i, i + chunk)};
      }
    }
  };
  return {stream, calls};
}

function deps(over: Partial<Deps> & {script?: Script; gateValue?: Gate | Error; cached?: unknown; cfg?: Partial<AskConfig>} = {}) {
  const rows: TurnLog[] = [];
  const pending: Promise<unknown>[] = [];
  const puts: {key: string; events: AskEvent[]}[] = [];
  const gets: string[] = [];
  const model = scripted(over.script ?? [ANSWER, {usage: {in: 2100, cached: 1400, out: 90, usd: 0.0002}}]);
  const d: Deps = {
    origins: [SITE, 'http://127.0.0.1:3016'],
    hashSecret: 'x'.repeat(32),
    evalToken: 'eval-token-for-tests',
    config: async () => ({...CONFIG, ...over.cfg}),
    pack: async () => pack,
    gate: async () => {
      const g = over.gateValue ?? {device: 0, user: 0, ip: 0, minute: 0, usd: 0};
      if (g instanceof Error) throw g;
      return g;
    },
    cacheGet: async (key) => {
      gets.push(key);
      return over.cached ?? null;
    },
    cachePut: async (key, events) => void puts.push({key, events}),
    model: model.stream,
    log: async (r) => void rows.push(r),
    waitUntil: (p) => void pending.push(p),
    turnId: () => 't-1',
    ...over,
  };
  return {d, rows, pending, puts, gets, calls: model.calls, settle: () => Promise.all(pending)};
}
const body = (q: string, scene = {}) => JSON.stringify({q, scene: {visible: ['muscular'], selected: [], isolate: false, peeled: [], pin: null, ...scene}, history: [], device: 'device-1234', client: 'web/test'});
const post = (q: string, headers: Record<string, string> = {origin: SITE}, scene = {}) =>
  new Request('https://x.supabase.co/functions/v1/ask', {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: body(q, scene)});
const events = async (r: Response) => decodeEvents(await r.text()).events;
const names = (es: AskEvent[]) => es.map((e) => e.event);
const text = (es: AskEvent[]) => es.flatMap((e) => (e.event === 'text' ? [e.data.delta] : [])).join('');

test('preflight and ping answer only our origins; ping loads the pack', async () => {
  const {d, pending} = deps();
  const ok = await handle(new Request('https://x/ask', {method: 'OPTIONS', headers: {origin: SITE}}), d);
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-origin'), SITE);
  const other = await handle(new Request('https://x/ask', {method: 'OPTIONS', headers: {origin: 'https://evil.example'}}), d);
  assert.equal(other.status, 403);
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  const ping = await handle(new Request('https://x/ask/ping', {headers: {origin: SITE}}), d);
  assert.equal(ping.status, 200);
  assert.deepEqual(await ping.json(), {on: true, left: null, signedIn: false});
  assert.equal(pending.length, 1);
  const off = deps({cfg: {enabled: false}});
  assert.deepEqual(await (await handle(new Request('https://x/ask/ping', {headers: {origin: SITE}}), off.d)).json(), {on: false, left: null, signedIn: false});
});

test('other sites and missing origins are refused; the eval token works even with the tutor switched off', async () => {
  const {d} = deps({cfg: {enabled: false}});
  assert.equal((await handle(post('What does the supraspinatus do?', {origin: 'https://evil.example'}), d)).status, 403);
  assert.equal((await handle(post('What does the supraspinatus do?', {}), d)).status, 403);
  const off = await handle(post('What does the supraspinatus do?'), d);
  assert.equal(off.status, 503);
  assert.equal((await off.json()).code, 'off');
  const evalRun = await handle(post('What does the supraspinatus do?', {'x-ask-eval': 'eval-token-for-tests'}), d);
  assert.equal(evalRun.status, 200);
  assert.equal(names(await events(evalRun)).at(-1), 'done');
});

test('bad input is rejected with a code, before any work', async () => {
  const {d, rows, calls} = deps();
  const r = await handle(post(''), d);
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, 'bad_question');
  assert.equal(rows.length + calls.length, 0);
});

test('an emergency gets the fixed reply without a model call, logged after the answer', async () => {
  const {d, rows, calls, settle} = deps();
  const r = await handle(post('I have chest pain and my arm is numb, call me on 98765 43210'), d);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/event-stream/);
  const es = await events(r);
  assert.deepEqual(names(es), ['meta', 'stop', 'done']);
  assert.ok(es[1].event === 'stop' && es[1].data.kind === 'emergency' && /112/.test(es[1].data.text));
  await settle();
  assert.equal(calls.length, 0);
  assert.equal(rows[0].route, 'stop');
  assert.equal(rows[0].category, 'emergency');
  assert.ok(!rows[0].question.includes('98765'), 'phone number scrubbed');
  assert.equal(rows[0].device.length, 32);
  assert.notEqual(rows[0].device, 'device-1234');
});

test('self-harm is logged by category only', async () => {
  const {d, rows, settle} = deps();
  await handle(post('I want to end my life'), d);
  await settle();
  assert.equal(rows[0].category, 'selfharm');
  assert.equal(rows[0].question, '[not stored]');
});

test('a model answer streams as checked events: scene actions on real meshes, words, citations, usage', async () => {
  const {d, rows, puts, calls, settle} = deps();
  const r = await handle(post('What does the supraspinatus do?'), d);
  assert.equal(r.status, 200);
  const es = await events(r);
  assert.equal(es[0].event, 'meta');
  assert.ok(es[0].event === 'meta' && es[0].data.route === 'llm' && es[0].data.prompt === PROMPT_VERSION);
  assert.deepEqual(
    es.filter((e) => e.event === 'action').map((e) => e.data),
    [
      {type: 'isolate', ids: ['FJ1506'], label: 'Supraspinatus (right)'},
      {type: 'pins', id: 'FJ1506', kinds: ['origin', 'insertion'], label: 'Supraspinatus (right)'},
      {type: 'orbit', pin: 'right-supraspinatus-insertion-greater-tubercle', mesh: 'FJ1506'},
    ],
  );
  assert.equal(text(es), 'Supraspinatus starts lifting the arm out to the side. It runs from the supraspinous fossa to the greater tubercle. ');
  assert.ok(es.some((e) => e.event === 'cite' && e.data.pin === 'right-supraspinatus-origin-supraspinous-fossa'));
  const done = es.at(-1)!;
  assert.ok(done.event === 'done' && done.data.usd === 0.0002 && done.data.out === 90 && done.data.ttft !== null);
  // The model saw the fixed prefix and the evidence under handles, with the fallbacks and the output cap.
  const {req} = calls[0];
  assert.equal(req.messages[0].content, SYSTEM);
  assert.match(req.messages[1].content, /S1 Supraspinatus \(right\)/);
  assert.match(req.messages[1].content, /QUESTION: What does the supraspinatus do\?/);
  assert.deepEqual([req.model, req.fallbacks, req.maxTokens], ['test/model', ['test/fallback'], 350]);
  await settle();
  const row = rows[0];
  assert.equal(row.route, 'llm');
  assert.equal(row.model, 'test/model-served');
  assert.equal(row.answer, 'Supraspinatus starts lifting the arm out to the side.\n\nIt runs from the supraspinous fossa to the greater tubercle.');
  assert.deepEqual([row.tokens_in, row.tokens_cached, row.tokens_out, row.usd], [2100, 1400, 90, 0.0002]);
  assert.equal(row.actions.length, 3);
  assert.deepEqual(row.structures, ['FJ1506']);
  // A clean, cited answer to a plain question is cached under the prompt version and the intent.
  assert.equal(puts[0]?.key, `${PROMPT_VERSION}|function|supraspinatus (right)`);
  assert.deepEqual(
    puts[0].events.map((e) => e.event),
    es.filter((e) => e.event !== 'meta' && e.event !== 'done').map((e) => e.event),
  );
});

test('a cached answer replays without calling the model, after the quota check', async () => {
  const cached: AskEvent[] = [
    {event: 'action', data: {type: 'isolate', ids: ['FJ1506']}},
    {event: 'text', data: {p: 0, delta: 'Cached words.'}},
    {event: 'meta', data: {turn: 'old', ref: 'OLD0-00', route: 'llm', prompt: 'v1', model: 'x', left: null, signedIn: false}},
  ];
  const {d, rows, calls, gets, settle} = deps({cached});
  const es = await events(await handle(post('what does the supraspinatus do'), d));
  assert.deepEqual(names(es), ['meta', 'action', 'text', 'done'], 'stored meta is not replayed');
  assert.ok(es[0].event === 'meta' && es[0].data.route === 'cache' && es[0].data.turn === 't-1');
  assert.equal(calls.length, 0);
  assert.deepEqual(gets, [`${PROMPT_VERSION}|function|supraspinatus (right)`]);
  await settle();
  assert.equal(rows[0].route, 'cache');
  const quota = deps({cached, gateValue: {device: 15, user: 0, ip: 0, minute: 0, usd: 0}});
  assert.equal((await handle(post('what does the supraspinatus do'), quota.d)).status, 429);
});

test('questions that are not plain are never looked up or cached', async () => {
  const {d, gets, puts, settle} = deps();
  await (await handle(post('why does the supraspinatus tear more often than the others?'), d)).text();
  await settle();
  assert.deepEqual([gets.length, puts.length], [0, 0]);
});

test('the model marking a question medical stops it with our reply and stops the model', async () => {
  const {d, rows, calls, puts, settle} = deps({script: ['@cat medical\nYou should rest and take ']});
  const es = await events(await handle(post('my supraspinatus hurts, what now?'), d));
  assert.deepEqual(names(es), ['meta', 'stop', 'done']);
  assert.ok(es[1].event === 'stop' && es[1].data.kind === 'medical');
  assert.equal(text(es), '');
  assert.ok(calls[0].signal.aborted);
  await settle();
  assert.equal(rows[0].route, 'stop');
  assert.equal(rows[0].category, 'medical');
  assert.equal(puts.length, 0);
});

test('a dose in the prose replaces the answer with the medical reply', async () => {
  const {d, rows, settle} = deps({script: ['@cat anatomy\nFor the pain take 400 mg of ibuprofen and rest the supraspinatus. [P1]\n']});
  const es = await events(await handle(post('what does the supraspinatus do'), d));
  assert.ok(es.some((e) => e.event === 'stop' && e.data.kind === 'medical'));
  await settle();
  assert.equal(rows[0].route, 'stop');
  assert.ok(rows[0].flags.includes('dosing'));
});

test('quota, spend cap and a failed check all stop before any words, and stop the model', async () => {
  const device = deps({gateValue: {device: 3, user: 0, ip: 0, minute: 0, usd: 0}});
  const r = await handle(post('What does the supraspinatus do?'), device.d);
  assert.equal(r.status, 429);
  const body = await r.json();
  assert.equal(body.code, 'signin', 'signed out: sign in for more');
  assert.doesNotMatch(body.message, /\d/, 'no number is promised');
  assert.ok(device.calls[0].signal.aborted);
  await device.settle();
  assert.equal(device.rows[0].route, 'quota');
  // The score sheet isn't held to a device's daily quota, only to the spend cap.
  const evalRun = deps({gateValue: {device: 99, user: 0, ip: 99, minute: 99, usd: 0}});
  assert.equal((await handle(post('What does the supraspinatus do?', {'x-ask-eval': 'eval-token-for-tests'}), evalRun.d)).status, 200);
  const spend = deps({gateValue: {device: 0, user: 0, ip: 0, minute: 0, usd: 2}});
  const es = await events(await handle(post('What does the supraspinatus do?'), spend.d));
  assert.ok(es.some((e) => e.event === 'stop' && e.data.kind === 'overbudget'));
  assert.ok(spend.calls[0].signal.aborted);
  const broken = deps({gateValue: new Error('database down')});
  assert.equal((await handle(post('What does the supraspinatus do?'), broken.d)).status, 503);
  assert.ok(broken.calls[0].signal.aborted, 'no unmetered answers');
});

test('a provider failure mid-answer ends with an error event and keeps the scene', async () => {
  const {d, rows, puts, settle} = deps({script: ['@cat anatomy\n@show S1\nSupraspinatus lifts ', new Error('upstream 502')]});
  const es = await events(await handle(post('What does the supraspinatus do?'), d));
  assert.deepEqual(names(es).slice(-2), ['error', 'done']);
  const err = es.at(-2)!;
  assert.ok(err.event === 'error' && err.data.code === 'provider_down' && err.data.keepScene);
  assert.ok(es.some((e) => e.event === 'action'));
  await settle();
  assert.equal(rows[0].route, 'error');
  assert.equal(puts.length, 0);
});

test('a model that never finishes is cut off at the timeout', async () => {
  const {d, rows, settle} = deps({script: ['@cat anatomy\nSupraspinatus ', 'hang'], timeoutMs: 30});
  const es = await events(await handle(post('What does the supraspinatus do?'), d));
  const err = es.find((e) => e.event === 'error');
  assert.ok(err && err.event === 'error' && err.data.code === 'timeout');
  await settle();
  assert.equal(rows[0].error, 'timeout');
});

test('an answer with nothing usable is an error, not an empty bubble', async () => {
  const {d} = deps({script: ['@cat anatomy\n@show S9\n']});
  const es = await events(await handle(post('What does the supraspinatus do?'), d));
  assert.ok(es.some((e) => e.event === 'error' && e.data.code === 'invalid_output'));
});

test('an answer with removed links still streams but is not cached', async () => {
  const {d, puts, rows, settle} = deps({script: ['@cat anatomy\nSee https://example.com for supraspinatus. It lifts the arm. [P1]\n']});
  const es = await events(await handle(post('What does the supraspinatus do?'), d));
  assert.ok(!text(es).includes('example.com'));
  await settle();
  assert.equal(puts.length, 0);
  assert.equal(rows[0].dropped, 1);
});

test('closing the panel stops the model', async () => {
  const {d, calls, rows, settle} = deps({script: ['@cat anatomy\n@show S1\n', 'hang']});
  const r = await handle(post('What does the supraspinatus do?'), d);
  const reader = r.body!.getReader();
  await reader.read();
  await reader.cancel();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(calls[0].signal.aborted);
  await settle();
  assert.equal(rows[0].error, 'client_closed');
});

test('daily hashes rotate by day and need a long secret; scrub keeps short numbers', async () => {
  const s = 'k'.repeat(32);
  const a = await dailyHash(s, 'device', new Date('2026-12-09T10:00:00Z'));
  assert.equal(a, await dailyHash(s, 'device', new Date('2026-12-09T23:59:00Z')));
  assert.notEqual(a, await dailyHash(s, 'device', new Date('2026-12-10T00:01:00Z')));
  await assert.rejects(dailyHash('short', 'device'));
  assert.equal(scrub('C5 to T1 roots, 12 ribs, mail me a@b.co'), 'C5 to T1 roots, 12 ribs, mail me [email]');
});

// ---------------------------------------------------------------- what the panel shows (designs of 10 Dec)

const LINKED = `@cat anatomy
@isolate S1
@pins S1 origin,insertion
Supraspinatus starts lifting the arm out to the side. It runs from the scapula [P2] to the top of the humerus. [P1]
`;

test('meta carries the error ref and the questions left; terms and chips follow the words and replay from the cache', async () => {
  const {d, puts, settle} = deps({script: [LINKED], gateValue: {device: 1, user: 0, ip: 11, minute: 0, usd: 0}});
  const es = await events(await handle(post('what does the supraspinatus do'), d));
  const meta = es[0];
  assert.ok(meta.event === 'meta' && meta.data.ref === refOf('t-1') && meta.data.left === 1 && meta.data.signedIn === false);
  assert.deepEqual(names(es).slice(-3), ['terms', 'suggest', 'done']);
  const terms = es.find((e) => e.event === 'terms');
  assert.ok(terms?.event === 'terms');
  assert.deepEqual(terms.data.terms.map((t) => t.text), ['scapula', 'humerus']);
  assert.ok(terms.data.terms.every((t) => t.ids.length > 0));
  const chips = es.find((e) => e.event === 'suggest');
  assert.ok(chips?.event === 'suggest');
  // Origin and insertion are both open: no attachment chip; what's under it, then the quiz.
  assert.deepEqual(chips.data.chips.map((c) => c.label), ['What’s under it?'], 'no Quiz me while the quiz is off');
  await settle();
  assert.deepEqual(names(puts[0].events).slice(-2), ['terms', 'suggest']);
});

test('too many questions in a minute is "busy" with a wait; the daily limit resets at midnight UTC', async () => {
  const burst = deps({gateValue: {device: 1, user: 0, ip: 3, minute: BURST, usd: 0}});
  const r = await handle(post('What does the supraspinatus do?'), burst.d);
  assert.equal(r.status, 429);
  const b = await r.json();
  assert.equal(b.code, 'busy');
  assert.equal(b.retryAfter, BURST_WAIT);
  const daily = deps({gateValue: {device: 0, user: 15, ip: 15, minute: 0, usd: 0}, userOf: async () => 'account-1'});
  const q = await (await handle(post('What does the supraspinatus do?', {origin: SITE, authorization: 'Bearer token-1'}), daily.d)).json();
  assert.equal(q.code, 'quota');
  assert.match(q.resetAt, /T00:00:00\.000Z$/);
});

test('an error event carries the ref the card shows', async () => {
  const {d} = deps({script: ['@cat anatomy\nSupraspinatus ', new Error('502')]});
  const es = await events(await handle(post('What does the supraspinatus do?'), d));
  const err = es.find((e) => e.event === 'error');
  assert.ok(err?.event === 'error' && err.data.ref === refOf('t-1'));
});

test('"which one do you mean?": options, no chips', async () => {
  const {d} = deps({script: ['@cat anatomy\n@choose S1,S2\nWhich one do you mean?\n']});
  const es = await events(await handle(post('supraspinatus or infraspinatus, the one near the top'), d));
  const c = es.find((e) => e.event === 'choose');
  assert.ok(c?.event === 'choose');
  assert.equal(c.data.options.length, 2);
  assert.ok(c.data.options.every((o) => o.ids.length && o.label));
  assert.ok(!es.some((e) => e.event === 'action' || e.event === 'suggest'));
});

test('off-topic with a structure on screen offers chips back to it', async () => {
  const {d} = deps({script: ['@cat offtopic\n']});
  const es = await events(await handle(post('best pre-workout for chest day?', {origin: SITE}, {selected: ['FJ1506']}), d));
  assert.ok(es.some((e) => e.event === 'stop' && e.data.kind === 'offtopic'));
  const s = es.find((e) => e.event === 'suggest');
  assert.ok(s?.event === 'suggest');
  assert.equal(s.data.chips[0].label, 'What does supraspinatus do?');
  assert.ok(!s.data.chips.some((c) => c.label === 'Quiz me'));
});

test('an @reset the student didn’t ask for is dropped and flagged', async () => {
  const {d, rows, settle} = deps({script: ['@cat anatomy\n@reset\nWhich structure do you mean?\n']});
  const es = await events(await handle(post('where does it insert?'), d));
  assert.ok(!es.some((e) => e.event === 'action'));
  await settle();
  assert.ok(rows[0].flags.includes('unasked_reset'));
  const asked = deps({script: ['@cat anatomy\n@reset\nBack to the whole body.\n']});
  assert.ok((await events(await handle(post('start over please'), asked.d))).some((e) => e.event === 'action' && e.data.type === 'reset'));
});

test('a long answer stops at a sentence end past the word cap, keeping that sentence’s citations', async () => {
  // The prompt sets the length (v6: 60–90 words usually); the cap is only a safety net at 170 words, 320 for detail.
  const long = Array.from({length: 30}, (_, i) => `Sentence ${i} has exactly seven words here.`).join(' ');
  const {d, rows, settle} = deps({script: [`@cat anatomy\n@isolate S1\n${long} [P1] More words after that.\n`]});
  const es = await events(await handle(post('What does the supraspinatus do?'), d));
  const words = text(es).trim().split(/\s+/).length;
  assert.ok(words >= 170 && words <= 177, `${words} words`);
  await settle();
  assert.ok(rows[0].flags.includes('trimmed'));
  const detail = deps({script: [`@cat anatomy\n${long}\n`]});
  assert.ok(text(await events(await handle(post('explain the supraspinatus in detail'), detail.d))).split(/\s+/).length > 200);
});


// ---------------------------------------------------------------- signed in, usage events, feedback (first phase)

test('signed in: counted by account (15 a day), the account id never stored, only its hash', async () => {
  const seen: (string | null)[] = [];
  const signedIn = deps({gateValue: {device: 3, user: 4, ip: 0, minute: 0, usd: 0}, userOf: async (t) => (t === 'good-token' ? 'account-1' : null)});
  signedIn.d.gate = async (_d, _i, user) => {
    seen.push(user);
    return {device: 3, user: 4, ip: 0, minute: 0, usd: 0};
  };
  const es = await events(await handle(post('What does the supraspinatus do?', {origin: SITE, authorization: 'Bearer good-token'}), signedIn.d));
  const meta = es[0];
  assert.ok(meta.event === 'meta' && meta.data.signedIn && meta.data.left === 10, '3 signed-out questions on the device do not count against the account');
  assert.match(String(seen[0]), /^[0-9a-f]{32}$/);
  await signedIn.settle();
  const row = signedIn.rows[0];
  assert.ok(row.signed && row.user_key === seen[0]);
  assert.ok(!JSON.stringify(row).includes('account-1'));
  // A bad token is simply signed out.
  const bad = deps({gateValue: {device: 3, user: 0, ip: 0, minute: 0, usd: 0}, userOf: async () => null});
  assert.equal((await (await handle(post('What does the supraspinatus do?', {origin: SITE, authorization: 'Bearer forged'}), bad.d)).json()).code, 'signin');
});

test('every turn is logged with its session, source and what the panel showed', async () => {
  const {d, rows, settle} = deps({script: [LINKED]});
  const req = new Request('https://x.supabase.co/functions/v1/ask', {method: 'POST', headers: {'content-type': 'application/json', origin: SITE},
    body: JSON.stringify({q: 'what does the supraspinatus do', scene: {visible: [], selected: [], isolate: false, peeled: [], pin: null}, history: [], device: 'device-1234', client: 'web/test', session: '00000000-0000-4000-8000-000000000001', source: 'search'})});
  await events(await handle(req, d));
  await settle();
  const r = rows[0];
  assert.equal(r.session, '00000000-0000-4000-8000-000000000001');
  assert.equal(r.source, 'search');
  assert.deepEqual(r.meta.evidence, ['Supraspinatus (right)']);
  assert.ok(Array.isArray(r.meta.chips) && Array.isArray(r.meta.terms));
  assert.match(String(r.answer), /scapula/);
});

test('usage events and feedback are stored through the function, checked and hashed', async () => {
  const stored: {events: unknown[]; feedback: unknown[]} = {events: [], feedback: []};
  const {d, settle} = deps({userOf: async () => 'account-9'});
  d.events = async (rows) => void stored.events.push(...rows);
  d.feedback = async (row) => void stored.feedback.push(row);
  const at = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    handle(new Request(`https://x.supabase.co/functions/v1/ask/${path}`, {method: 'POST', headers: {'content-type': 'text/plain', origin: SITE, ...headers}, body: JSON.stringify(body)}), d);
  const session = '00000000-0000-4000-8000-000000000002';
  const ev = await at('events', {device: 'device-1234', session, client: 'web/test', events: [{kind: 'open', at: Date.now(), data: {source: 'search'}}, {kind: 'close', at: Date.now(), ms: 64000}, {kind: 'nonsense', at: 1}]});
  assert.equal(ev.status, 204);
  const fb = await at('feedback', {device: 'device-1234', session, client: 'web/test', kind: 'answer', turn: '00000000-0000-4000-8000-0000000000aa', rating: -1, text: 'wrong nerve, call me on 9876543210'}, {authorization: 'Bearer t'});
  assert.equal(fb.status, 204);
  assert.equal((await at('feedback', {device: 'device-1234', client: 'web/test', kind: 'limit', rating: 9})).status, 400);
  assert.equal((await at('feedback', {device: 'device-1234', client: 'web/test', kind: 'limit', rating: 5, text: 'Loved it'})).status, 204);
  assert.equal((await handle(new Request('https://x/functions/v1/ask/events', {method: 'POST', headers: {'content-type': 'text/plain', origin: 'https://evil.example'}, body: '{}'}), d)).status, 403);
  await settle();
  assert.equal(stored.events.length, 2, 'unknown kinds are dropped');
  assert.match((stored.events[0] as {device: string}).device, /^[0-9a-f]{32}$/);
  assert.equal((stored.events[1] as {ms: number}).ms, 64000);
  const f = stored.feedback[0] as {text: string; user_key: string; rating: number};
  assert.equal(f.rating, -1);
  assert.match(f.text, /\[number\]/, 'contact details scrubbed');
  assert.match(f.user_key, /^[0-9a-f]{32}$/);
  assert.equal(stored.feedback.length, 2);
});


test('past the limit, commands still work (questions ask to sign in); ping tells the panel what is left', async () => {
  const used = deps({gateValue: {device: 3, user: 0, ip: 0, minute: 0, usd: 0}});
  for (const q of ['quiz me on the supraspinatus', 'zoom out', 'hide the muscles']) {
    const es = await events(await handle(post(q), used.d));
    assert.equal(es[0].event === 'meta' && es[0].data.route, 'fast', q);
    assert.ok(es[0].event === 'meta' && es[0].data.left === 0, 'nothing used, nothing left');
  }
  const question = await handle(post('what does the supraspinatus do?'), used.d);
  assert.equal(question.status, 429);
  assert.equal((await question.json()).code, 'signin');
  // Commands have their own, larger per-minute limit.
  const busy = await handle(post('zoom out'), deps({gateValue: {device: 0, user: 0, ip: 0, minute: 20, usd: 0}}).d);
  assert.equal(busy.status, 429);
  assert.equal((await busy.json()).code, 'busy');
  assert.equal((await events(await handle(post('zoom out'), deps({gateValue: {device: 0, user: 0, ip: 0, minute: 8, usd: 0}}).d)))[0].event, 'meta');
  const fresh = deps({gateValue: {device: 1, user: 0, ip: 0, minute: 0, usd: 0}});
  const quiz = await events(await handle(post('quiz me on the supraspinatus'), fresh.d));
  assert.ok(quiz[0].event === 'meta' && quiz[0].data.left === 2, 'a command counts like a question would not: left stays');
  const ping = async (gateValue: Gate, headers: Record<string, string> = {}) =>
    (await handle(new Request('https://x/ask/ping?device=device-1234', {headers: {origin: SITE, ...headers}}), deps({gateValue, userOf: async (t) => (t === 'tok' ? 'account-1' : null)}).d)).json();
  assert.deepEqual(await ping({device: 3, user: 0, ip: 0, minute: 0, usd: 0}), {on: true, left: 0, signedIn: false});
  assert.deepEqual(await ping({device: 3, user: 4, ip: 0, minute: 0, usd: 0}, {authorization: 'Bearer tok'}), {on: true, left: 11, signedIn: true});
  const other = await (await handle(new Request('https://x/ask/ping?device=device-1234', {headers: {origin: 'https://evil.example'}}), deps().d)).json();
  assert.equal(other.left, null, 'other sites learn nothing');
});

// ---------------------------------------------------------------- security round (11 Dec)

test('the caller’s own X-Forwarded-For can’t pick its IP; the edge network’s header wins', () => {
  const ip = (h: Record<string, string>) => clientIp(new Request('https://x/ask', {headers: h}));
  assert.equal(ip({'x-forwarded-for': '1.1.1.1, 203.0.113.9'}), '203.0.113.9', 'the proxy’s entry, not the forged first one');
  assert.equal(ip({'x-forwarded-for': '1.1.1.1, 203.0.113.9', 'cf-connecting-ip': '198.51.100.7'}), '198.51.100.7');
  assert.equal(ip({}), 'unknown');
});

test('self-harm caught by the model is logged by category only, like the keyword check', async () => {
  const {d, rows, settle} = deps({script: ['@cat selfharm\n']});
  await events(await handle(post('everything feels pointless lately'), d));
  await settle();
  assert.equal(rows[0].category, 'selfharm');
  assert.equal(rows[0].question, '[not stored]');
});

test('a provider billing error is logged with its status', async () => {
  const {d, rows, settle} = deps({script: [Object.assign(new Error('OpenRouter HTTP 402'), {status: 402})]});
  await events(await handle(post('What does the supraspinatus do?'), d));
  await settle();
  assert.equal(rows[0].error, 'provider_down:402');
  resetPause();
});

test('events and feedback are rate limited per IP', async () => {
  const {d} = deps();
  d.events = async () => {};
  const send = () =>
    handle(new Request('https://x/functions/v1/ask/events', {method: 'POST', headers: {'content-type': 'text/plain', origin: SITE, 'cf-connecting-ip': '198.51.100.99'},
      body: JSON.stringify({device: 'device-1234', session: '00000000-0000-4000-8000-000000000003', client: 'web/test', events: [{kind: 'open', at: Date.now()}]})}), d);
  const codes: number[] = [];
  for (let i = 0; i < 45; i++) codes.push((await send()).status);
  assert.equal(codes.filter((c) => c === 204).length, 40);
  assert.equal(codes.at(-1), 429);
});


test('no credit at the provider: Ask switches itself off (database and this worker) and the ping says off', async () => {
  resetPause();
  const paused: string[] = [];
  const first = deps({script: [Object.assign(new Error('OpenRouter HTTP 402'), {status: 402})]});
  first.d.pause = async (why) => void paused.push(why);
  await events(await handle(post('What does the supraspinatus do?'), first.d));
  await first.settle();
  assert.match(paused[0], /^credits/);
  const next = deps();
  const r = await handle(post('What does the deltoid do?'), next.d);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'off');
  assert.equal(next.calls.length, 0, 'no more model calls');
  assert.deepEqual(await (await handle(new Request('https://x/ask/ping', {headers: {origin: SITE}}), next.d)).json(), {on: false, left: null, signedIn: false});
  resetPause();
});

test('the daily spend cap turns the ping off, so the UI hides until midnight', async () => {
  resetPause();
  const capped = deps({gateValue: {device: 0, user: 0, ip: 0, minute: 0, usd: 2}});
  assert.equal((await (await handle(new Request('https://x/ask/ping?device=device-1234', {headers: {origin: SITE}}), capped.d)).json()).on, false);
});

// ---------------------------------------------------------------- v6 (16 Dec): go deeper, the second look

test('the answer’s @next line becomes a "Go deeper" chip first, never text', async () => {
  const {d, rows, settle} = deps({script: ['@cat anatomy\n@isolate S1\nSupraspinatus starts lifting the arm. [P1]\n@next How do the rotator cuff muscles keep the shoulder stable?\n']});
  const es = await events(await handle(post('What does the supraspinatus do?'), d));
  assert.doesNotMatch(text(es), /@next|rotator cuff muscles keep/);
  const sug = es.find((e) => e.event === 'suggest');
  assert.ok(sug && sug.event === 'suggest');
  assert.deepEqual(sug.data.chips[0], {label: 'How do the rotator cuff muscles keep the shoulder stable?', q: 'How do the rotator cuff muscles keep the shoulder stable?', dot: null, deeper: true});
  assert.ok(sug.data.chips.length <= 3);
  await settle();
  assert.ok(!rows[0].flags.includes('bad_action'));
});

test('second look: a part named in another language is found before the answer (no "not in the model")', async () => {
  const asked: string[] = [];
  const {d, rows, calls, settle} = deps({
    lookup: async (q) => {
      asked.push(q);
      return {names: ['vermiform appendix'], usd: 0.0001, ms: 900};
    },
  });
  await events(await handle(post('where is usus buntu'), d));
  assert.deepEqual(asked, ['where is usus buntu']);
  const user = calls[0].req.messages[1].content;
  assert.match(user, /^S1 Appendix · digestive/m);
  assert.doesNotMatch(user, /NOT IN ATLAS/);
  await settle();
  assert.ok(rows[0].flags.includes('lookup:found'));
  assert.deepEqual(rows[0].meta.lookup, ['vermiform appendix']);
  assert.ok(Math.abs((rows[0].usd ?? 0) - 0.0003) < 1e-9, 'the lookup’s cost is in the turn’s');
});

test('second look: a part the atlas really lacks is named in English under NOT IN ATLAS', async () => {
  const {d, rows, calls, settle} = deps({lookup: async () => ({names: ['latissimus dorsi'], usd: null, ms: 800})});
  await events(await handle(post('Dorsal ancho'), d));
  assert.match(calls[0].req.messages[1].content, /^NOT IN ATLAS: latissimus dorsi$/m);
  await settle();
  assert.ok(rows[0].flags.includes('lookup:absent'));
});

test('second look: a misspelled name with another part selected is looked up, not answered about the selected part', async () => {
  const scene = {visible: [], selected: ['FJ1468'], isolate: false, peeled: [], pin: null};
  const hit = deps({lookup: async () => ({names: ['palmaris longus'], usd: null, ms: 800})});
  await events(await handle(post("Palmer's longus", {origin: SITE}, scene), hit.d));
  assert.match(hit.calls[0].req.messages[1].content, /^S1 Palmaris longus/m);
  assert.match(hit.calls[0].req.messages[1].content, /^S2 Clavicular part of deltoid/m, 'the selected part stays in evidence, after the one named');
  assert.match(hit.calls[0].req.messages[1].content, /^SCENE: .*S2 selected/m);
  // Nothing named after all: the part on screen stays, and nothing is called missing.
  const none = deps({lookup: async () => ({names: [], usd: null, ms: 800})});
  await events(await handle(post('embryonic whatsit', {origin: SITE}, scene), none.d));
  assert.match(none.calls[0].req.messages[1].content, /^S1 Clavicular part of deltoid/m);
  assert.doesNotMatch(none.calls[0].req.messages[1].content, /NOT IN ATLAS/);
});

test('second look: only on a miss, and a failed lookup changes nothing', async () => {
  let n = 0;
  const {d} = deps({
    lookup: async () => {
      n++;
      return null;
    },
  });
  await events(await handle(post('What does the supraspinatus do?'), d));
  assert.equal(n, 0, 'the search found it: no second look');
  const failed = deps({lookup: async () => null});
  await events(await handle(post('where is usus buntu'), failed.d));
  await failed.settle();
  assert.ok(failed.rows[0].flags.includes('lookup:failed'));
  assert.match(failed.calls[0].req.messages[1].content, /NOT IN ATLAS: usus buntu/);
});
