/** The conversation behind the Ask panel: sends questions, folds the stream into turns, runs the scene actions through
 * the bridge, and keeps the states the designs show (slow, offline, busy, daily limit, paused). The panel only draws
 * what this returns. */
import {useCallback, useEffect, useRef, useState} from 'react';
import type {AskChip, AskEvent, AskOption, AskSource, AskTerm, ClientEvent, EventKind, StopKind} from '../../supabase/functions/_shared/ask/contract';
import {LIMITS} from '../../supabase/functions/_shared/ask/contract';
import {mightBeCommand} from '../../supabase/functions/_shared/ask/commands';
import {track} from '../analytics';
import {actionQueue, plainName, type Row, type Viewer} from './bridge';
import {askStream, CLIENT, devSignedIn, deviceId, FAIL_PREVIEW, ping, sendEvents, sendFeedback, type Failure} from './client';

export type Seg = {t: 'text'; s: string} | {t: 'cite'; pin: string; mesh: string; label: string};
export interface Turn {
  id: number;
  q: string;
  phase: 'sending' | 'streaming' | 'done' | 'failed' | 'stopped';
  paras: Seg[][];
  /** The words show once the camera has settled on what they describe (or 1.5 s, whichever is first). */
  released: boolean;
  rows: Row[];
  chips: AskChip[];
  terms: AskTerm[];
  options: AskOption[] | null;
  stop: {kind: StopKind; text: string} | null;
  failure: Failure | null;
  quiz: {ids: string[]; name: string; result: 'waiting' | 'right' | 'shown' | 'skipped'; tries: number} | null;
  slow: boolean;
  /** How it was answered (meta.route): a fast quiz's sentence repeats the quiz card, so the card alone shows. */
  route: string | null;
  /** Questions left today after this one, when the day is nearly used. */
  left: number | null;
  /** The turn's id in the log (meta.turn): feedback and events point at it. */
  turnId: string | null;
  signedIn: boolean;
  /** The student's vote on this answer, and whether it reached the server. */
  vote: {rating: 1 | -1; note: string; sent: boolean} | null;
}

/** Ask on/off from the server, or not yet known. */
export type AskStatus = 'unknown' | 'on' | 'paused';

/** "Peel the next layer": only the viewer knows what is in front now, so the browser does it, without the server. */
const NEXT_LAYER = /^\s*(please\s+)?((peel|remove|cut|lift)( away)? (the )?(next|another)( layer| one| part)?|(go )?deeper|next layer)\s*(please)?[.!?]*\s*$/i;
const SLOW_MS = 10_000;
const GIVE_UP_MS = 50_000; // past the function's own 45 s, so its error arrives first
const RELEASE_MS = 1_500;
/** "3 beta questions left today" shows from this many left. */
export const LOW_LEFT = 3;

export const textOf = (t: Turn) =>
  t.paras
    .map((p) => p.filter((s): s is {t: 'text'; s: string} => s.t === 'text').map((s) => s.s).join(''))
    .join('\n\n')
    .trim();

