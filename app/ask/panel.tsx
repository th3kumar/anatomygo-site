/** Ask AnatomyGo, as the designs of 10 Dec 2026 draw it (~/anatomygo-research/ask-tutor-2026-12-06/ui-handoff-2026-12-10):
 * a glass panel on the right on desktop (392 px, where the structure card sits), a bottom sheet on phones that tucks to
 * one line while the model is busy (a peel). Each answer: the words, "On the model" (only what the viewer confirmed),
 * follow-up chips; then "Asking about" and the composer. Every error state from the Errors board is drawn here. */
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {m} from 'motion/react';
import {AlertTriangle, ArrowUp, Check, ChevronUp, Clock, Info, LogIn, MapPin, MessageCircle, Pause, Plus, RotateCw, ThumbsDown, ThumbsUp, WifiOff, X} from 'lucide-react';
import type {AskTerm} from '../../supabase/functions/_shared/ask/contract';
import {LIMITS} from '../../supabase/functions/_shared/ask/contract';
import {mightBeCommand} from '../../supabase/functions/_shared/ask/commands';
import type {Row} from './bridge';
import {LOW_LEFT, type Seg, type Turn, type useAsk} from './use-ask';
import {useSheet} from './sheet';
import './ask.css';

type Ask = ReturnType<typeof useAsk>;
export interface Subject {
  name: string;
  color: string;
}
/** Counter from this many characters (design "Input · Question too long"). */
const COUNT_FROM = 400;
const STARTERS = ['Show me the deltoid', 'Where does biceps insert?'];

export function Beta() {
  return <span className="ask-beta">Beta</span>;
}

