/** The browser's side of the Ask wire (supabase/functions/_shared/ask/contract.ts): ping, one streamed question, and
 * every way it can fail turned into one of the states the error designs show (offline, server, busy, daily limit,
 * paused). No React here, so the Android port can follow it line by line. */
import {decodeEvents, LIMITS, type AskEvent, type AskRequest, type ClientEvent, type FeedbackRequest, type HttpError} from '../../supabase/functions/_shared/ask/contract';

const BASE = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '';
/** VITE_ASK_URL for the local dev server (npm run ask:dev); otherwise the edge function next to the database. */
export const ASK_URL: string = (import.meta.env.VITE_ASK_URL as string | undefined) ?? (BASE ? `${BASE}/functions/v1/ask` : '');
const KEY = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? '';
export const CLIENT = `web/${((import.meta.env.VITE_BUILD as string | undefined) || 'dev').replace(/[^0-9A-Za-z.-]/g, '').slice(0, 30) || 'dev'}`;

/** Dev only: ?ask_fail=offline|server|slow|busy|quota|off|midway|low previews the error designs (scripts/ask-dev.mjs). */
export const FAIL_PREVIEW: string | null = import.meta.env.DEV ? new URLSearchParams(location.search).get('ask_fail') : null;

/** A random id kept on this device; the function stores only a daily-rotating hash of it. */
export function deviceId(): string {
  const k = 'anatomygo.ask.device';
  try {
    const old = localStorage.getItem(k);
    if (old && /^[A-Za-z0-9-]{8,64}$/.test(old)) return old;
    const id = crypto.randomUUID();
    localStorage.setItem(k, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/** Dev only: ?ask_user=1 pretends to be signed in (the dev server accepts this token). */
const DEV_USER = import.meta.env.DEV && new URLSearchParams(location.search).has('ask_user') ? 'dev-user' : null;
const headers = (json: boolean, token?: string | null): Record<string, string> => {
  const t = token ?? DEV_USER;
  return {
    ...(json ? {'content-type': 'application/json'} : {}),
    ...(KEY ? {apikey: KEY} : {}),
    // A signed-in person's own access token: the function checks it with Supabase Auth (10 a day signed out, 200 in).
    ...(t ? {authorization: `Bearer ${t}`} : {}),
    ...(FAIL_PREVIEW ? {'x-ask-fail': FAIL_PREVIEW} : {}),
  };
};
export const devSignedIn = !!DEV_USER;

/** Whether Ask is on. Also warms the connection and a worker before the first question. */
/** Whether Ask is on, and today's questions left for this device (or this signed-in person). Also warms the
 * connection and a worker before the first question. */
export async function ping(signal?: AbortSignal, token?: string | null): Promise<{on: boolean; left: number | null; signedIn: boolean}> {
  const off = {on: false, left: null, signedIn: false};
  if (!ASK_URL) return off;
  try {
    const r = await fetch(`${ASK_URL}/ping?device=${encodeURIComponent(deviceId())}`, {headers: headers(false, token), signal, cache: 'no-store'});
    if (!r.ok) return off;
    const b = (await r.json()) as {on?: boolean; left?: number | null; signedIn?: boolean};
    return {on: b.on === true, left: typeof b.left === 'number' ? b.left : null, signedIn: b.signedIn === true};
  } catch {
    return off;
  }
}

/** Why a question got no answer, as the panel shows it. */
export type Failure =
  | {kind: 'offline'}
  | {kind: 'server'; ref: string | null}
  | {kind: 'busy'; until: number}
  | {kind: 'quota'; resetAt: string}
  | {kind: 'paused'}
  | {kind: 'midway'; ref: string | null}
  /** Signed out and today's questions used: sign in for more (no number is shown). */
  | {kind: 'signin'};

const online = () => FAIL_PREVIEW !== 'offline' && (typeof navigator === 'undefined' || navigator.onLine !== false);

/** Sends one question and calls `onEvent` for each event as it arrives. Resolves with null when the answer finished
 * (including a safety stop), or the failure. An abort (the student asked again or closed the panel) resolves null. */
export async function askStream(req: AskRequest, onEvent: (e: AskEvent) => void, signal: AbortSignal, token?: string | null): Promise<Failure | null> {
  if (!online()) return {kind: 'offline'};
  if (!ASK_URL) return {kind: 'paused'};
  if (req.q.length > LIMITS.question) throw new Error('question too long'); // the composer blocks this first
  let r: Response;
  try {
    r = await fetch(ASK_URL, {method: 'POST', headers: headers(true, token), body: JSON.stringify(req), signal});
  } catch (e) {
    if (signal.aborted) return null;
    return online() ? {kind: 'server', ref: null} : {kind: 'offline'};
  }
  if (!r.ok || !r.body) {
    const b = (await r.json().catch(() => ({}))) as Partial<HttpError>;
    if (r.status === 429 && b.code === 'busy') return {kind: 'busy', until: Date.now() + (b.retryAfter ?? 20) * 1000};
    if (r.status === 429 && b.code === 'signin') return {kind: 'signin'};
    if (r.status === 429) return {kind: 'quota', resetAt: b.resetAt ?? new Date(Date.now() + 86_400_000).toISOString()};
    if (r.status === 503 && b.code === 'off') return {kind: 'paused'};
    return {kind: 'server', ref: b.ref ?? null};
  }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let failed: Failure | null = null;
  let got = false;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      buf += value;
      const {events, rest} = decodeEvents(buf);
      buf = rest;
      for (const e of events) {
        got = true;
        if (e.event === 'error') failed = {kind: 'midway', ref: e.data.ref ?? null};
        onEvent(e);
      }
    }
  } catch {
    if (signal.aborted) return null;
    return got ? {kind: 'midway', ref: null} : online() ? {kind: 'server', ref: null} : {kind: 'offline'};
  }
  return failed;
}

/** Usage events, a batch at a time. keepalive lets the last batch leave as the page closes. Failures are dropped:
 * analytics never gets in the student's way. */
export function sendEvents(session: string, events: ClientEvent[], token?: string | null) {
  if (!ASK_URL || !events.length) return;
  const body = JSON.stringify({device: deviceId(), session, client: CLIENT, events: events.slice(0, 50)});
  void fetch(`${ASK_URL}/events`, {method: 'POST', headers: {...headers(false, token), 'content-type': 'text/plain'}, body, keepalive: true}).catch(() => {});
}

/** One piece of feedback; resolves true once stored. */
export async function sendFeedback(f: Omit<FeedbackRequest, 'device' | 'client'>, token?: string | null): Promise<boolean> {
  if (!ASK_URL) return false;
  try {
    const r = await fetch(`${ASK_URL}/feedback`, {method: 'POST', headers: headers(true, token), body: JSON.stringify({...f, device: deviceId(), client: CLIENT})});
    return r.ok;
  } catch {
    return false;
  }
}
