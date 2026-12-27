// Ask AnatomyGo: the wire contract between the browser (and later the Android app) and the `ask` edge function.
// One file, no runtime dependencies, so the site (Vite), the edge function (Deno) and the tests (Node) all import the
// same definitions. docs/ask/README.md explains the design; change this file and the docs together.

/** Hard limits. The function rejects a request over any of them before doing any work. */
export const LIMITS = {
  question: 500, // characters
  history: 4, // earlier turns sent back for context
  historyQuestion: 500,
  historyAnswer: 300, // the browser trims earlier answers to this
  selected: 400, // a whole selected structure: the heart is 83 meshes
  visible: 15, // every system at once
  peeled: 200,
  device: 64,
  client: 40,
  actionsPerAnswer: 6,
  structures: 4, // evidence handles S1…S4 (the rotator cuff is four muscles)
  pins: 12, // evidence handles P1…P12
  body: 16_000, // bytes of JSON
} as const;

/** The scene systems, as app/anatomy.ts names them. */
export const SYSTEM_IDS = ['skeletal', 'muscular', 'arterial', 'venous', 'nervous', 'digestive', 'respiratory', 'urinary', 'reproductive', 'lymphatic', 'endocrine', 'integumentary', 'connective', 'sensory', 'cardiac'] as const;
export type SystemId = (typeof SYSTEM_IDS)[number];

export const PIN_KINDS = ['origin', 'insertion', 'landmark', 'all'] as const;
export type PinKind = (typeof PIN_KINDS)[number];

/** Atlas mesh and landmark identifiers: the same pattern pg_landmarks enforces. Existence is checked against the
 * knowledge pack, not here. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

// ---------------------------------------------------------------- request

/** What the student is looking at when they ask. A subset of SceneState plus the scalpel and pin state. */
export interface AskScene {
  visible: SystemId[];
  selected: string[];
  isolate: boolean;
  peeled: string[];
  pin: string | null;
}
export interface AskTurn {
  q: string;
  a: string;
}
/** Where a question came from in the panel, for the log. */
export const SOURCES = ['search', 'card', 'card_chip', 'composer', 'chip', 'starter', 'choose', 'retry', 'reconnect', 'early', 'term', 'intro', 'intro_chip', 'cli', 'other'] as const;
export type AskSource = (typeof SOURCES)[number];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AskRequest {
  q: string;
  scene: AskScene;
  history: AskTurn[];
  /** A random ID the browser keeps in localStorage. The function stores only a daily-rotating hash of it. */
  device: string;
  /** Build identifier, e.g. "web/2026.12.10", for telling old clients apart in the logs. */
  client: string;
  /** The panel session (one per opening), joining turns to usage events. */
  session?: string;
  source?: AskSource;
}

export type InputErrorCode = 'bad_json' | 'too_large' | 'bad_question' | 'bad_scene' | 'bad_history' | 'bad_device';
export class AskInputError extends Error {
  constructor(public code: InputErrorCode, message: string) {
    super(message);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const idList = (v: unknown, max: number) => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && ID_PATTERN.test(x)) && new Set(v).size === v.length;
// Control characters other than tab and newline never belong in a question.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Checks and normalises a request body. Throws AskInputError; never returns a partly valid request. */
export function parseRequest(raw: string): AskRequest {
  if (raw.length > LIMITS.body) throw new AskInputError('too_large', 'Request is too large.');
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new AskInputError('bad_json', 'Send JSON.');
  }
  if (!isObject(body)) throw new AskInputError('bad_json', 'Send a JSON object.');
  const q = typeof body.q === 'string' ? body.q.normalize('NFC').trim() : '';
  if (!q || q.length > LIMITS.question || CONTROL.test(q)) throw new AskInputError('bad_question', `Ask a question of 1–${LIMITS.question} characters.`);

  const s = body.scene;
  if (
    !isObject(s) ||
    !Array.isArray(s.visible) ||
    s.visible.length > LIMITS.visible ||
    !s.visible.every((x) => (SYSTEM_IDS as readonly unknown[]).includes(x)) ||
    !idList(s.selected, LIMITS.selected) ||
    typeof s.isolate !== 'boolean' ||
    !idList(s.peeled, LIMITS.peeled) ||
    !(s.pin === null || (typeof s.pin === 'string' && ID_PATTERN.test(s.pin)))
  )
    throw new AskInputError('bad_scene', 'The scene description is not valid. Reload the page and try again.');

