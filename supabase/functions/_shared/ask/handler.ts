// The `ask` request handler, written against web standards only (Request, Response, ReadableStream, Web Crypto) so the
// same code runs in the Supabase Edge Runtime (Deno) and in the Node tests. supabase/functions/ask/index.ts wires in
// the real dependencies (database RPCs, the knowledge pack, OpenRouter); the tests pass fakes and recorded streams.
//
// One turn (docs/ask/README.md › How one question is answered):
//   door (origin, input) → safety rules → config → retrieve (memory) → answer cache (plain questions only)
//   → model call started ║ quota + spend checked at the same time → stream: parser → checked events → SSE
//   → after the answer: log, and cache a clean answer.
// No database call happens before the model starts except the cache lookup for a cacheable question, and the config,
// which index.ts keeps in memory for a minute.
import {AskInputError, QUIZ_ENABLED, encodeEvent, parseEvents, parseFeedback, parseRequest, refOf, type AskAction, type AskEvent, type HttpError, type Route, type StopKind} from './contract.ts';
import {backOnTopic, chipsFor, termsIn, withDeeper} from './followups.ts';
import {QUIZ} from './commands.ts';
import {fastPath} from './fast.ts';
import type {Lookup} from './lookup.ts';
import {createPlanner} from './plan.ts';
import {EFFORTS, type Effort, type ModelStream, type Usage} from './model.ts';
import type {Pack} from './pack.ts';
import {buildMessages, PROMPT_VERSION} from './prompt.ts';
import {createParser, STOP_FOR, type Category, type FlagReason, type Item} from './protocol.ts';
import {retrieve} from './retrieve.ts';
import {precheck, REPLIES} from './safety.ts';
import {dailyHash, scrub, stableHash} from './privacy.ts';

/** One row of ask_private.turns, as the ask_log RPC takes it. */
export interface TurnLog {
  id: string;
  device: string;
  ip: string;
  route: Route;
  category: string | null;
  prompt_version: string | null;
  model: string | null;
  question: string;
  structures: string[];
  pins: string[];
  actions: unknown[];
  answer: string | null;
  flags: string[];
  dropped: number;
  tokens_in: number | null;
  tokens_cached: number | null;
  tokens_out: number | null;
  usd: number | null;
  ttft_ms: number | null;
  total_ms: number;
  error: string | null;
  client: string;
  /** A signed-in person: stable HMAC of the account id (never the id itself). */
  user_key: string | null;
  signed: boolean;
  session: string | null;
  source: string | null;
  /** What else the panel showed: evidence names, how found, chips, links, the quiz target, the choice offered. */
  meta: Record<string, unknown>;
}
/** One usage event as ask_private.events stores it. */
export interface EventRow {
  at: string;
  device: string;
  user_key: string | null;
  session: string;
  turn: string | null;
  kind: string;
  ms: number | null;
  data: Record<string, string | number | boolean>;
  client: string;
}
export interface FeedbackRow {
  device: string;
  user_key: string | null;
  session: string | null;
  turn: string | null;
  kind: string;
  rating: number | null;
  text: string | null;
  client: string;
}

/** ask_private.config, as public.ask_config() returns it. */
export interface AskConfig {
  enabled: boolean;
  model: string;
  fallbacks: string[];
  prompt_version: string;
  max_out: number;
  /** Thinking before the answer ('none' = off). Older rows without the column mean off. */
  effort?: Effort;
  anon_per_day: number;
  signed_per_day: number;
  ip_per_day: number;
  daily_usd_cap: number;
}
/** public.ask_gate(): answered questions in the last day for this device and IP, every turn of the device in the last
 * minute, and today's spend in USD. */
export interface Gate {
  /** Signed-out questions answered today on this device. */
  device: number;
  /** Questions answered today by this signed-in person (0 when signed out). */
  user: number;
  ip: number;
  /** Every turn of this device in the last minute: the command burst. */
  minute: number;
  /** The same without commands (route 'fast'): the question burst. Older databases don't send it: minute then. */
  minute_asked?: number;
  usd: number;
}
/** More turns than this in a minute from one device: "One moment", ask again in BURST_WAIT seconds. */
export const BURST = 6;
export const BURST_WAIT = 20;
/** Commands are free and instant, so a student clicking through "hide", "hide", "hide" isn't a burst until this many. */
export const COMMAND_BURST = 20;

