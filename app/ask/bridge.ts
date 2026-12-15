/** The scene bridge: runs the tutor's actions on the model, one at a time, and reports what really happened as the
 * rows of "On the model". The rule from the designs: the panel never claims an action the viewer didn't confirm, so
 * each row comes from the viewer's own answer, and a failure becomes a row with "Try again", not a sentence.
 * page.tsx implements Viewer with the state it already has (search pick, Learn more, pins, scalpel, systems). */
import type {AskAction, AskScene, PinKind, SystemId} from '../../supabase/functions/_shared/ask/contract';

export interface Viewer {
  /** The model has loaded enough to move. */
  ready(): boolean;
  scene(): AskScene;
  /** "Right pectoralis major" for a set of meshes (the concept they make up, else the first mesh's name). */
  nameOf(ids: string[]): string;
  /** The same structure on the other side, if it has one. */
  otherSide(ids: string[]): string[] | null;
  /** `label` names the structure when its meshes make no single atlas row (the deltoid's three parts). */
  show(ids: string[], label?: string): void;
  isolate(ids: string[], label?: string): void;
  /** The parts now in front where these parts are on screen (peeled ones skipped), nearest first. */
  probe(ids: string[]): string[];
  /** A tap quiz: nothing selected (the answer isn't highlighted), the camera on the area, the target not peeled. */
  quiz(ids: string[]): void;
  ghost(on: boolean): void;
  only(systems: SystemId[]): void;
  peel(ids: string[]): void;
  restore(ids: string[]): void;
  reset(): void;
  /** Opens a mesh's pins; resolves once they have loaded: how many show, and the pin it opened if just one kind. */
  openPins(mesh: string, kinds: PinKind[]): Promise<{count: number; opened: {id: string; label: string} | null} | null>;
  /** Opens one pin (camera turns to it); null when it isn't among the mesh's published pins. */
  openPin(mesh: string, pin: string): Promise<{label: string} | null>;
}

export interface Row {
  key: string;
  tone: 'ok' | 'info' | 'fail';
  text: string;
  link?: {label: string; run: () => void};
}

const SYSTEM_WORDS: Record<string, string> = {skeletal: 'bones', muscular: 'muscles', arterial: 'arteries', venous: 'veins', nervous: 'nerves', integumentary: 'skin', connective: 'ligaments', cardiac: 'heart', respiratory: 'lungs and airways', digestive: 'digestive organs', urinary: 'urinary organs', reproductive: 'reproductive organs', endocrine: 'glands', lymphatic: 'lymphatics', sensory: 'eyes and ears'};
const ORGANS: SystemId[] = ['cardiac', 'respiratory', 'digestive', 'urinary', 'reproductive', 'endocrine', 'lymphatic', 'sensory'];
/** The systems as words, the organs as one word when they are all there: "muscles", "organs", "nerves and arteries". */
const systemWords = (systems: SystemId[]) => {
  const all = ORGANS.every((s) => systems.includes(s));
  const words = [...(all ? ['organs'] : []), ...systems.filter((s) => !(all && ORGANS.includes(s))).map((s) => SYSTEM_WORDS[s] ?? s)];
  return words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
};
/** What switching to `systems` does, said the short way: "Hid the muscles", "Added the organs", "Showing only bones". */
export const systemsRow = (before: SystemId[], systems: SystemId[]) => {
  const added = systems.filter((s) => !before.includes(s));
  const removed = before.filter((s) => !systems.includes(s));
  if (systems.length > 3 && removed.length && !added.length) return `Hid the ${systemWords(removed)}`;
  if (before.length && added.length && !removed.length) return `Added the ${systemWords(added)}`;
  return `Showing only ${systemWords(systems)}`;
};
/** "Insertion: lateral lip of …" → "Insertion"; a landmark keeps its name. */
const pinName = (label: string) => label.split(':')[0].trim();
/** "Deltoid (right)" → "Right deltoid": the panel's way of naming a structure. */
export const plainName = (label: string) => {
  const m = label.match(/^(.*) \((left|right)\)$/);
  const s = m ? `${m[2]} ${m[1].charAt(0).toLowerCase()}${m[1].slice(1)}` : label;
  return s.replace(/ and (\w)/g, (_, c: string) => ` and ${c}`).replace(/^./, (c) => c.toUpperCase());
};
/** "Biceps brachii (left) and Triceps brachii (left)" → "Left biceps brachii and left triceps brachii". */
export const displayName = (label: string) =>
  label
    .split(' and ')
    .map((x, i) => (i ? plainName(x).replace(/^./, (c) => c.toLowerCase()) : plainName(x)))
    .join(' and ');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Time for the camera to settle after a move, so the words come after the picture (Focus transition spec: 0.8 s). */
const SETTLE = 800;