  const h = body.history ?? [];
  if (
    !Array.isArray(h) ||
    h.length > LIMITS.history ||
    !h.every((t) => isObject(t) && typeof t.q === 'string' && t.q.length <= LIMITS.historyQuestion && typeof t.a === 'string' && t.a.length <= LIMITS.historyAnswer && !CONTROL.test(t.q) && !CONTROL.test(t.a))
  )
    throw new AskInputError('bad_history', 'The conversation history is not valid.');

  const device = body.device;
  if (typeof device !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(device)) throw new AskInputError('bad_device', 'Missing device identifier.');
  const client = typeof body.client === 'string' && /^[a-z]+\/[0-9A-Za-z.\-]{1,30}$/.test(body.client) ? body.client : 'unknown';

  return {
    q,
    scene: {visible: [...(s.visible as SystemId[])], selected: [...(s.selected as string[])], isolate: s.isolate as boolean, peeled: [...(s.peeled as string[])], pin: (s.pin as string | null) ?? null},
    history: (h as AskTurn[]).map((t) => ({q: t.q, a: t.a})),
    device,
    client,
    session: typeof body.session === 'string' && UUID.test(body.session) ? body.session : undefined,
    source: (SOURCES as readonly unknown[]).includes(body.source) ? (body.source as AskSource) : undefined,
  };
}

// ---------------------------------------------------------------- usage events and feedback