export interface Deps {
  /** Exact origins allowed to call, e.g. https://anatomygo.in and the local dev server. */
  origins: string[];
  /** Secret for the daily device/IP hashes (ASK_HASH_SECRET). */
  hashSecret: string;
  /** Lets the score-sheet runner call without a browser Origin (header x-ask-eval). Empty disables it. */
  evalToken: string;
  config: () => Promise<AskConfig>;
  pack: () => Promise<Pack>;
  gate: (device: string, ip: string, user: string | null) => Promise<Gate>;
  /** The account id behind a user's access token (Supabase Auth), or null; absent means everyone is signed out. */
  userOf?: (token: string) => Promise<string | null>;
  events?: (rows: EventRow[]) => Promise<void>;
  /** Switches Ask off in the database (ask_pause): the provider refused for account reasons (credit, key). */
  pause?: (reason: string) => Promise<void>;
  feedback?: (row: FeedbackRow) => Promise<void>;
  cacheGet: (key: string) => Promise<unknown>;
  cachePut: (key: string, events: AskEvent[]) => Promise<void>;
  model: ModelStream;
  log: (row: TurnLog) => Promise<void>;
  /** The second look (lookup.ts): English names for a question the atlas search found nothing in. Absent = no second look. */
  lookup?: (q: string) => Promise<Lookup | null>;
  /** EdgeRuntime.waitUntil in production: finish work after the response without delaying the student. */
  waitUntil: (p: Promise<unknown>) => void;
  now?: () => number;
  turnId?: () => string;
  /** The whole model answer must finish within this (default 45 s, thinking included); the edge limit is 150 s. */
  timeoutMs?: number;
}

/** The caller's address. A client can write its own X-Forwarded-For, so the edge network's own headers come first
 * (Supabase runs behind Cloudflare), then the last X-Forwarded-For entry (the one the proxy added), never the first. */
export function clientIp(req: Request): string {
  const direct = req.headers.get('cf-connecting-ip') ?? req.headers.get('x-real-ip');
  if (direct?.trim()) return direct.trim();
  const xff = req.headers.get('x-forwarded-for');
  return xff?.split(',').map((x) => x.trim()).filter(Boolean).at(-1) ?? 'unknown';
}

/** Provider statuses that mean the account, not the request, is the problem: no answer will work until it's fixed. */
const ACCOUNT_DOWN = new Set([401, 402, 403]);
/** This worker stops calling the provider straight away after such a refusal; the database switch (ask_pause) tells
 * every other worker within a minute (the config is cached that long). */
let accountDownUntil = 0;
/** For the tests: forget a self-pause. */
export function resetPause() {
  accountDownUntil = 0;
}

/** Per worker, per IP: events and feedback write rows with no model behind them, so a script must not be able to fill
 * the tables. Generous for a person (a panel sends a batch every 15 s). */
const SIDE_LIMIT = {events: 40, feedback: 12};
const sideHits = new Map<string, {n: number; at: number}>();
function sideAllowed(kind: 'events' | 'feedback', ip: string, now: number): boolean {
  const key = `${kind}|${ip}`;
  const h = sideHits.get(key);
  if (!h || now - h.at > 60_000) {
    sideHits.set(key, {n: 1, at: now});
    if (sideHits.size > 5000) sideHits.delete(sideHits.keys().next().value!);
    return true;
  }
  h.n++;
  return h.n <= SIDE_LIMIT[kind];
}

const json = (status: number, body: HttpError, headers: Headers) => {
  headers.set('content-type', 'application/json');
  headers.set('cache-control', 'no-store');
  return new Response(JSON.stringify(body), {status, headers});
};

function cors(origin: string | null, deps: Deps): Headers {
  const h = new Headers({vary: 'Origin'});
  if (origin && deps.origins.includes(origin)) {
    h.set('access-control-allow-origin', origin);
    h.set('access-control-allow-methods', 'GET, POST, OPTIONS');
    h.set('access-control-allow-headers', 'content-type, apikey, authorization, x-client-info');
    h.set('access-control-max-age', '86400');
  }
  return h;
}

function sseHeaders(headers: Headers) {
  headers.set('content-type', 'text/event-stream; charset=utf-8');
  headers.set('cache-control', 'no-store');
  headers.set('x-accel-buffering', 'no');
  return headers;
}
/** A finished answer as an SSE body: fixed replies and cache replays. */
const sseOf = (events: AskEvent[], headers: Headers) => new Response(events.map(encodeEvent).join(''), {status: 200, headers: sseHeaders(headers)});

