/** The Ask sheet on phones: three resting heights, dragged by its handle and header (and by the content when the
 * content is at its top), springing between them with the site's sheet spring, like the structure card.
 *   peek: one line (what is happening, or the answer's start) so the model has the screen;
 *   half: the answer and the composer, the model above (the default);
 *   full: the conversation and the composer, for reading back or typing (and while the keyboard is up).
 * The camera frames the model in the space above the sheet once it settles (onRest → the scene's frame key). */
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {animate, useMotionValue} from 'motion/react';
import {spring} from '../motion';

export type Detent = 'peek' | 'half' | 'full';
const ORDER: Detent[] = ['peek', 'half', 'full'];
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The visible viewport and the on-screen keyboard's height (iOS and Android lay the keyboard over the page). */
function useViewport(active: boolean) {
  const [vp, setVp] = useState({h: typeof innerHeight === 'number' ? innerHeight : 800, kb: 0});
  useEffect(() => {
    if (!active) return;
    const vv = window.visualViewport;
    const fit = () => setVp({h: innerHeight, kb: vv ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0});
    fit();
    addEventListener('resize', fit);
    vv?.addEventListener('resize', fit);
    vv?.addEventListener('scroll', fit);
    return () => {
      removeEventListener('resize', fit);
      vv?.removeEventListener('resize', fit);
      vv?.removeEventListener('scroll', fit);
    };
  }, [active]);
  return vp;
}

function useSafeBottom(active: boolean) {
  const [safe, setSafe] = useState(0);
  useLayoutEffect(() => {
    if (!active) return;
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;height:env(safe-area-inset-bottom);visibility:hidden';
    document.body.appendChild(probe);
    setSafe(probe.offsetHeight);
    probe.remove();
  }, [active]);
  return safe;
}

export function useSheet(phone: boolean, onRest?: (h: number) => void) {
  const {h: vh, kb} = useViewport(phone);
  const safe = useSafeBottom(phone);
  const avail = vh - kb;
  const sizes: Record<Detent, number> = {
    peek: 76 + safe,
    half: Math.round(Math.max(320, avail * 0.48)),
    full: Math.round(Math.min(avail - 56, avail * 0.92)),
  };
  const [detent, setDetentState] = useState<Detent>('half');
  // With the keyboard up there is no room for half: the sheet stands on the keyboard at full height.
  const resting: Detent = kb > 80 ? 'full' : detent;
  const target = sizes[resting];
  const height = useMotionValue(0);
  const dragging = useRef(false);
  const go = (d: Detent) => setDetentState(d);

  useEffect(() => {
    if (!phone) return;
    if (!height.get() || reduced()) {
      height.set(target);
      return;
    }
    if (!dragging.current) animate(height, target, spring.sheet);
  }, [phone, target]);
  useEffect(() => {
    if (phone) onRest?.(Math.round(target / 8) * 8);
  }, [phone, target]);

  const gesture = useRef<{y0: number; x0: number; h0: number; handle: boolean; on: boolean; trail: {y: number; t: number}[]} | null>(null);
  /** onPointerDown on the sheet. `scroller`: the answers' scroll box (a drag there is a scroll once it can scroll). */
  const down = (e: React.PointerEvent, scroller: HTMLElement | null) => {
    if (!phone || e.button > 0) return;
    const el = e.target as Element;
    if (el.closest('textarea,input,button:not(.ask-grab),a,[role=radio]')) return;
    const handle = !!el.closest('.ask-grab,.ask-h,.ask-peek');
    if (!handle && scroller && scroller.scrollTop > 0) return;
    gesture.current = {y0: e.clientY, x0: e.clientX, h0: height.get(), handle, on: false, trail: [{y: e.clientY, t: performance.now()}]};
    // Follow this pointer until it lifts, wherever it goes (a flick leaves the sheet within its first move).
    const id = e.pointerId;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId === id) move(ev);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      removeEventListener('pointermove', onMove, true);
      removeEventListener('pointerup', onUp, true);
      removeEventListener('pointercancel', onUp, true);
      up();
    };
    addEventListener('pointermove', onMove, true);
    addEventListener('pointerup', onUp, true);
    addEventListener('pointercancel', onUp, true);
  };
  const move = (e: PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const dy = e.clientY - g.y0;
    const dx = e.clientX - g.x0;
    if (!g.on) {
      if (Math.abs(dy) < 6 && Math.abs(dx) < 6) return;
      if (Math.abs(dx) > Math.abs(dy)) {
        gesture.current = null; // a sideways swipe (the chips) is not a resize
        return;
      }
      // On the answers, pulling up a sheet that is already full scrolls them.
      if (!g.handle && resting === 'full' && dy < 0) {
        gesture.current = null;
        return;
      }
      g.on = true;
      dragging.current = true;
    }
    // The finger's path over the last 100 ms gives the flick speed (phones bundle touch moves, so two points lie).
    const now = performance.now();
    g.trail.push({y: e.clientY, t: now});
    while (g.trail.length > 2 && now - g.trail[0].t > 100) g.trail.shift();
    // A little give past the ends, so the edge is felt rather than hit.
    const raw = g.h0 - dy;
    const lo = sizes.peek;
    const hi = sizes.full;
    height.set(raw < lo ? lo - (lo - raw) * 0.25 : raw > hi ? hi + (raw - hi) * 0.25 : raw);
  };
  const up = () => {
    const g = gesture.current;
    gesture.current = null;
    if (!g?.on) return;
    dragging.current = false;
    // The click that ends a drag must not press a chip.
    const stop = (ev: Event) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    addEventListener('click', stop, {capture: true, once: true});
    setTimeout(() => removeEventListener('click', stop, {capture: true}), 0);
    const h = height.get();
    const a = g.trail[0];
    const b = g.trail[g.trail.length - 1];
    const v = b.t - a.t > 0 ? ((b.y - a.y) / (b.t - a.t)) * 1000 : 0;
    // A flick carries on to the next height past the finger, the way it was going; a slow release settles at the nearest.
    let next: Detent;
    if (v > 350) next = [...ORDER].reverse().find((d) => sizes[d] < h - 8) ?? 'peek';
    else if (v < -350) next = ORDER.find((d) => sizes[d] > h + 8) ?? 'full';
    else next = nearest(h);
    if (kb > 80 && next !== 'full') (document.activeElement as HTMLElement | null)?.blur?.();
    setDetentState(next);
    animate(height, sizes[next], reduced() ? {duration: 0} : {...spring.sheet, velocity: -v});
  };
  const nearest = (h: number): Detent => ORDER.reduce((best, d) => (Math.abs(sizes[d] - h) < Math.abs(sizes[best] - h) ? d : best), 'half' as Detent);
  /** The handle as a button: a tap (or Enter) steps up, wrapping from full to peek; arrow keys step up and down. */
  const cycle = () => go(resting === 'peek' ? 'half' : resting === 'half' ? 'full' : 'peek');
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      go(ORDER[Math.min(2, ORDER.indexOf(resting) + 1)]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      go(ORDER[Math.max(0, ORDER.indexOf(resting) - 1)]);
    }
  };
  return {detent: resting, go, height, down, cycle, key, kb, sizes};
}
