/** Ask's entry points (app/ask/entry.ts): the toolbar button, the phone pill and the once-per-device "Now you can ask" card. */
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {m} from 'motion/react';
import {ArrowUp, MessageCircle} from 'lucide-react';
import {LIMITS} from '../../supabase/functions/_shared/ask/contract';
import {tween, reducedMotion} from '../motion';
import {Beta} from './panel';
import {INTRO_EXAMPLES} from './entry';
import './entry.css';

/** Desktop: the last control in the bottom toolbar. Mint, labelled, with the New dot until Ask is first opened here. */
export function AskTool({open, fresh, onToggle}: {open: boolean; fresh: boolean; onToggle: () => void}) {
  return (
    <>
      <span className="vsep" aria-hidden="true" />
      <button type="button" data-ask-tool="" className={`vbtn ask-tool ${open ? 'is-on' : ''}`} onClick={onToggle} aria-pressed={open} aria-label={open ? 'Close Ask AnatomyGo' : 'Ask AnatomyGo, the AI anatomy tutor (beta)'} title="Ask a question about the body">
        <MessageCircle size={16} aria-hidden="true" />
        <span>Ask</span>
        {fresh && !open && <span className="new-dot" aria-hidden="true" />}
      </button>
    </>
  );
}

/** Phone: waits above the bottom row once this device has met Ask. */
export function AskPill({onOpen}: {onOpen: () => void}) {
  return (
    <m.button type="button" className="ask-pill" onClick={onOpen} initial={{opacity: 0, y: 6}} animate={{opacity: 1, y: 0, transition: tween('out', 0.26)}} exit={{opacity: 0, transition: tween('in', 0.14)}}>
      <MessageCircle size={17} aria-hidden="true" />
      <span>Ask about any part</span>
      <Beta />
    </m.button>
  );
}

type Line = {d: string; w: number; h: number};

/** The launch card. Asking (typed or an example) hands the question to the panel; Later, Esc or a tap outside closes it.
 * Desktop draws a dashed line from the card to the toolbar's Ask button, which keeps its New dot. */
export function AskIntro({phone, onAsk, onLater}: {phone: boolean; onAsk: (q: string, source: 'intro' | 'intro_chip') => void; onLater: (method: string) => void}) {
  const [text, setText] = useState('');
  const card = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<Line | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        onLater('escape');
      }
    };
    addEventListener('keydown', key, {capture: true});
    return () => removeEventListener('keydown', key, {capture: true});
  }, [onLater]);
  // From just under the card, a little right of centre, curving down into the top of the toolbar button.
  useLayoutEffect(() => {
    if (phone) return;
    const draw = () => {
      const c = card.current?.getBoundingClientRect(),
        b = [...document.querySelectorAll<HTMLElement>('[data-ask-tool]')].find((e) => e.offsetParent !== null)?.getBoundingClientRect();
      if (!c || !b || b.top - c.bottom < 60) return setLine(null);
      const sx = c.left + c.width * 0.55, sy = c.bottom + 14, ex = b.left + b.width / 2, ey = b.top - 10, dx = ex - sx, dy = ey - sy;
      setLine({d: `M${sx},${sy} C${sx + dx * 0.15},${sy + dy * 0.45} ${ex - dx * 0.05},${ey - dy * 0.45} ${ex},${ey}`, w: innerWidth, h: innerHeight});
    };
    draw();
    const t = setTimeout(draw, 400); // after the card has settled
    addEventListener('resize', draw);
    return () => {
      clearTimeout(t);
      removeEventListener('resize', draw);
    };
  }, [phone]);
  const go = (q: string, source: 'intro' | 'intro_chip') => {
    const v = q.trim();
    if (!v || v.length > LIMITS.question) return;
    onAsk(v, source);
  };
  const still = reducedMotion();
  return (
    <div className={`ask-intro-layer ${phone ? 'is-phone' : ''}`}>
      <m.div className="ask-intro-scrim" initial={{opacity: 0}} animate={{opacity: 1, transition: tween('out', 0.3)}} onClick={() => onLater('outside')} />
      {line && (
        <svg className="ask-intro-line" width={line.w} height={line.h} viewBox={`0 0 ${line.w} ${line.h}`} aria-hidden="true">
          <m.path d={line.d} initial={still ? false : {opacity: 0}} animate={{opacity: 1, transition: tween('out', 0.4, 0.45)}} />
        </svg>
      )}
      <m.div ref={card} className="ask-intro" role="dialog" aria-labelledby="ask-intro-title" initial={still ? false : {opacity: 0, y: 10, scale: 0.985}} animate={{opacity: 1, y: 0, scale: 1, transition: tween('out', 0.32, 0.1)}}>
        <div className="ask-intro-h">
          <span className="ask-intro-icon"><MessageCircle size={20} aria-hidden="true" /></span>
          <h2 id="ask-intro-title" className="ask-intro-title">Now you can ask</h2>
          <Beta />
        </div>
        <form className="ask-cmp ask-intro-cmp" onSubmit={(e) => { e.preventDefault(); go(text, 'intro'); }}>
          <MessageCircle size={16} className="ask-box-ic" aria-hidden="true" />
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Where does the biceps insert?" aria-label="Ask a question about the body" maxLength={LIMITS.question} enterKeyHint="send" autoFocus={!phone} />
          <button type="submit" className="ask-send" aria-label="Send" disabled={!text.trim()}><ArrowUp size={16} /></button>
        </form>
        <div className="ask-intro-ex">
          {INTRO_EXAMPLES.map((q) => (
            <button key={q} type="button" className="ask-chip" onClick={() => go(q, 'intro_chip')}>{q}</button>
          ))}
        </div>
        <button type="button" className="ask-intro-later" onClick={() => onLater('later')}>Later</button>
      </m.div>
    </div>
  );
}