/** What the panel reports besides questions (stored in ask_private.events; the kinds match its check). */
export const EVENT_KINDS = ['open', 'close', 'chip', 'term', 'cite', 'quiz', 'action_failed', 'retry', 'signin_prompt', 'signin_click', 'limit', 'new', 'starter', 'choose'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export interface ClientEvent {
  kind: EventKind;
  /** When it happened, ms since 1970 (the browser's clock). */
  at: number;
  turn?: string;
  /** A duration: how long the panel was open, how long a quiz took. */
  ms?: number;
  data?: Record<string, string | number | boolean>;
}
export interface EventsRequest {
  device: string;
  session: string;
  client: string;
  events: ClientEvent[];
}
export const FEEDBACK_KINDS = ['answer', 'limit', 'general'] as const;
export interface FeedbackRequest {
  device: string;
  session?: string;
  client: string;
  kind: (typeof FEEDBACK_KINDS)[number];
  turn?: string;
  /** -1 or 1 on an answer; 1–5 on a form. */
  rating?: number;
  text?: string;
}

const deviceOk = (d: unknown): d is string => typeof d === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(d);
const clientOf = (c: unknown) => (typeof c === 'string' && /^[a-z]+\/[0-9A-Za-z.\-]{1,30}$/.test(c) ? c : 'unknown');

export function parseEvents(raw: string): EventsRequest {
  if (raw.length > LIMITS.body) throw new AskInputError('too_large', 'Too many events.');
  let b: unknown;
  try {
    b = JSON.parse(raw);
  } catch {
    throw new AskInputError('bad_json', 'Send JSON.');
  }
  if (!isObject(b) || !deviceOk(b.device)) throw new AskInputError('bad_device', 'Missing device identifier.');
  if (typeof b.session !== 'string' || !UUID.test(b.session) || !Array.isArray(b.events) || b.events.length > 50) throw new AskInputError('bad_scene', 'Events are not valid.');
  const events: ClientEvent[] = [];
  for (const e of b.events) {
    if (!isObject(e) || !(EVENT_KINDS as readonly unknown[]).includes(e.kind) || typeof e.at !== 'number' || !Number.isFinite(e.at)) continue;
    const data: Record<string, string | number | boolean> = {};
    if (isObject(e.data))
      for (const [k, v] of Object.entries(e.data).slice(0, 12)) {
        if (!/^[a-z_]{1,24}$/.test(k)) continue;
        if (typeof v === 'string') data[k] = v.slice(0, 200);
        else if (typeof v === 'number' && Number.isFinite(v)) data[k] = v;
        else if (typeof v === 'boolean') data[k] = v;
      }
    events.push({
      kind: e.kind as EventKind,
      at: e.at,
      turn: typeof e.turn === 'string' && UUID.test(e.turn) ? e.turn : undefined,
      ms: typeof e.ms === 'number' && e.ms >= 0 && e.ms <= 86_400_000 ? Math.round(e.ms) : undefined,
      data,
    });
  }
  return {device: b.device, session: b.session, client: clientOf(b.client), events};
}

export function parseFeedback(raw: string): FeedbackRequest {
  if (raw.length > 6000) throw new AskInputError('too_large', 'Feedback is too long.');
  let b: unknown;
  try {
    b = JSON.parse(raw);
  } catch {
    throw new AskInputError('bad_json', 'Send JSON.');
  }
  if (!isObject(b) || !deviceOk(b.device)) throw new AskInputError('bad_device', 'Missing device identifier.');
  if (!(FEEDBACK_KINDS as readonly unknown[]).includes(b.kind)) throw new AskInputError('bad_question', 'Unknown feedback kind.');
  const kind = b.kind as FeedbackRequest['kind'];
  const rating = typeof b.rating === 'number' ? b.rating : undefined;
  if (kind === 'answer' && rating !== 1 && rating !== -1) throw new AskInputError('bad_question', 'Rate an answer 1 or -1.');
  if (kind !== 'answer' && rating !== undefined && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) throw new AskInputError('bad_question', 'Rate 1 to 5.');
  const text = typeof b.text === 'string' ? b.text.normalize('NFC').trim().slice(0, 2000) : undefined;
  if (text && CONTROL.test(text.replace(/\n/g, ''))) throw new AskInputError('bad_question', 'Feedback has control characters.');
  if (kind !== 'answer' && !text && rating === undefined) throw new AskInputError('bad_question', 'Empty feedback.');
  return {
    device: b.device,
    session: typeof b.session === 'string' && UUID.test(b.session) ? b.session : undefined,
    client: clientOf(b.client),
    kind,
    turn: typeof b.turn === 'string' && UUID.test(b.turn) ? b.turn : undefined,
    rating,
    text: text || undefined,
  };
}

// ---------------------------------------------------------------- scene actions

/** The tap quiz needs more design work (a 3-question card, hints, scoring): switched off for now. "Quiz me" gets a
 * "coming soon" reply, no chip offers it, and a model's @quiz line is dropped. The code stays for when it returns. */
export const QUIZ_ENABLED = false;

/** Everything the tutor can do to the scene. Every action is view-only and maps onto state the site already has
 * (docs/ask/README.md › Scene bridge). Nothing here writes data or leaves the page. */
/** `label`: the structure's name as the answer knows it ("Deltoid (right)"), for "On the model"; many structures have
 * no single atlas row for all their meshes. */
export type AskAction =
  | {type: 'show'; ids: string[]; label?: string}
  | {type: 'isolate'; ids: string[]; label?: string}
  | {type: 'only'; systems: SystemId[]}
  | {type: 'ghost'; on: boolean}
  | {type: 'peel'; ids: string[]; label?: string}
  /** Put peeled parts back ("put it back"). */
  | {type: 'restore'; ids: string[]; label?: string}
  /** Open one mesh's card on its pins, filtered by kind (pins show on one mesh at a time). */
  | {type: 'pins'; id: string; kinds: PinKind[]; label?: string}
  /** Open a pin: isolate its mesh, select the pin, turn the camera until it faces us. */
  | {type: 'orbit'; pin: string; mesh: string}
  | {type: 'reset'}
  /** The next tap on any of these meshes is right. */
  | {type: 'quiz'; ids: string[]; label?: string};

// ---------------------------------------------------------------- stream events

/** How a turn was answered: in the browser, from the answer cache, by the model, stopped by a safety rule, or not at all. */
export type Route = 'fast' | 'cache' | 'llm' | 'stop' | 'error' | 'quota';
export type StopKind = 'emergency' | 'selfharm' | 'medical' | 'offtopic' | 'overbudget';
export type ErrorCode = 'provider_down' | 'timeout' | 'invalid_output' | 'internal' | 'not_connected';

/** A structure the answer names, for the panel to underline: tapping it shows `ids` (one side, like a search pick). */
export interface AskTerm {
  text: string; // exactly as it appears in the answer, first occurrence
  label: string;
  ids: string[];
}
/** A follow-up chip under the answer. `q` is sent as the next question when tapped; `dot` colours it like a pin kind. */
export interface AskChip {
  label: string;
  q: string;
  dot: 'origin' | 'insertion' | null;
  /** The answer's own offer to go deeper on the same topic (the model's @next line): drawn as a full-width row. */
  deeper?: boolean;
}
/** One option of "Which one do you mean?": picking it asks the same question about that structure. */
export interface AskOption {
  label: string;
  ids: string[];
  system: SystemId;
}

export type AskEvent =
  /** `ref` is the short code the error card shows ("Ref 7F2K-91"); it is the start of the turn id in the log.
   * `left`: questions left today after this one, when a daily limit applies. */
  | {event: 'meta'; data: {turn: string; ref: string; route: Route; prompt: string | null; model: string | null; left: number | null; signedIn: boolean}}
  | {event: 'action'; data: AskAction}
  | {event: 'text'; data: {p: number; delta: string}}
  /** A citation after a sentence: the pin, the mesh it sits on (so the panel can open it) and its label. */
  | {event: 'cite'; data: {p: number; pin: string; mesh: string; label: string}}
  | {event: 'stop'; data: {kind: StopKind; text: string; offer: 'show' | null}}
  | {event: 'error'; data: {code: ErrorCode; keepScene: true; ref: string}}
  /** The question could mean several structures: no scene action, the panel asks which. */
  | {event: 'choose'; data: {options: AskOption[]}}
  /** After the words: the structures they name, and follow-up chips. */
  | {event: 'terms'; data: {terms: AskTerm[]}}
  | {event: 'suggest'; data: {chips: AskChip[]}}
  | {event: 'done'; data: {ms: number; ttft: number | null; in: number | null; out: number | null; usd: number | null}};

export const EVENT_NAMES = ['meta', 'action', 'text', 'cite', 'stop', 'error', 'choose', 'terms', 'suggest', 'done'] as const;

/** JSON error bodies before any streaming. 429 comes in two kinds: `busy` (too many in a minute; `retryAfter` seconds)
 * and `quota` (today's questions used; `resetAt` ISO time, midnight UTC, when the daily device hash rotates). */
/** `signin`: the signed-out daily questions are used; signing in gives more (the number isn't said). */
export type HttpErrorCode = 'method' | 'origin' | 'content_type' | InputErrorCode | 'unavailable' | 'off' | 'busy' | 'quota' | 'signin';
export interface HttpError {
  code: HttpErrorCode;
  message: string;
  ref?: string;
  retryAfter?: number;
  resetAt?: string;
}
/** The short reference shown with an error: the first six hex digits of the turn id, as "7F2K-91". */
export const refOf = (turn: string) => {
  const h = turn.replace(/-/g, '').slice(0, 6).toUpperCase();
  return `${h.slice(0, 4)}-${h.slice(4)}`;
};

/** One server-sent event. JSON never contains a raw newline, so one `data:` line always holds the whole payload. */
export function encodeEvent(e: AskEvent): string {
  return `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`;
}

/** The browser's side of encodeEvent: feed it text as it arrives, get back complete events and the unfinished rest.
 * Unknown event names and malformed payloads are skipped, so an older client survives a newer server. */
export function decodeEvents(buffer: string): {events: AskEvent[]; rest: string} {
  const events: AskEvent[] = [];
  const blocks = buffer.split('\n\n');
  const rest = blocks.pop() ?? '';
  for (const block of blocks) {
    let name = '';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) name = line.slice(7).trim();
      else if (line.startsWith('data: ')) data += line.slice(6);
    }
    if (!(EVENT_NAMES as readonly string[]).includes(name)) continue;
    try {
      events.push({event: name, data: JSON.parse(data)} as AskEvent);
    } catch {
      /* skip a malformed event */
    }
  }
  return {events, rest};
}