/** Runs one action and returns its rows. `pinLabels` are the labels the answer cited, for naming a pin that failed. */
export async function runAction(v: Viewer, a: AskAction, pinLabels: Map<string, string>, opts: {sideRow: boolean; retry: (a: AskAction) => void}): Promise<Row[]> {
  const key = `${a.type}-${Math.random().toString(36).slice(2, 8)}`;
  const moved = async () => {
    if (!reduced()) await sleep(SETTLE);
  };
  const nameOf = (ids: string[], label?: string) => (label ? displayName(label) : v.nameOf(ids));
  const side = (ids: string[], label?: string): Row[] => {
    if (!opts.sideRow || label?.includes(' and ')) return [];
    const name = nameOf(ids, label);
    const which = /\bright\b/i.test(name) ? 'Right' : /\bleft\b/i.test(name) ? 'Left' : null;
    const other = which && v.otherSide(ids);
    if (!which || !other) return [];
    return [{key: `${key}-side`, tone: 'ok', text: `${which} side`, link: {label: `Show ${which === 'Right' ? 'left' : 'right'}`, run: () => v.show(other)}}];
  };
  switch (a.type) {
    case 'show':
      v.show(a.ids, a.label);
      await moved();
      return [{key, tone: 'ok', text: `Zoomed to ${nameOf(a.ids, a.label)}`}, ...side(a.ids, a.label)];
    case 'isolate':
      v.isolate(a.ids, a.label);
      await moved();
      return [{key, tone: 'ok', text: `Opened ${nameOf(a.ids, a.label)} on ${a.label?.includes(' and ') ? 'their' : 'its'} own`}, ...side(a.ids, a.label)];
    case 'ghost':
      v.ghost(a.on);
      return [{key, tone: 'ok', text: a.on ? 'Neighbours kept faint for context' : 'Neighbours hidden'}];
    case 'only': {
      const before = v.scene().visible;
      v.only(a.systems);
      await moved();
      return [{key, tone: 'ok', text: systemsRow(before, a.systems)}];
    }
    case 'peel': {
      const name = nameOf(a.ids, a.label);
      v.peel(a.ids);
      const rows: Row[] = [{key, tone: 'ok', text: `Peeled ${name}`, link: {label: 'Put it back', run: () => v.restore(a.ids)}}];
      // What the peel uncovered, as the viewer sees it (the design's "Labelled what's now in view").
      await sleep(reduced() ? 50 : 600 + 450 * Math.min(4, a.ids.length - 1));
      const gone = new Set([...a.ids, ...v.scene().peeled]);
      const seen = [...new Set(v.probe(a.ids).filter((id) => !gone.has(id)).map((id) => v.nameOf([id])))].slice(0, 3);
      if (seen.length) rows.push({key: `${key}-seen`, tone: 'ok', text: `Now in view: ${seen.join(', ')}`});
      return rows;
    }
    case 'restore':
      v.restore(a.ids);
      return [{key, tone: 'ok', text: `Put back ${a.label ?? v.nameOf(a.ids)}`}];
    case 'reset':
      v.reset();
      await moved();
      return [{key, tone: 'ok', text: 'Back to the whole body'}];
    case 'pins': {
      const got = await v.openPins(a.id, a.kinds);
      if (!got) return [{key, tone: 'fail', text: `Couldn’t open the pins of ${nameOf([a.id], a.label)}`, link: {label: 'Try again', run: () => opts.retry(a)}}];
      if (!got.count) return [{key, tone: 'info', text: `No pins yet for ${nameOf([a.id], a.label)}`}];
      if (got.opened) return [{key, tone: 'ok', text: `Selected the ${pinName(got.opened.label)} pin`}];
      const kinds = a.kinds.includes('all') ? '' : `${a.kinds.join(' and ')} `;
      return [{key, tone: 'ok', text: `Showing the ${kinds}pins`}];
    }
    case 'orbit': {
      const got = await v.openPin(a.mesh, a.pin);
      await moved();
      const label = got?.label ?? pinLabels.get(a.pin);
      if (!got) return [{key, tone: 'fail', text: `Couldn’t open the ${label ? `${pinName(label)} ` : ''}pin`, link: {label: 'Try again', run: () => opts.retry(a)}}];
      return [{key, tone: 'ok', text: `Selected the ${pinName(got.label)} pin`}];
    }
    case 'quiz':
      v.quiz(a.ids);
      await moved();
      return [{key, tone: 'ok', text: 'Cleared the selection for the quiz'}];
  }
}

/** Runs actions strictly one after another; `cancel()` drops the rest (a drag on the model, a new question). */
/** `sideOnce(ids)`: whether to add the "Right side · Show left" row for this structure (once per structure a conversation). */
export function actionQueue(v: Viewer, onRows: (rows: Row[]) => void, onIdle: () => void, pinLabels: () => Map<string, string>, sideOnce: (ids: string[]) => boolean = () => true) {
  const queue: AskAction[] = [];
  let busy = false;
  let cancelled = false;
  let structureSeen = false;
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (queue.length && !cancelled) {
      const a = queue.shift()!;
      const first = !structureSeen && (a.type === 'show' || a.type === 'isolate') && sideOnce(a.ids);
      if (first) structureSeen = true;
      try {
        const rows = await runAction(v, a, pinLabels(), {sideRow: first, retry: (again) => push(again)});
        if (!cancelled && rows.length) onRows(rows);
      } catch {
        if (!cancelled) onRows([{key: `err-${Date.now()}`, tone: 'fail', text: 'Couldn’t show it on the model this time'}]);
      }
    }
    busy = false;
    if (!cancelled) onIdle();
  };
  const push = (a: AskAction) => {
    queue.push(a);
    void pump();
  };
  return {
    push,
    idle: () => !busy && !queue.length,
    cancel: () => {
      cancelled = true;
      queue.length = 0;
    },
  };
}