/** Words with the answer's structure names underlined (first time each appears) and pin citations as small buttons. */
function Para({segs, terms, onTerm, onPin}: {segs: Seg[]; terms: AskTerm[]; onTerm: (t: AskTerm) => void; onPin: (pin: string, mesh: string) => void}) {
  const used = new Set<AskTerm>();
  const out: ReactNode[] = [];
  segs.forEach((s, k) => {
    if (s.t === 'cite') {
      out.push(
        <button key={k} type="button" className="ask-cite" onClick={() => onPin(s.pin, s.mesh)} title={s.label} aria-label={`Open pin: ${s.label}`}>
          <MapPin size={11} aria-hidden="true" />
        </button>,
      );
      return;
    }
    let rest = s.s;
    let n = 0;
    for (;;) {
      let best: {at: number; term: AskTerm} | null = null;
      for (const t of terms) {
        if (used.has(t)) continue;
        // Whole words only: "pectoral" must not light up inside "pectoralis".
        const m = new RegExp(`(?<![\\p{L}\\p{N}])${t.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').exec(rest);
        const at = m ? m.index : -1;
        if (at >= 0 && (!best || at < best.at)) best = {at, term: t};
      }
      if (!best) break;
      const {at, term} = best;
      used.add(term);
      if (at) out.push(<span key={`${k}-${n++}`}>{rest.slice(0, at)}</span>);
      out.push(
        <button key={`${k}-${n++}`} type="button" className="ask-term" onClick={() => onTerm(term)} title={`Show ${term.label}`}>
          {term.text}
        </button>,
      );
      rest = rest.slice(at + term.text.length);
    }
    if (rest) out.push(<span key={`${k}-${n}`}>{rest}</span>);
  });
  return <p className="ask-a">{out}</p>;
}

function Rows({rows}: {rows: Row[]}) {
  if (!rows.length) return null;
  return (
    <div className="ask-did" role="status">
      <p className="ask-did-h">On the model</p>
      {rows.map((r) => (
        <p key={r.key} className={`ask-did-r is-${r.tone}`}>
          {r.tone === 'ok' ? <Check size={14} aria-hidden="true" /> : r.tone === 'fail' ? <AlertTriangle size={14} aria-hidden="true" /> : <Info size={14} aria-hidden="true" />}
          <span>{r.text}</span>
          {r.link && (
            <button type="button" className="ask-lnk" onClick={r.link.run}>
              {r.link.label}
            </button>
          )}
        </p>
      ))}
    </div>
  );
}

function Notice({tone, icon, title, children}: {tone: 'warn' | 'fail' | 'calm'; icon: ReactNode; title: string; children?: ReactNode}) {
  return (
    <div className={`ask-note is-${tone}`} role={tone === 'fail' ? 'alert' : 'status'}>
      <span className="ask-note-ic">{icon}</span>
      <div>
        <p className="ask-note-t">{title}</p>
        {children}
      </div>
    </div>
  );
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const localTime = (iso: string) => {
  try {
    return new Date(iso).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  } catch {
    return 'midnight';
  }
};

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/** "Was this helpful?" under an answer: 👍 sends at once; 👎 asks what was wrong (optional) first. */
function Vote({t, ask}: {t: Turn; ask: Ask}) {
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  if (t.vote?.sent || (t.vote && !asking)) return <p className="ask-vote-done">{t.vote.sent ? 'Thanks for the feedback.' : 'Sending…'}</p>;
  if (asking)
    return (
      <form
        className="ask-vote-note"
        onSubmit={(e) => {
          e.preventDefault();
          setAsking(false);
          void ask.vote(t, -1, note.trim());
        }}
      >
        <textarea rows={2} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="What was wrong? (optional)" aria-label="What was wrong with this answer" autoFocus />
        <div className="ask-note-act">
          <button type="submit" className="ask-btn">
            Send
          </button>
          <button type="button" className="ask-btn-text" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      </form>
    );
  return (
    <div className="ask-vote">
      <span className="t-meta">Was this helpful?</span>
      <button type="button" className="ask-icon" aria-label="Helpful" title="Helpful" onClick={() => void ask.vote(t, 1)}>
        <ThumbsUp size={15} />
      </button>
      <button type="button" className="ask-icon" aria-label="Not helpful" title="Not helpful" onClick={() => setAsking(true)}>
        <ThumbsDown size={15} />
      </button>
    </div>
  );
}

/** The form on "You've used today's questions": how useful, and what would make it better. Saved to Supabase. */
function LimitForm({ask}: {ask: Ask}) {
  const [rating, setRating] = useState<number | undefined>();
  const [text, setText] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  if (state === 'sent') return <p className="ask-note-b ask-thanks">Thank you. Every note is read.</p>;
  return (
    <form
      className="ask-limit-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!rating && !text.trim()) return;
        setState('sending');
        setState((await ask.limitFeedback(rating, text.trim())) ? 'sent' : 'failed');
      }}
    >
      <p className="ask-limit-q">How useful was Ask today?</p>
      <div className="ask-scale" role="radiogroup" aria-label="How useful was Ask today, 1 to 5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={rating === n} className={`ask-scale-n ${rating === n ? 'is-on' : ''}`} onClick={() => setRating(n)}>
            {n}
          </button>
        ))}
      </div>
      <div className="ask-scale-ends t-meta">
        <span>Not useful</span>
        <span>Very useful</span>
      </div>
      <textarea rows={3} value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} placeholder="What would make it better? (optional)" aria-label="What would make Ask better" />
      <button type="submit" className="ask-btn ask-btn-wide" disabled={state === 'sending' || (!rating && !text.trim())}>
        {state === 'sending' ? 'Sending…' : 'Send feedback'}
      </button>
      {state === 'failed' && <p className="t-meta" role="alert">Couldn’t send. Try again in a moment.</p>}
    </form>
  );
}

/** The one line a peeked sheet shows: what is happening now, else where the answer starts. */
function peekLine(t: Turn | undefined, streaming: boolean) {
  if (!t) return 'Ask about any part';
  if (streaming) return 'Answering…';
  if (t.quiz?.result === 'waiting') return `Tap the ${t.quiz.name.replace(/^(Right|Left) /, (s) => s.toLowerCase())}`;
  const row = t.rows.at(-1);
  if (row && /^(Peeled|Now in view)/.test(row.text)) return row.text;
  const words = t.paras.flat().map((x) => (x.t === 'text' ? x.s : '')).join('').trim();
  return words ? words.split(/(?<=[.!?])\s/)[0] : t.stop?.text ?? row?.text ?? t.q;
}

function TurnView({t, ask, last, onTerm, onPin, onChip, onQuizShow, onKeepExploring, onSignIn}: {t: Turn; ask: Ask; last: boolean; onTerm: (x: AskTerm) => void; onPin: (pin: string, mesh: string) => void; onChip: (q: string, source: string) => void; onQuizShow: (ids: string[]) => void; onKeepExploring: () => void; onSignIn: () => void}) {
  const f = t.failure;
  const now = useNow(f?.kind === 'busy');
  const words = t.released && t.paras.some((p) => p.length);
  return (
    <div className={`ask-turn ${last ? '' : 'is-old'}`}>
      <div className="ask-q-wrap">
        <p className="ask-q">{t.q}</p>
        {f?.kind === 'offline' && (
          <p className="ask-unsent">
            Not sent ·{' '}
            <button type="button" className="ask-lnk" onClick={() => ask.retry(t)}>
              Retry
            </button>
          </p>
        )}
      </div>
      {(t.phase === 'sending' || (t.phase === 'streaming' && !words && !t.options && !t.stop)) && (
        <div className="ask-wait" aria-live="polite">
          <span className="ask-typing" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          {t.slow && <span className="t-meta">Taking longer than usual</span>}
        </div>
      )}
      {words && !(t.route === 'fast' && t.quiz) && t.paras.map((p, k) => (p.length ? <Para key={k} segs={p} terms={t.terms} onTerm={onTerm} onPin={onPin} /> : null))}
      {t.stop && (
        <>
          <p className="ask-a">{t.stop.kind === 'offtopic' && t.chips.length ? 'I can only help with the anatomy on this model. Try one of these:' : t.stop.text}</p>
        </>
      )}
      {t.options && (
        <>
          <p className="ask-a">Which one do you mean?</p>
          <div className="ask-sug">
            {t.options.map((o) => (
              <button key={o.label} type="button" className="ask-chip" onClick={() => onChip(`${t.q} (I mean the ${o.label})`, 'choose')}>
                <span className="ask-dot" style={{background: `var(--sys-${o.system}, var(--text-3))`}} aria-hidden="true" />
                {o.label}
              </button>
            ))}
          </div>
          <p className="t-meta ask-small">The model moves once you pick.</p>
        </>
      )}
      <Rows rows={t.rows} />
      {t.quiz && t.released && (
        <div className="ask-quiz">
          <p className="ask-quiz-n">{t.quiz.result === 'right' ? (t.quiz.tries <= 1 ? 'Right, first try' : 'Right') : t.quiz.result === 'shown' ? 'Shown on the model' : t.quiz.result === 'skipped' ? 'Skipped' : 'Quiz'}</p>
          <p className="ask-quiz-q">Tap the {t.quiz.name.replace(/^(Right|Left) /, (s) => s.toLowerCase())}.</p>
          {t.quiz.result === 'waiting' && (
            <>
              <p className="t-meta">{t.quiz.tries ? 'Not that one. Turn the model and try again.' : 'Tap it on the model'}</p>
              <div className="ask-quiz-act">
                <button type="button" className="ask-btn-text" onClick={() => {
                  onQuizShow(t.quiz!.ids);
                  ask.quizResult(t.id, 'shown');
                }}>
                  Show me
                </button>
                <span className="ask-flex" />
                <button type="button" className="ask-btn-text" onClick={() => ask.quizResult(t.id, 'skipped')}>
                  Skip
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {last && (t.phase === 'done' || t.phase === 'stopped') &&
        t.chips
          .filter((c) => c.deeper)
          .map((c) => (
            // The answer's own offer to go deeper: a full-width row, so a long question reads whole on a phone too.
            <button key={c.label} type="button" className="ask-deeper" onClick={() => onChip(c.q, 'chip')}>
              <span className="ask-deeper-k">Go deeper</span>
              <span className="ask-deeper-q">{c.label}</span>
            </button>
          ))}
      {last && (t.phase === 'done' || t.phase === 'stopped') && t.chips.some((c) => !c.deeper) && (
        <div className="ask-sug">
          {t.chips
            .filter((c) => !c.deeper)
            .map((c) => (
              <button key={c.label} type="button" className="ask-chip" onClick={() => onChip(c.q, 'chip')}>
                {c.dot && <span className={`ask-dot is-${c.dot}`} aria-hidden="true" />}
                {c.label}
              </button>
            ))}
        </div>
      )}
      {(t.phase === 'done' && (t.route === 'llm' || t.route === 'cache') && t.paras.some((p) => p.length)) && <Vote t={t} ask={ask} />}
      {f?.kind === 'signin' && (
        <div className="ask-limit">
          <p className="ask-limit-t">Sign in to keep asking</p>
          <p className="ask-note-b">It’s free. The model, pins, peel and search keep working without it.</p>
          <button type="button" className="ask-btn ask-btn-wide is-accent" onClick={onSignIn}>
            <LogIn size={15} aria-hidden="true" />
            Sign in
          </button>
          <button type="button" className="ask-btn-text ask-btn-wide" onClick={onKeepExploring}>
            Keep exploring
          </button>
        </div>
      )}
      {f?.kind === 'offline' && (
        <Notice tone="calm" icon={<WifiOff size={16} />} title="You’re offline">
          <p className="ask-note-b">The model, pins and peel still work. Your question sends when you’re back online.</p>
        </Notice>
      )}
      {f?.kind === 'server' && (
        <Notice tone="fail" icon={<AlertTriangle size={16} />} title="Couldn’t get an answer">
          <p className="ask-note-b">Something went wrong on our side. Nothing on the model changed.</p>
          <div className="ask-note-act">
            <button type="button" className="ask-btn" onClick={() => ask.retry(t)}>
              <RotateCw size={14} aria-hidden="true" />
              Try again
            </button>
            {f.ref && <span className="t-meta">Ref {f.ref}</span>}
          </div>
        </Notice>
      )}
      {f?.kind === 'midway' && (
        <Notice tone="fail" icon={<AlertTriangle size={16} />} title="The answer stopped partway">
          <p className="ask-note-b">The model keeps what was shown. You can ask again.</p>
          <div className="ask-note-act">
            <button type="button" className="ask-btn" onClick={() => ask.retry(t)}>
              <RotateCw size={14} aria-hidden="true" />
              Try again
            </button>
            {f.ref && <span className="t-meta">Ref {f.ref}</span>}
          </div>
        </Notice>
      )}
      {f?.kind === 'busy' && (
        <Notice tone="warn" icon={<Clock size={16} />} title="One moment">
          <p className="ask-note-b">Lots of questions in a short time. You can ask again in {Math.max(0, Math.ceil((f.until - now) / 1000))} s.</p>
        </Notice>
      )}
      {f?.kind === 'quota' && (
        <div className="ask-limit">
          <p className="ask-limit-t">You’ve used today’s beta questions</p>
          <p className="ask-note-b">They come back at {localTime(f.resetAt)}. The model, pins, peel and search keep working.</p>
          <LimitForm ask={ask} />
          <button type="button" className="ask-btn-text ask-btn-wide" onClick={onKeepExploring}>
            Keep exploring
          </button>
        </div>
      )}
      {f?.kind === 'paused' && (
        <Notice tone="calm" icon={<Pause size={16} />} title="Ask is paused for now">
          <p className="ask-note-b">Search, pins and the model still work.</p>
        </Notice>
      )}
    </div>
  );
}

export function AskPanel(p: {
  ask: Ask;
  phone: boolean;
  subject: Subject | null;
  /** 0–100 while the anatomy is still loading; null once it can move. */
  loading: number | null;
  draft?: string;
  onClose: () => void;
  onTerm: (t: AskTerm) => void;
  onPin: (pin: string, mesh: string) => void;
  onQuizShow: (ids: string[]) => void;
  /** Opens the site's sign-in dialog (for more questions). */
  onSignIn: () => void;
  /** Phones: the sheet's resting height, once it settles (the camera frames the model above it). */
  onRest?: (h: number) => void;
}) {
  const {ask, phone} = p;
  const [text, setText] = useState(p.draft ?? '');
  const sheet = useSheet(phone, p.onRest);
  const pending = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const busy = ask.busyUntil > Date.now();
  const now = useNow(busy);
  const waiting = ask.busyUntil - now;
  const paused = ask.status === 'paused';
  const quota = !!ask.quotaReset && Date.parse(ask.quotaReset) > now;
  const over = text.length > LIMITS.question;
  const last = ask.turns.at(-1);
  const left = last?.left ?? null;
  const streaming = last?.phase === 'sending' || last?.phase === 'streaming';

  // Typed while the anatomy was loading: sends when it's ready (design "App · Model still loading").
  useEffect(() => {
    if (p.loading === null && pending.current) {
      const q = pending.current;
      pending.current = null;
      void ask.send(q, 'early');
    }
  }, [p.loading]);
  // The newest answer opens at its start (its question at the top), not scrolled past its words to the chips; the
  // rest is a scroll away. A short conversation simply sits at the bottom.
  useEffect(() => {
    const sc = scroller.current;
    const turn = sc?.querySelector<HTMLElement>('.ask-turn:last-of-type');
    if (!sc || !turn) return;
    const top = turn.offsetTop - 12;
    sc.scrollTo({top: Math.min(top, sc.scrollHeight - sc.clientHeight), behavior: 'smooth'});
  }, [ask.turns.length, last?.phase, sheet.detent])
  // Phones: the sheet makes room for the model when the model is the point (a peel, a quiz: design "Phone 4"), and
  // comes back up for a new question.
  useEffect(() => {
    if (!phone || !last) return;
    if (last.rows.some((r) => r.text.startsWith('Peeled')) || last.quiz?.result === 'waiting') sheet.go('peek');
  }, [phone, last?.rows.length, last?.quiz?.result]);
  useEffect(() => {
    if (phone && last?.phase === 'sending' && sheet.detent === 'peek') sheet.go('half');
  }, [phone, last?.id, last?.phase]);

  // Keyboard: Esc closes the panel (unless search or a dialog is on top, which take their own Esc), and on desktop the
  // composer takes focus when the panel opens, so a follow-up can be typed straight away.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.search-pop,.search-sheet,[role=dialog][aria-modal=true]')) return;
      e.stopPropagation();
      p.onClose();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, [p.onClose]);
  useEffect(() => {
    if (!phone) input.current?.focus({preventScroll: true});
  }, []);
  // Screen readers: each finished answer is read once (not word by word as it streams).
  const [announce, setAnnounce] = useState('');
  useEffect(() => {
    if (!last || last.phase === 'sending' || last.phase === 'streaming') return;
    const words = last.paras.flat().map((x) => (x.t === 'text' ? x.s : '')).join('').trim();
    const said = last.failure ? '' : last.stop?.text ?? words;
    if (said) setAnnounce(said.split(/(?<=[.!?])\s/).slice(0, 3).join(' '));
  }, [last?.id, last?.phase]);

  const submit = (q = text, source = 'composer') => {
    const v = q.trim();
    // Past today's questions, commands ("hide", "show only the bones") still go: they aren't questions.
    if (!v || over || paused || (quota && !mightBeCommand(v)) || (busy && waiting > 0)) return;
    if (p.loading !== null) {
      pending.current = v;
      setText('');
      return;
    }
    setText('');
    // Phones: the keyboard goes down so the model (and the answer) can be seen.
    if (phone) {
      input.current?.blur();
      sheet.go('half');
    }
    void ask.send(v, source);
  };
  const chip = (q: string, source: string) => {
    if (source === 'chip' || source === 'starter' || source === 'choose') ask.log(source, {label: q}, {turn: last?.turnId});
    submit(q, source);
  };
  const onTerm = (x: AskTerm) => {
    ask.log('term', {label: x.label}, {turn: last?.turnId});
    p.onTerm(x);
  };
  const onPin = (pin: string, mesh: string) => {
    ask.log('cite', {pin}, {turn: last?.turnId});
    p.onPin(pin, mesh);
  };
  const signIn = () => {
    ask.log('signin_click');
    p.onSignIn();
  };

  return (
    <m.section
      className={`ask-panel ${phone ? `is-phone is-${sheet.detent}` : ''} ${ask.needsSignIn ? 'is-locked' : ''}`}
      aria-label="Ask AnatomyGo"
      data-inset={phone ? 'bottom' : 'right'}
      data-inset-size={phone ? sheet.sizes[sheet.detent] : undefined}
      style={phone ? {height: sheet.height, bottom: sheet.kb} : undefined}
      onPointerDown={phone ? (e) => sheet.down(e, scroller.current) : undefined}
    >
      {phone && (
        <button type="button" className="ask-grab" aria-label={`Resize Ask (${sheet.detent === 'peek' ? 'small' : sheet.detent === 'half' ? 'half' : 'full'} height)`} onClick={sheet.cycle} onKeyDown={sheet.key}>
          <span className="grab" aria-hidden="true" />
        </button>
      )}
      {phone && sheet.detent === 'peek' && (
        <button type="button" className="ask-peek" onClick={() => sheet.go('half')} aria-label="Open Ask AnatomyGo">
          <span className="ask-tuck-ic">
            <MessageCircle size={16} aria-hidden="true" />
          </span>
          <span className="ask-tuck-main">
            <span className="ask-tuck-t">{peekLine(last, streaming)}</span>
            {last && last.terms.length > 0 && <span className="t-meta">{last.terms.slice(0, 3).map((x) => x.text).join(', ')}</span>}
          </span>
          <ChevronUp size={18} aria-hidden="true" />
        </button>
      )}
      <header className="ask-h">
        <span className="ask-title">Ask AnatomyGo</span>
        <Beta />
        <span className="ask-flex" />
        {!phone && ask.turns.length > 0 && (
          <button type="button" className="ask-icon" aria-label="New question" title="New question" onClick={ask.clear}>
            <Plus size={16} />
          </button>
        )}
        <button type="button" className="ask-icon" aria-label="Close" onClick={p.onClose}>
          <X size={16} />
        </button>
      </header>
      <p className="ask-sr" aria-live="polite">
        {announce}
      </p>
      <div className="ask-b" ref={scroller}>
        {!ask.turns.length && (
          <div className="ask-empty">
            {paused ? (
              <Notice tone="calm" icon={<Pause size={16} />} title="Ask is paused for now">
                <p className="ask-note-b">Search, pins and the model still work.</p>
              </Notice>
            ) : (
              <>
                <p className="ask-a">{p.loading !== null ? 'Ask about any part once the anatomy is ready.' : p.subject ? `Ask anything about the ${p.subject.name.toLowerCase()}, or any other part.` : 'Ask about any part of the body. It’s shown on the model as it’s explained.'}</p>
                <div className="ask-sug">
                  {STARTERS.map((s) => (
                    <button key={s} type="button" className="ask-chip" onClick={() => chip(s, 'starter')}>
                      {s}
                    </button>
                  ))}
                </div>
                {p.loading !== null && (
                  <div className="ask-loading">
                    <span className="t-meta">Preparing the anatomy</span>
                    <span className="t-meta">{Math.round(p.loading)}%</span>
                    <span className="ask-bar">
                      <i style={{width: `${p.loading}%`}} />
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {ask.turns.map((t) => (
          <TurnView key={t.id} t={t} ask={ask} last={t === last} onTerm={onTerm} onPin={onPin} onChip={chip} onQuizShow={p.onQuizShow} onKeepExploring={p.onClose} onSignIn={signIn} />
        ))}
      </div>
      {!quota && (
        <footer className="ask-f">
          {p.subject && (
            <div className="ask-ctx-row">
              <span className="t-meta">Asking about</span>
              <span className="ask-ctx">
                <span className="ask-dot" style={{background: p.subject.color}} aria-hidden="true" />
                <span className="ask-ctx-name">{p.subject.name}</span>
              </span>
            </div>
          )}
          {/* Signed in: the count from 3 left. Signed out: no number, only the way to more once today's are used. */}
          {left !== null && !streaming && last?.signedIn && left <= LOW_LEFT && <p className="ask-left">{left === 0 ? 'No questions left today' : `${left} question${left === 1 ? '' : 's'} left today`}</p>}
          {ask.needsSignIn &&
            // Signed out and today's questions used: the way to more (no number is said). When the last answer already
            // shows the sign-in card, its button is the one control. The composer stays, for commands.
            last?.failure?.kind !== 'signin' && (
              <div className="ask-locked">
                <p className="ask-limit-t">Sign in to keep asking</p>
                <p className="ask-note-b">It’s free. The model, pins, peel and search keep working without it.</p>
                <button type="button" className="ask-btn ask-btn-wide is-accent" onClick={signIn}>
                  <LogIn size={15} aria-hidden="true" />
                  Sign in
                </button>
              </div>
            )}
          <form
            className={`ask-cmp ${over ? 'is-over' : ''}`}
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <textarea
              ref={input}
              rows={1}
              value={text}
              disabled={paused}
              onFocus={() => {
                if (phone) sheet.go('full');
              }}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={paused ? 'Ask is paused' : ask.needsSignIn || quota ? 'Commands still work, like “hide”' : ask.turns.length ? 'Ask a follow-up' : p.subject ? `Ask about the ${p.subject.name.toLowerCase()}` : 'Ask a question'}
              aria-label="Ask a question"
              maxLength={LIMITS.question + 200}
              enterKeyHint="send"
            />
            {busy && waiting > 0 ? (
              <span className="ask-timer" aria-label={`You can ask again in ${Math.ceil(waiting / 1000)} seconds`}>
                {clock(waiting)}
              </span>
            ) : (
              <button type="submit" className="ask-send" aria-label="Send" disabled={!text.trim() || over || paused}>
                <ArrowUp size={16} />
              </button>
            )}
          </form>
          {!ask.needsSignIn && text.length >= COUNT_FROM && (
            <p className={`ask-count ${over ? 'is-over' : ''}`}>
              {text.length} / {LIMITS.question}
              {over ? ' · Shorten it to send' : ''}
            </p>
          )}
          <p className="t-meta ask-disc">AI can make mistakes. Check important facts.</p>
        </footer>
      )}
    </m.section>
  );
}

/** The Ask box on a structure card (design 2 / Phone 1): a field and three starter chips about that structure. */
export function AskBox({kind, onAsk}: {kind: string; onAsk: (q: string, source: string) => void}) {
  const [text, setText] = useState('');
  const noun = /muscle/i.test(kind) ? 'muscle' : /bone/i.test(kind) ? 'bone' : 'part';
  const chips = noun === 'muscle' ? ['What does it do?', 'Origin and insertion', 'What’s under it?'] : noun === 'bone' ? ['What is it for?', 'What attaches here?', 'What’s under it?'] : ['What does it do?', 'What’s under it?'];
  const go = (q: string, source: string) => {
    const v = q.trim();
    if (!v || v.length > LIMITS.question) return;
    setText('');
    onAsk(v, source);
  };
  return (
    <div className="ask-box">
      <form
        className="ask-cmp is-small"
        onSubmit={(e) => {
          e.preventDefault();
          go(text, 'card');
        }}
      >
        <MessageCircle size={16} className="ask-box-ic" aria-hidden="true" />
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Ask about this ${noun}`} aria-label={`Ask about this ${noun}`} maxLength={LIMITS.question} enterKeyHint="send" />
        <Beta />
        <button type="submit" className="ask-send" aria-label="Send" disabled={!text.trim()}>
          <ArrowUp size={16} />
        </button>
      </form>
      <div className="ask-sug">
        {chips.map((c) => (
          <button key={c} type="button" className="ask-chip" onClick={() => go(c, 'card_chip')}>
            {c}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Whether a search query reads as a question for the tutor rather than a name to find. */
export function looksLikeQuestion(q: string): boolean {
  const t = q.trim().toLowerCase();
  if (t.length < 6) return false;
  if (t.endsWith('?')) return true;
  if (/\b(vs|versus|compare|comparison|difference|between|kya|kaha|kahan|batao|dikhao)\b/.test(t)) return true;
  const words = t.split(/\s+/);
  if (words.length >= 5) return true;
  return words.length >= 2 && /^(what|whats|what's|where|how|why|which|who|when|show|explain|tell|describe|does|do|is|are|can|quiz|test|compare|difference|name|list|teach|help)$/.test(words[0]);
}