/** `token()`: the signed-in person's access token, or null (3 questions a day signed out, 15 signed in). */
/** `tokenKey`: the token itself, so signing in asks the server again (and lifts the sign-in lock). */
export function useAsk(viewer: Viewer, enabled: boolean, token: () => string | null = () => null, tokenKey: string | null = null) {
  const [status, setStatus] = useState<AskStatus>('unknown');
  /** Today's questions left and whether they are a signed-in person's: from ping, then from each answer. At 0, nothing
   * is sent: signed out, the panel asks to sign in; signed in, it shows the daily limit. */
  const [allowance, setAllowance] = useState<{left: number | null; signedIn: boolean}>({left: null, signedIn: false});
  const allowanceRef = useRef(allowance);
  allowanceRef.current = allowance;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busyUntil, setBusyUntil] = useState(0);
  const [quotaReset, setQuotaReset] = useState<string | null>(null);
  const live = useRef<{abort: AbortController; queue: ReturnType<typeof actionQueue>} | null>(null);
  const nextId = useRef(1);
  // First phase: everything is logged. A session is one opening of the panel; events go out in batches.
  const session = useRef<string>(crypto.randomUUID());
  const openedAt = useRef(0);
  const pending = useRef<ClientEvent[]>([]);
  const flush = useCallback(() => {
    const batch = pending.current.splice(0, 50);
    if (batch.length) sendEvents(session.current, batch, token());
  }, [token]);
  const log = useCallback(
    (kind: EventKind, data: ClientEvent['data'] = {}, extra: {turn?: string | null; ms?: number} = {}) => {
      pending.current.push({kind, at: Date.now(), data, ...(extra.turn ? {turn: extra.turn} : {}), ...(extra.ms !== undefined ? {ms: Math.round(extra.ms)} : {})});
      if (pending.current.length >= 40) flush();
    },
    [flush],
  );
  useEffect(() => {
    const t = setInterval(flush, 15_000);
    const hide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    // Leaving or reloading the page with the panel open still records how long it was open.
    const leave = () => {
      if (openedAt.current) {
        pending.current.push({kind: 'close', at: Date.now(), ms: Math.round(performance.now() - openedAt.current), data: {turns: turnsRef.current.length, left_page: true}});
        openedAt.current = 0;
      }
      flush();
    };
    addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hide);
    return () => {
      clearInterval(t);
      removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [flush]);
  /** The panel opened (a new session) or closed (how long it was open, how many questions). */
  const opened = useCallback(
    (source: string) => {
      session.current = crypto.randomUUID();
      openedAt.current = performance.now();
      // Device context for UX decisions: phone or desktop, screen size, touch.
      const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
      log('open', {source, w: innerWidth, h: innerHeight, touch: coarse, phone: innerWidth < 700});
    },
    [log],
  );
  const closed = useCallback(() => {
    if (!openedAt.current) return;
    log('close', {turns: turnsRef.current.length}, {ms: performance.now() - openedAt.current});
    openedAt.current = 0;
    flush();
  }, [log, flush]);
  const sidesShown = useRef(new Set<string>());
  const sideOnce = useCallback((ids: string[]) => {
    const k = [...ids].sort().join(',');
    if (sidesShown.current.has(k)) return false;
    sidesShown.current.add(k);
    return true;
  }, []);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const viewerRef = useRef(viewer);
  viewerRef.current = viewer;

  // Ask on or paused, once the page can offer it (and the connection is warm before the first question).
  const refresh = useCallback(() => {
    const c = new AbortController();
    ping(c.signal, token()).then((r) => {
      setStatus(r.on ? 'on' : 'paused');
      if (r.on) setAllowance({left: r.left, signedIn: r.signedIn || devSignedIn});
    });
    return () => c.abort();
  }, [token]);
  useEffect(() => {
    if (!enabled) return;
    return refresh();
  }, [enabled, tokenKey]);
  // Ask can be switched off (or pause itself) while the page is open: check again every 10 minutes and when the tab
  // comes back, so the entry points disappear (or return) without a reload.
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(refresh, 10 * 60_000);
    const back = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', back);
    };
  }, [enabled, refresh]);

  const patch = useCallback((id: number, f: (t: Turn) => Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? {...t, ...f(t)} : t))), []);

  const send = useCallback(
    async (raw: string, source: string, existing?: number) => {
      const q = raw.trim();
      if (!q || q.length > LIMITS.question) return;
      // Today's questions are used: say so straight away, without sending anything. Commands ("hide", "add organs")
      // aren't questions and still work, so they go to the function, which answers them or says the same.
      const al = allowanceRef.current;
      if (al.left === 0 && !mightBeCommand(q)) {
        const id = existing ?? nextId.current++;
        const failure: Failure = al.signedIn ? {kind: 'quota', resetAt: new Date(Math.floor(Date.now() / 86_400_000 + 1) * 86_400_000).toISOString()} : {kind: 'signin'};
        const stopped: Turn = {id, q, phase: 'failed', paras: [], released: true, rows: [], chips: [], terms: [], options: null, stop: null, failure, quiz: null, slow: false, left: 0, route: null, turnId: null, signedIn: al.signedIn, vote: null};
        setTurns((ts) => (existing ? ts.map((t) => (t.id === id ? stopped : t)) : [...ts, stopped]));
        if (failure.kind === 'quota') setQuotaReset(failure.resetAt);
        log(failure.kind === 'signin' ? 'signin_prompt' : 'limit', {local: true});
        return;
      }
      live.current?.abort.abort();
      live.current?.queue.cancel();
      const id = existing ?? nextId.current++;
      const history = turnsRef.current
        .filter((t) => t.phase === 'done' && t.id !== id)
        .slice(-LIMITS.history)
        .map((t) => ({q: t.q.slice(0, LIMITS.historyQuestion), a: textOf(t).slice(0, LIMITS.historyAnswer)}));
      // In the browser: the next layer under what was peeled last (or under what is selected).
      if (NEXT_LAYER.test(q)) {
        const v = viewerRef.current;
        const sc = v.scene();
        const region = sc.peeled.length ? sc.peeled.slice(-1) : sc.selected;
        const next = region.length ? v.probe(region).find((id) => !sc.peeled.includes(id)) : undefined;
        if (region.length) {
          const local: Turn = {id, q, phase: 'done', paras: [[{t: 'text', s: next ? `Next layer: ${v.nameOf([next]).replace(/^./, (c) => c.toLowerCase())}.` : 'Nothing more to peel here. Turn the model or pick another part.'}]], released: true, rows: [], chips: [], terms: [], options: null, stop: null, failure: null, quiz: null, slow: false, left: null, route: 'browser', turnId: null, signedIn: !!token() || devSignedIn, vote: null};
          setTurns((ts) => [...ts, local]);
          track('ask_sent', {source: `${source}_local`, length: 'short', turn: 1});
          if (next) {
            const queue = actionQueue(v, (rows) => patch(id, (t) => ({rows: [...t.rows, ...rows]})), () => {}, () => new Map());
            live.current = {abort: new AbortController(), queue};
            queue.push({type: 'peel', ids: [next], label: undefined});
            patch(id, () => ({chips: [{label: 'Peel the next layer', q: 'peel the next layer', dot: null}, {label: 'Quiz me', q: 'quiz me', dot: null}]}));
          }
          return;
        }
      }
      const fresh: Turn = {id, q, phase: 'sending', paras: [], released: false, rows: [], chips: [], terms: [], options: null, stop: null, failure: null, quiz: null, slow: false, left: null, route: null, turnId: null, signedIn: !!token() || devSignedIn, vote: null};
      setTurns((ts) => (existing ? ts.map((t) => (t.id === id ? fresh : t)) : [...ts, fresh]));
      track('ask_sent', {source, length: q.length < 40 ? 'short' : q.length < 120 ? 'medium' : 'long', turn: Math.min(history.length + 1, 5)});

      const abort = new AbortController();
      const pinLabels = new Map<string, string>();
      let turnId: string | null = null;
      const turnIdOf = () => turnId;
      let release: ReturnType<typeof setTimeout> | null = null;
      const releaseNow = () => {
        if (release) clearTimeout(release);
        release = null;
        patch(id, () => ({released: true}));
      };
      const queue = actionQueue(
        viewerRef.current,
        (rows) => {
          patch(id, (t) => ({rows: [...t.rows, ...rows]}));
          for (const r of rows) if (r.tone === 'fail') log('action_failed', {text: r.text}, {turn: turnIdOf()});
        },
        () => releaseNow(),
        () => pinLabels,
        sideOnce,
      );
      live.current = {abort, queue};
      const slow = setTimeout(() => patch(id, (t) => (t.phase === 'sending' ? {slow: true} : {})), SLOW_MS);
      const giveUp = setTimeout(() => abort.abort(), GIVE_UP_MS);
      let first = true;
      const onEvent = (e: AskEvent) => {
        if (first) {
          first = false;
          clearTimeout(slow);
          patch(id, () => ({phase: 'streaming', slow: false}));
        }
        switch (e.event) {
          case 'meta':
            turnId = e.data.turn;
            if (e.data.left !== null) setAllowance({left: e.data.left, signedIn: e.data.signedIn});
            patch(id, () => ({route: e.data.route, turnId: e.data.turn, signedIn: e.data.signedIn}));
            if (e.data.left !== null && e.data.left <= LOW_LEFT) patch(id, () => ({left: e.data.left}));
            break;
          case 'action':
            if (e.data.type === 'quiz') {
              const ids = e.data.ids;
              patch(id, () => ({quiz: {ids, name: e.data.type === 'quiz' && e.data.label ? plainName(e.data.label) : viewerRef.current.nameOf(ids), result: 'waiting', tries: 0}}));
            }
            queue.push(e.data);
            break;
          case 'text':
          case 'cite': {
            if (e.event === 'cite') pinLabels.set(e.data.pin, e.data.label);
            const seg: Seg = e.event === 'text' ? {t: 'text', s: e.data.delta} : {t: 'cite', pin: e.data.pin, mesh: e.data.mesh, label: e.data.label};
            const p = e.data.p;
            patch(id, (t) => {
              const paras = t.paras.map((x) => [...x]);
              while (paras.length <= p) paras.push([]);
              const last = paras[p].at(-1);
              if (seg.t === 'text' && last?.t === 'text') paras[p][paras[p].length - 1] = {t: 'text', s: last.s + seg.s};
              else paras[p].push(seg);
              return {paras};
            });
            // Words wait for the camera, but never long.
            if (queue.idle()) releaseNow();
            else release ??= setTimeout(releaseNow, RELEASE_MS);
            break;
          }
          case 'stop':
            patch(id, () => ({stop: {kind: e.data.kind, text: e.data.text}, phase: 'stopped', released: true}));
            if (e.data.kind === 'overbudget') setStatus('paused');
            break;
          case 'choose':
            patch(id, () => ({options: e.data.options, released: true}));
            break;
          case 'terms':
            patch(id, () => ({terms: e.data.terms}));
            break;
          case 'suggest':
            patch(id, () => ({chips: e.data.chips}));
            break;
          case 'error':
          case 'done':
            break;
        }
      };
      const known = (['search', 'card', 'card_chip', 'composer', 'chip', 'starter', 'choose', 'retry', 'reconnect', 'early', 'term', 'intro', 'intro_chip'] as const).find((x) => x === source);
      const failure = await askStream(
        {q, scene: viewerRef.current.scene(), history, device: deviceId(), client: CLIENT, session: session.current, source: (known ?? 'other') as AskSource},
        onEvent,
        abort.signal,
        token(),
      ).catch((): Failure => ({kind: 'server', ref: null}));
      clearTimeout(slow);
      clearTimeout(giveUp);
      if (abort.signal.aborted && live.current?.abort !== abort) return; // replaced by a newer question
      const timedOut = abort.signal.aborted;
      const fail: Failure | null = timedOut ? {kind: 'server', ref: null} : failure;
      if (fail?.kind === 'busy') setBusyUntil(fail.until);
      if (fail?.kind === 'quota') setQuotaReset(fail.resetAt);
      if (fail?.kind === 'paused') setStatus('paused');
      if (fail?.kind === 'signin') {
        log('signin_prompt');
        setAllowance({left: 0, signedIn: false});
      }
      if (fail?.kind === 'quota') setAllowance({left: 0, signedIn: true});
      if (fail?.kind === 'quota') log('limit', {signed: !!token() || devSignedIn});
      patch(id, (t) => ({phase: fail ? 'failed' : t.phase === 'stopped' ? 'stopped' : 'done', failure: fail, released: true, slow: false}));
      track('ask_answered', {outcome: fail?.kind ?? 'ok', source});
    },
    [patch],
  );

  // Offline: the question waits and sends itself when the connection is back (design "API · Offline").
  useEffect(() => {
    const back = () => {
      const waiting = turnsRef.current.filter((t) => t.failure?.kind === 'offline');
      const last = waiting.at(-1);
      if (last && FAIL_PREVIEW !== 'offline') void send(last.q, 'reconnect', last.id);
    };
    addEventListener('online', back);
    return () => removeEventListener('online', back);
  }, [send]);

  const retry = useCallback(
    (t: Turn) => {
      log('retry', {failure: t.failure?.kind ?? ''}, {turn: t.turnId});
      void send(t.q, 'retry', t.id);
    },
    [send, log],
  );
  /** 👍 or 👎 on an answer, with an optional note (asked for after a 👎). */
  const vote = useCallback(
    async (t: Turn, rating: 1 | -1, note = '') => {
      patch(t.id, () => ({vote: {rating, note, sent: false}}));
      const ok = t.turnId ? await sendFeedback({kind: 'answer', turn: t.turnId, rating, text: note || undefined, session: session.current}, token()) : false;
      patch(t.id, (x) => ({vote: x.vote ? {...x.vote, sent: ok} : null}));
      return ok;
    },
    [patch, token],
  );
  /** The form on the daily-limit card: 1–5 and words. */
  const limitFeedback = useCallback((rating: number | undefined, text: string) => sendFeedback({kind: 'limit', rating, text: text || undefined, session: session.current}, token()), [token]);
  const clear = useCallback(() => {
    log('new', {turns: turnsRef.current.length});
    live.current?.abort.abort();
    live.current?.queue.cancel();
    setTurns([]);
  }, []);
  const quizResult = useCallback(
    (id: number, result: 'right' | 'wrong' | 'shown' | 'skipped') => {
      const t = turnsRef.current.find((x) => x.id === id);
      log('quiz', {result, tries: (t?.quiz?.tries ?? 0) + 1, target: t?.quiz?.name ?? ''}, {turn: t?.turnId});
      patch(id, (x) => (x.quiz ? {quiz: {...x.quiz, tries: x.quiz.tries + 1, result: result === 'wrong' ? 'waiting' : result}} : {}));
    },
    [patch, log],
  );

  /** Signed out with today's questions used: the composer becomes the way to sign in. */
  const needsSignIn = allowance.left === 0 && !allowance.signedIn;
  return {status, turns, send, retry, clear, quizResult, busyUntil, quotaReset, log, opened, closed, vote, limitFeedback, needsSignIn, refresh};
}