/** Flags that mean the parser removed something the model wrote. */
/** "@reset" only when the student asked for it: the model otherwise likes to reset when it found nothing. */
/** Answers are captions: past this many words the stream stops at the next sentence end (more when detail is asked). */
/** Safety caps only: the prompt sets the length (short for a plain fact, 60–90 words usually, more when asked). An
 * answer that runs past the cap stops at the end of a sentence. */
const WORDS_MAX = 170;
const WORDS_DETAIL = 320;
const ASKS_DETAIL = /\b(detail|detailed|in depth|deeper|everything|elaborate|tell me more|explain|describe|compare|difference|differences|differentiate|versus|vs|how does|how do|why|process|mechanism|pathway|steps|list|all the|clinical)\b/i;
const ASKS_RESET = /\b(reset|start (over|again)|whole body|full body|zoom out|everything|from the start|all back|back to (the )?(model|start|normal|beginning))\b/i;
const REMOVED: FlagReason[] = ['bad_action', 'unknown_handle', 'too_many_actions', 'bad_citation', 'link_removed', 'markdown_removed'];
/** Only answers to these categories are cached; everything else gets a fresh answer or a fixed reply. */
const CACHEABLE: Category[] = ['anatomy', 'physiology', 'study'];
const REPLAYABLE = new Set(['action', 'text', 'cite', 'choose', 'terms', 'suggest']);
/** Midnight UTC after `t`: when the daily device hash, and so the daily count, starts again. */
const nextMidnight = (t: number) => new Date(Math.floor(t / 86_400_000 + 1) * 86_400_000).toISOString();

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const now = deps.now ?? Date.now;
  const started = now();
  const origin = req.headers.get('origin');
  const headers = cors(origin, deps);
  const path = new URL(req.url).pathname;

  if (req.method === 'OPTIONS') return new Response(null, {status: origin && deps.origins.includes(origin) ? 204 : 403, headers});
  // Sent when the page can offer Ask (and again when the panel opens): sets up TLS, wakes a worker (loading the pack)
  // before the first question, and says whether Ask is on, so a switched-off tutor shows as paused, not broken.
  if (req.method === 'GET' && path.endsWith('/ping')) {
    deps.waitUntil(deps.pack().catch(() => null));
    const cfg = await deps.config().catch(() => null);
    let on = !!cfg && cfg.enabled && !!cfg.model && (deps.now ?? Date.now)() >= accountDownUntil;
    // With ?device=…: today's questions left for this device (or this signed-in person), so the panel opens already
    // knowing it has to ask the student to sign in. Only for our own pages.
    let left: number | null = null;
    let signedIn = false;
    const dev = new URL(req.url).searchParams.get('device');
    if (on && cfg && origin && deps.origins.includes(origin)) {
      const ok = !!dev && /^[A-Za-z0-9-]{8,64}$/.test(dev);
      const tok = req.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
      const uid = ok && tok && deps.userOf ? await deps.userOf(tok).catch(() => null) : null;
      const [d, ip, user] = await Promise.all([dailyHash(deps.hashSecret, ok ? dev! : 'ping'), dailyHash(deps.hashSecret, clientIp(req)), uid ? stableHash(deps.hashSecret, uid) : Promise.resolve(null)]);
      const g = await deps.gate(d, ip, user).catch(() => null);
      // Today's spend cap reached: Ask is off for everyone until midnight UTC, so the UI hides rather than fail.
      if (g && g.usd >= cfg.daily_usd_cap) on = false;
      if (g && on && ok) {
        signedIn = !!user;
        left = user ? Math.max(0, cfg.signed_per_day - g.user) : Math.max(0, cfg.anon_per_day - g.device);
      }
    }
    headers.set('cache-control', 'no-store');
    headers.set('content-type', 'application/json');
    return new Response(JSON.stringify({on, left, signedIn}), {status: 200, headers});
  }
  if (req.method !== 'POST') return json(405, {code: 'method', message: 'Use POST.'}, headers);

  const evalCall = !!deps.evalToken && req.headers.get('x-ask-eval') === deps.evalToken;
  if (!evalCall && (!origin || !deps.origins.includes(origin))) return json(403, {code: 'origin', message: 'Ask from anatomygo.in.'}, headers);
  if (!req.headers.get('content-type')?.startsWith('application/json') && !req.headers.get('content-type')?.startsWith('text/plain')) return json(415, {code: 'content_type', message: 'Send JSON.'}, headers);

  // The signed-in person, if any: checked with Supabase Auth while everything else starts (never trusted from the body).
  const token = req.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;
  const userP: Promise<string | null> = token && deps.userOf ? deps.userOf(token).then((id) => (id ? stableHash(deps.hashSecret, id) : null), () => null) : Promise.resolve(null);

  // Usage events and feedback from the panel (sendBeacon posts text/plain): no model, no quota.
  if (path.endsWith('/events') || path.endsWith('/feedback')) {
    if (!sideAllowed(path.endsWith('/events') ? 'events' : 'feedback', clientIp(req), (deps.now ?? Date.now)()))
      return json(429, {code: 'busy', message: 'Too many at once. Try again in a minute.', retryAfter: 60}, headers);
    try {
      const raw = await req.text();
      if (path.endsWith('/events')) {
        const e = parseEvents(raw);
        const [device, user] = await Promise.all([dailyHash(deps.hashSecret, e.device), userP]);
        const rows: EventRow[] = e.events.map((x) => ({at: new Date(x.at).toISOString(), device, user_key: user, session: e.session, turn: x.turn ?? null, kind: x.kind, ms: x.ms ?? null, data: x.data ?? {}, client: e.client}));
        if (rows.length && deps.events) deps.waitUntil(deps.events(rows).catch((err) => console.error('ask events', err instanceof Error ? err.message : err)));
      } else {
        const f = parseFeedback(raw);
        const [device, user] = await Promise.all([dailyHash(deps.hashSecret, f.device), userP]);
        if (deps.feedback) await deps.feedback({device, user_key: user, session: f.session ?? null, turn: f.turn ?? null, kind: f.kind, rating: f.rating ?? null, text: f.text ? scrub(f.text) : null, client: f.client});
      }
      return new Response(null, {status: 204, headers});
    } catch (e) {
      if (e instanceof AskInputError) return json(400, {code: e.code, message: e.message}, headers);
      console.error('ask feedback/events', e instanceof Error ? e.message : e);
      return json(503, {code: 'unavailable', message: 'Couldn’t save that. Try again in a minute.'}, headers);
    }
  }

  let input;
  try {
    input = parseRequest(await req.text());
  } catch (e) {
    if (e instanceof AskInputError) return json(e.code === 'too_large' ? 413 : 400, {code: e.code, message: e.message}, headers);
    throw e;
  }

  const turn = (deps.turnId ?? (() => crypto.randomUUID()))();
  const ref = refOf(turn);
  const ip = clientIp(req);
  const [device, ipHash] = await Promise.all([dailyHash(deps.hashSecret, input.device), dailyHash(deps.hashSecret, ip)]);
  const base: Omit<TurnLog, 'route' | 'total_ms'> = {
    id: turn, device, ip: ipHash, category: null, prompt_version: null, model: null, question: scrub(input.q), structures: [], pins: [], actions: [], answer: null,
    flags: [], dropped: 0, tokens_in: null, tokens_cached: null, tokens_out: null, usd: null, ttft_ms: null, error: null, client: evalCall ? `eval/${input.client}`.slice(0, 40) : input.client,
    user_key: null, signed: false, session: input.session ?? null, source: input.source ?? null, meta: {},
  };
  // The log waits for the user check (it ran in parallel); a turn is never logged before its answer anyway.
  const log0 = (row: TurnLog) =>
    userP.then((user) => deps.log({...row, user_key: user, signed: !!user}));
  const elapsed = () => now() - started;
  const log = (row: Partial<TurnLog> & Pick<TurnLog, 'route'>) => deps.waitUntil(log0({...base, total_ms: elapsed(), ...row}));
  const fixed = (kind: StopKind, extra: Partial<TurnLog> = {}) => {
    const reply = REPLIES[kind];
    // Self-harm questions are logged by category only: the words are not stored.
    log({route: 'stop', category: kind, answer: reply.text, ...(kind === 'selfharm' ? {question: '[not stored]'} : {}), ...extra});
    return sseOf(
      [
        {event: 'meta', data: {turn, ref, route: 'stop', prompt: null, model: null, left: null, signedIn: false}},
        {event: 'stop', data: {kind, text: reply.text, offer: reply.offer}},
        {event: 'done', data: {ms: elapsed(), ttft: null, in: null, out: null, usd: null}},
      ],
      headers,
    );
  };

  const pre = precheck(input.q);
  base.flags = pre.flags;
  if (pre.stop) return fixed(pre.stop);

  let cfg: AskConfig, pack: Pack;
  try {
    [cfg, pack] = await Promise.all([deps.config(), deps.pack()]);
  } catch (e) {
    log({route: 'error', error: `setup: ${e instanceof Error ? e.message : e}`.slice(0, 200)});
    return json(503, {code: 'unavailable', message: 'The tutor is unavailable right now. Try again in a minute.', ref}, headers);
  }
  // Switched off in the dashboard, or paused by itself after the provider refused the account: no model call.
  if ((!cfg.enabled && !evalCall) || !cfg.model || (!evalCall && now() < accountDownUntil)) return json(503, {code: 'off', message: 'The tutor is switched off.'}, headers);
  if (cfg.prompt_version !== PROMPT_VERSION) base.flags = [...base.flags, `prompt_version_mismatch:${cfg.prompt_version}`];
  base.prompt_version = PROMPT_VERSION;

  let found = retrieve(pack, input);
  const noteEvidence = () => {
    base.structures = found.evidence.structures.map((s) => s.id);
    base.pins = found.evidence.pins.map((p) => p.id);
    base.meta = {...base.meta, via: found.via, evidence: found.evidence.structures.map((s) => s.label), ...(found.absent.length ? {absent: found.absent} : {}), ...(found.side ? {side: found.side} : {})};
  };
  noteEvidence();
  // A gap in the atlas only when the question named nothing we have; otherwise the leftovers are ordinary words.
  if (found.absent.length) base.flags = [...base.flags, ...found.absent.slice(0, 5).map((m) => `missing:${m}`)];

  // Quota and spend: started now, awaited only after the model call has started (or a cache hit is found).
  const gate = userP.then((user) => deps.gate(device, ipHash, user)).then(
    (g) => g,
    () => null,
  );
  const verdict = (g: Gate | null): Response | null => {
    // A failed check closes the door: a broken database must not mean an unmetered model.
    if (!g) return json(503, {code: 'unavailable', message: 'The tutor is unavailable right now. Try again in a minute.', ref}, headers);
    if (g.usd >= cfg.daily_usd_cap) return fixed('overbudget', {category: null});
    return limitStop(g);
  };
  /** The daily limits and the question burst limit (commands have their own, above). */
  const limitStop = (g: Gate): Response | null => {
    if (!evalCall && signed && g.user >= cfg.signed_per_day) {
      log({route: 'quota', flags: [...base.flags, 'limit:signed']});
      return json(429, {code: 'quota', message: 'You’ve used today’s questions. They come back at midnight; the model, pins, peel and search keep working.', resetAt: nextMidnight(started)}, headers);
    }
    // Signed out: no number is given, only the way to more.
    if (!evalCall && !signed && g.device >= cfg.anon_per_day) {
      log({route: 'quota', flags: [...base.flags, 'limit:signin']});
      return json(429, {code: 'signin', message: 'Sign in to keep asking. It’s free.'}, headers);
    }
    if (!evalCall && g.ip >= cfg.ip_per_day) {
      log({route: 'quota', flags: [...base.flags, 'limit:ip']});
      return json(429, {code: 'quota', message: 'You’ve used today’s questions. They come back at midnight; the model, pins, peel and search keep working.', resetAt: nextMidnight(started)}, headers);
    }
    if (!evalCall && (g.minute_asked ?? g.minute) >= BURST) {
      log({route: 'quota', flags: [...base.flags, 'burst']});
      return json(429, {code: 'busy', message: `Lots of questions in a short time. You can ask again in ${BURST_WAIT} s.`, retryAfter: BURST_WAIT}, headers);
    }
    return null;
  };
  /** Questions left today after this one, once the gate has answered. */
  const leftAfter = (g: Gate | null, uses = 1) => (evalCall || !g ? null : signed ? Math.max(0, cfg.signed_per_day - g.user - uses) : Math.max(0, cfg.anon_per_day - g.device - uses));

  // Known before the verdict: the gate waited for the user check.
  let signed = false;
  void userP.then((u) => {
    signed = !!u;
  });

  // Commands ("hide", "add organs", "zoom out", "put it back"): answered here, free, no model. They aren't questions:
  // they don't count towards the daily limit (ask_gate counts only model and cache answers) and they still work once
  // it is used up. Only a generous per-minute limit applies, against scripts.
  const fast = fastPath(input, found, pack);
  if (fast) {
    const g = await gate;
    signed = !!(await userP);
    if (!g) return json(503, {code: 'unavailable', message: 'The tutor is unavailable right now. Try again in a minute.', ref}, headers);
    if (!evalCall && g.minute >= COMMAND_BURST) {
      log({route: 'quota', flags: [...base.flags, 'burst']});
      return json(429, {code: 'busy', message: `Lots of commands in a short time. Try again in ${BURST_WAIT} s.`, retryAfter: BURST_WAIT}, headers);
    }
    log({route: 'fast', category: 'anatomy', answer: fast.text, actions: fast.actions, flags: [...base.flags, `fast:${fast.kind}`]});
    return sseOf(
      [
        {event: 'meta', data: {turn, ref, route: 'fast', prompt: PROMPT_VERSION, model: null, left: leftAfter(g, 0), signedIn: signed}},
        ...fast.actions.map((a): AskEvent => ({event: 'action', data: a})),
        {event: 'text', data: {p: 0, delta: fast.text}},
        {event: 'done', data: {ms: elapsed(), ttft: null, in: null, out: null, usd: 0}},
      ],
      headers,
    );
  }
  // The second look (lookup.ts): the question named something the search didn't find, perhaps in another language or
  // abbreviated. Its English names are searched again before the answer, so the model gets the right structures and
  // NOT IN ATLAS lists only what the atlas really lacks.
  let lookupUsd = 0;
  if ((found.absent.length || found.unsure.length) && deps.lookup) {
    // Past a limit, no second look either: the answer to come is the limit's.
    const g0 = await gate;
    signed = !!(await userP);
    const early = verdict(g0);
    if (early) return early;
    const got = await deps.lookup(input.q).catch(() => null);
    lookupUsd = got?.usd ?? 0;
    if (!got) base.flags = [...base.flags, 'lookup:failed'];
    else if (!got.names.length) {
      // The question names no other part: it is about the one on screen after all.
      base.flags = [...base.flags, 'lookup:none'];
      found = {...found, unsure: []};
    }
    else {
      const again = retrieve(pack, {q: `${input.q} (${got.names.join('; ')})`, scene: input.scene, history: input.history, keepScene: found.unsure.length > 0});
      const hit = again.via === 'question' && again.evidence.structures.length > 0;
      // Each English name the atlas has no structure for goes under NOT IN ATLAS ("latissimus dorsi"), even when another
      // was found, so the answer never talks as if the missing one were on screen.
      const lacking = got.names.filter((n) => retrieve(pack, {q: n, scene: {...input.scene, selected: [], pin: null}, history: []}).via !== 'question');
      // A name the part on screen already answers to ("psoas muscle" for psoas major) isn't missing.
      const labels = found.evidence.structures.map((s) => s.label.toLowerCase());
      const unseen = got.names.filter((n) => !labels.some((l) => n.split(' ').every((w) => w === 'muscle' || w === 'bone' || l.includes(w))));
      found = hit ? {...again, intent: null, absent: lacking} : {...found, absent: unseen, unsure: []};
      base.flags = [...base.flags, hit ? 'lookup:found' : 'lookup:absent'];
      base.meta = {...base.meta, lookup: got.names, lookup_ms: got.ms};
      noteEvidence();
    }
  }
  const key = found.intent ? `${PROMPT_VERSION}|${found.intent}` : null;
  if (key) {
    const hit = await deps.cacheGet(key).catch(() => null);
    const events = Array.isArray(hit) ? (hit as AskEvent[]).filter((e) => e && REPLAYABLE.has(e.event)) : [];
    if (events.length) {
      const g = await gate;
      signed = !!(await userP);
      const stop = verdict(g);
      if (stop) return stop;
      const answer = events.flatMap((e) => (e.event === 'text' ? [e.data.delta] : [])).join('');
      log({route: 'cache', category: 'anatomy', answer: answer.slice(0, 6000), actions: events.flatMap((e) => (e.event === 'action' ? [e.data] : []))});
      return sseOf([{event: 'meta', data: {turn, ref, route: 'cache', prompt: PROMPT_VERSION, model: null, left: leftAfter(g), signedIn: signed}}, ...events, {event: 'done', data: {ms: elapsed(), ttft: null, in: null, out: null, usd: 0}}], headers);
    }
  }

  // Start the model now; the gate answer (a few ms next to the database) lands long before its first word.
  const abort = new AbortController();
  const upstream = deps.model({model: cfg.model, fallbacks: cfg.fallbacks, messages: buildMessages(input, found), maxTokens: cfg.max_out, effort: EFFORTS.includes(cfg.effort as Effort) ? (cfg.effort as Effort) : 'none'}, abort.signal)[Symbol.asyncIterator]();
  const first = upstream.next();
  first.catch(() => {}); // handled in the stream; never an unhandled rejection if we stop before reading it
  const g = await gate;
  signed = !!(await userP);
  const stop = verdict(g);
  if (stop) {
    abort.abort();
    return stop;
  }

  const enc = new TextEncoder();
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: AskEvent) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(encodeEvent(e)));
        } catch {
          closed = true;
        }
      };
      send({event: 'meta', data: {turn, ref, route: 'llm', prompt: PROMPT_VERSION, model: cfg.model, left: leftAfter(g), signedIn: signed}});
      const parser = createParser(found.evidence);
      const plan = createPlanner(input.scene, pack, found.evidence.structures);
      const replay: AskEvent[] = [];
      const actions: AskAction[] = [];
      const cited = new Set<string>();
      const flags: string[] = [];
      let answer = '';
      let chose = false;
      let deeper: string | null = null;
      const shown: Record<string, unknown> = {};
      let trimmed = false;
      let trimPending = false;
      const wordCap = ASKS_DETAIL.test(input.q) ? WORDS_DETAIL : WORDS_MAX;
      let lastP = 0;
      let category: Category | null = null;
      let stopped: StopKind | null = null;
      let ttft: number | null = null;
      let usage: Usage | null = null;
      let served = cfg.model;
      let error: string | null = null;
      let timedOut = false;
      let providerStatus: number | null = null;
      const timer = setTimeout(() => {
        timedOut = true;
        abort.abort();
      }, deps.timeoutMs ?? 45_000);

      const stopWith = (kind: StopKind) => {
        stopped = kind;
        abort.abort();
        send({event: 'stop', data: {kind, text: REPLIES[kind].text, offer: REPLIES[kind].offer}});
        // Off-topic while a structure is on screen: chips that lead back to it.
        if (kind === 'offtopic' && (input.scene.selected.length || input.scene.pin)) {
          const chips = backOnTopic(pack, retrieve(pack, {q: 'what is it', scene: input.scene, history: []}).evidence);
          if (chips.length) send({event: 'suggest', data: {chips}});
        }
      };
      /** Sends what the parser let through; true once the turn has been stopped. */
      const take = (items: Item[]) => {
        for (const it of items) {
          if (stopped) return true;
          if (it.kind === 'cat') {
            category = it.value;
            const kind = STOP_FOR[it.value];
            if (kind) stopWith(kind);
          } else if (it.kind === 'action') {
            if (it.action.type === 'reset' && !ASKS_RESET.test(input.q)) {
              flags.push('unasked_reset');
              continue;
            }
            const planned = plan(it.action);
            flags.push(...planned.flags);
            for (const a of planned.actions) {
              actions.push(a);
              const e: AskEvent = {event: 'action', data: a};
              replay.push(e);
              send(e);
            }
          } else if (it.kind === 'text') {
            // Long enough and a sentence ended (its citations already in): stop before the next sentence starts.
            if (trimPending && it.delta.trim()) {
              trimmed = true;
              abort.abort();
              return true;
            }
            answer += (answer && it.p !== lastP ? '\n\n' : '') + it.delta;
            lastP = it.p;
            const e: AskEvent = {event: 'text', data: {p: it.p, delta: it.delta}};
            replay.push(e);
            send(e);
            if (answer.split(/\s+/).length >= wordCap && /[.!?]["”’)]?\s*$/.test(answer)) trimPending = true;
          } else if (it.kind === 'choose') {
            chose = true;
            shown.choose = it.options.map((o) => o.label);
            const e: AskEvent = {event: 'choose', data: {options: it.options.map((o) => ({label: o.label, ids: o.parts, system: o.system}))}};
            replay.push(e);
            send(e);
          } else if (it.kind === 'next') {
            // No quiz to offer yet: "Would you like a quiz on…?" led to a lecture (25 Dec log).
            if (!QUIZ_ENABLED && QUIZ.test(it.q)) flags.push('quiz_offer');
            else deeper ??= it.q;
          } else if (it.kind === 'cite') {
            cited.add(it.pin);
            const e: AskEvent = {event: 'cite', data: {p: it.p, pin: it.pin, mesh: it.mesh, label: it.label}};
            replay.push(e);
            send(e);
          } else {
            flags.push(it.reason);
            // A dose in the prose: the whole answer is replaced by the medical reply.
            if (it.reason === 'dosing') stopWith('medical');
          }
        }
        return !!stopped;
      };

      try {
        let step = await first;
        while (!step.done) {
          const c = step.value;
          if (c.model) served = c.model;
          if (c.usage) usage = c.usage;
          if (c.text) {
            ttft ??= elapsed();
            if (take(parser.push(c.text))) break;
          }
          if (closed) {
            abort.abort();
            break;
          }
          step = await upstream.next();
        }
        if (!stopped && !closed && !trimmed) take(parser.end());
        if (trimmed) flags.push('trimmed');
      } catch (e) {
        if (!stopped && !closed) error = timedOut ? 'timeout' : 'provider_down';
        // 402 (credits), 401/403 (key), 429 (rate): an account problem, not an outage; the log keeps the status.
        if (e && typeof e === 'object' && 'status' in e && typeof (e as {status: unknown}).status === 'number') providerStatus = (e as {status: number}).status;
        // No credit or a bad key: every later answer would fail too. Stop here, and switch Ask off for everyone.
        if (providerStatus && ACCOUNT_DOWN.has(providerStatus) && !stopped && !closed) {
          accountDownUntil = now() + 10 * 60_000;
          const why = `${providerStatus === 402 ? 'credits' : 'provider key'}: model provider HTTP ${providerStatus}`;
          console.error('ask paused', why);
          if (deps.pause) deps.waitUntil(deps.pause(why).catch((err) => console.error('ask_pause', err instanceof Error ? err.message : err)));
        }
        if (!stopped && !closed) console.error('ask model', e instanceof Error ? e.message : e);
      } finally {
        clearTimeout(timer);
      }
      if (!stopped && !error && !closed && !answer.trim() && !actions.length && !chose) error = 'invalid_output';
      if (!stopped && !error && !closed && chose && actions.length) flags.push('choose_with_actions');
      if (!stopped && !error && !closed && !chose) {
        // Underlined names and follow-up chips, from the finished answer; replayed from the cache with it.
        const terms = termsIn(pack, answer, found.evidence, actions);
        const followups: AskEvent[] = [];
        if (terms.length) followups.push({event: 'terms', data: {terms}});
        const chips = withDeeper(deeper as string | null, chipsFor(pack, found, actions, terms, answer));
        if (chips.length) followups.push({event: 'suggest', data: {chips}});
        if (terms.length) shown.terms = terms.map((t) => t.label);
        if (chips.length) shown.chips = chips.map((c) => c.label);
        for (const e of followups) {
          replay.push(e);
          send(e);
        }
      }
      if (error) send({event: 'error', data: {code: error as 'timeout' | 'provider_down' | 'invalid_output', keepScene: true, ref}});
      send({event: 'done', data: {ms: elapsed(), ttft, in: usage?.in ?? null, out: usage?.out ?? null, usd: usage?.usd ?? null}});
      if (!closed) controller.close();

      // Set inside take(): TypeScript can't see that, so read them back with their declared types.
      const stoppedAs = stopped as StopKind | null;
      const route: Route = stoppedAs ? 'stop' : error ? 'error' : 'llm';
      const allFlags = [...base.flags, ...flags];
      log({
        route,
        category: stoppedAs ?? category,
        model: served,
        answer: stoppedAs ? REPLIES[stoppedAs].text : answer.replace(/ +\n/g, '\n').trim().slice(0, 6000) || null,
        // Self-harm is stored by category only, whether the keyword check or the model caught it.
        ...(stoppedAs === 'selfharm' ? {question: '[not stored]'} : {}),
        actions,
        pins: [...cited],
        flags: allFlags.slice(0, 30),
        dropped: flags.filter((f) => (REMOVED as string[]).includes(f)).length,
        tokens_in: usage?.in ?? null,
        tokens_cached: usage?.cached ?? null,
        tokens_out: usage?.out ?? null,
        usd: usage?.usd != null || lookupUsd ? (usage?.usd ?? 0) + lookupUsd : null,
        ttft_ms: ttft,
        error: closed && route === 'llm' ? 'client_closed' : error && providerStatus ? `${error}:${providerStatus}` : error,
        meta: {...base.meta, ...shown},
      });
      // Cache only a clean, complete, cited answer to a plain question.
      const cat = category as Category | null;
      if (key && route === 'llm' && !closed && cat && CACHEABLE.includes(cat) && cited.size > 0 && !flags.some((f) => f !== 'uncited'))
        deps.waitUntil(deps.cachePut(key, replay).catch(() => {}));
    },
    cancel() {
      // The student closed the panel or asked again: stop paying for words nobody reads.
      closed = true;
      abort.abort();
    },
  });
  return new Response(body, {status: 200, headers: sseHeaders(headers)});
}
