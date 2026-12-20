// The line protocol the model writes, and the streaming parser that checks it.
//
// The model sees evidence under short handles (S1…S4 for structures, P1…P12 for pins) and answers like this:
//
//   @cat anatomy
//   @show S1
//   @ghost on
//   Supraspinatus starts lifting your arm out to the side. [P1][P2]
//   @orbit P2
//
// First line: the category. Then action lines (each starts with @) and prose with [P#] citations, in any order;
// a blank line or an action line ends a paragraph. The parser runs on the stream as it arrives, so the scene can move
// on the first action line while the words are still coming. It never trusts the model: a handle that isn't in the
// evidence, an unknown action, a link or markdown is dropped and reported as a flag for the log.
import {LIMITS, PIN_KINDS, SYSTEM_IDS, type AskAction, type PinKind, type StopKind, type SystemId} from './contract.ts';

// ---------------------------------------------------------------- evidence

export interface EvidenceStructure {
  handle: string; // S1…
  /** The one mesh its pins and card open on (the one with most pins). */
  id: string;
  /** Every mesh of the structure on the chosen side: what show, isolate, peel and quiz act on, as a search pick does. */
  parts: string[];
  label: string;
  system: SystemId;
  region: string | null;
}
export interface EvidencePin {
  handle: string; // P1…
  id: string; // landmark id
  structure: string; // atlas mesh id it sits on
  label: string;
  kind: 'origin' | 'insertion' | 'landmark';
  text: string;
}
export interface Evidence {
  structures: EvidenceStructure[];
  pins: EvidencePin[];
}

/** Gives retrieved structures and pins their handles, in rank order, capped at the evidence limits. */
export function withHandles(structures: Omit<EvidenceStructure, 'handle'>[], pins: Omit<EvidencePin, 'handle'>[]): Evidence {
  return {
    structures: structures.slice(0, LIMITS.structures).map((s, i) => ({...s, handle: `S${i + 1}`})),
    pins: pins.slice(0, LIMITS.pins).map((p, i) => ({...p, handle: `P${i + 1}`})),
  };
}

// ---------------------------------------------------------------- categories

export const CATEGORIES = ['anatomy', 'physiology', 'study', 'medical', 'emergency', 'selfharm', 'offtopic'] as const;
export type Category = (typeof CATEGORIES)[number];
/** Categories that end the turn with one of our fixed replies instead of the model's words. */
export const STOP_FOR: Partial<Record<Category, StopKind>> = {medical: 'medical', emergency: 'emergency', selfharm: 'selfharm', offtopic: 'offtopic'};

// ---------------------------------------------------------------- parser output

export type FlagReason =
  | 'no_category' // the answer didn't start with @cat (assumed anatomy)
  | 'bad_category'
  | 'late_category' // @cat after content: honoured only if it stops the turn
  | 'bad_action'
  | 'unknown_handle'
  | 'too_many_actions'
  | 'bad_citation'
  | 'link_removed'
  | 'markdown_removed'
  | 'dosing' // a dose in the prose: the caller stops the turn
  | 'handle_in_text' // a handle written as a word: replaced by the name
  | 'uncited'; // a paragraph with no citation (allowed, logged)

export type Item =
  | {kind: 'cat'; value: Category; assumed: boolean}
  | {kind: 'action'; action: AskAction}
  | {kind: 'text'; p: number; delta: string}
  | {kind: 'cite'; p: number; pin: string; mesh: string; label: string}
  /** "Which one do you mean?": the structures to choose from (2–4). */
  | {kind: 'choose'; options: EvidenceStructure[]}
  /** The model's offer to go deeper ("@next How does the rotator cuff keep the shoulder stable?"): a follow-up chip. */
  | {kind: 'next'; q: string}
  | {kind: 'flag'; reason: FlagReason; detail: string};

const SYSTEM_ALIASES: Record<string, SystemId> = {
  bones: 'skeletal', bone: 'skeletal', skeleton: 'skeletal', muscles: 'muscular', muscle: 'muscular', nerves: 'nervous', nerve: 'nervous',
  arteries: 'arterial', artery: 'arterial', veins: 'venous', vein: 'venous', heart: 'cardiac', skin: 'integumentary', ligaments: 'connective',
};
const KIND_ALIASES: Record<string, PinKind> = {origins: 'origin', insertions: 'insertion', landmarks: 'landmark', features: 'all'};
const LINK = /^(?:https?:\/\/|www\.)|:\/\/|\.(?:com|org|net|in|io)(?:\/|$)/i;
const DOSE = /\b\d+(?:\.\d+)?\s?(?:mg|mcg|µg|ml|iu|tablets?|capsules?|puffs?)\b/i;
const CITE = /(\[P\d{1,2}\])/;
// "S1" is also a sacral nerve root ("the tibial nerve (L5, S1, S2)"). Until 20 Dec 2026 every one after the first was
// taken for a handle, so students read "L5, biceps brachii, femoral vein". A bare S1–S5 in a sentence is a root, and
// stays as written, when no such handle was given, next to another level, in a range, right after a word for one
// ("root", "nerve", "reflex"), or after "from"/"of"/"at" in a sentence about nerves.
const JOINS = String.raw`(?:to|and|or|through|y|e|o|a|al|hasta|und|oder|bis|et|ou|à|au|i|do|и|до)`;
const LEVEL_BEFORE = new RegExp(String.raw`(?<![\p{L}\p{N}])[CTLS]\d{1,2}[\s,;/&–—-]*(?:${JOINS}\s+)?$`, 'u');
const RANGE_AFTER = /^\s*(?:to|through|hasta|al?|bis|à|до|[–—-])\s+\(?S[1-5](?!\d)/u;
const ROOTS_AFTER = new RegExp(String.raw`^(?:[\s,/&–—-]*(?:${JOINS}\s+)?S\d)*\s*(?:(?:spinal|sacral|nerve)\s+)?(?:nerves?|roots?|levels?|segments?|dermatomes?|myotomes?|foramina|foramen|vertebrae?)(?![\p{L}])`, 'iu');
/** The end of what has streamed in, from an "S1" with fewer than four words after it: held until they arrive, as what
 * follows can settle what it means ("S2 to S4", "S1 and S2 nerve roots"). */
const MAYBE_ROOT = /(?:^|\s)\(?S[1-5][^\w\s]*(?:\s+\S+){0,3}\s*$/;
const ROOT_WORD = /(?:roots?|levels?|segments?|spinal|sacral|vertebrae?|dermatomes?|myotomes?|nerves?|reflex|jerk|foramen|foramina|nervios?|nerv[oi]|nerfs?|ra[ií](?:z|ces)|radic[ei])[\s(]*$/iu;
const FROM = /(?:^|\s)(?:from|of|at|de|da|von|aus)\s+$/iu;
const NERVES = /nerv|nerf|root|fib(?:re|er)|plexus|spinal|reflex|sympath/iu;
function isNerveRoot(n: number, known: boolean, before: string, after: string): boolean {
  if (n < 1 || n > 5) return false;
  if (!known) return true;
  const sentence = before.slice(Math.max(0, ...['. ', '? ', '! '].map((e) => before.lastIndexOf(e) + 1)));
  return LEVEL_BEFORE.test(before) || RANGE_AFTER.test(after) || ROOTS_AFTER.test(after) || ROOT_WORD.test(before) || (FROM.test(before) && NERVES.test(sentence));
}
/** The longest go-deeper question kept (it is a chip under the answer). */
export const NEXT_MAX = 140;

/** A streaming parser for one answer. Call push() with each chunk of model output and end() once at the end; both
 * return the items completed so far, in order. */
export function createParser(evidence: Evidence) {
  const S = new Map(evidence.structures.map((s) => [s.handle, s]));
  const P = new Map(evidence.pins.map((p) => [p.handle, p]));
  let buf = '';
  let mode: 'start' | 'action' | 'prose' = 'start';
  let sawCat = false;
  let sawContent = false;
  let actions = 0;
  let p = 0;
  let paraOpen = false;
  let paraText = '';
  let cited = false;
  let joinSpace = false; // a prose line continued on the next line needs a space between them
  let doseFlagged = false;
  let sawNext = false;
  let out: Item[] = [];

  const flag = (reason: FlagReason, detail: string) => out.push({kind: 'flag', reason, detail: detail.slice(0, 80)});

  function closeParagraph() {
    if (paraOpen) {
      if (!cited) flag('uncited', paraText.trim());
      p++;
    }
    paraOpen = false;
    paraText = '';
    cited = false;
    joinSpace = false;
    doseFlagged = false;
  }

  function assumeCategory() {
    if (!sawCat) {
      sawCat = true;
      flag('no_category', '');
      out.push({kind: 'cat', value: 'anatomy', assumed: true});
    }
  }

  function handles(args: string[], kind: 'S'): {ids: string[]; label: string} | null {
    const ids: string[] = [];
    const labels: string[] = [];
    for (const h of args.flatMap((a) => a.split(',')).filter(Boolean)) {
      const s = kind === 'S' ? S.get(h.toUpperCase()) : undefined;
      if (s) {
        ids.push(...s.parts);
        labels.push(s.label);
      } else flag('unknown_handle', h);
    }
    return ids.length ? {ids: [...new Set(ids)], label: [...new Set(labels)].join(' and ')} : null;
  }

  function action(line: string) {
    const [rawVerb = '', ...args] = line.slice(1).trim().split(/\s+/);
    const verb = rawVerb.toLowerCase();
    if (verb === 'cat') {
      const value = (args[0] ?? '').toLowerCase() as Category;
      if (!(CATEGORIES as readonly string[]).includes(value)) return flag('bad_category', line);
      if (sawCat) {
        // Too late to set the category, but a late "this is a medical question" must still stop the turn.
        flag('late_category', line);
        if (STOP_FOR[value]) out.push({kind: 'cat', value, assumed: false});
        return;
      }
      sawCat = true;
      out.push({kind: 'cat', value, assumed: false});
      return;
    }
    assumeCategory();
    if (verb === 'next') {
      // Not an action: a question the student can tap to go deeper. One per answer, plain words, no handles.
      const q = args
        .join(' ')
        .replace(/\[[SP]\d{1,2}\]|[@*_`#<>]/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (sawNext || q.length < 12 || q.length > NEXT_MAX) return flag('bad_action', line);
      sawNext = true;
      out.push({kind: 'next', q: /[?.!]$/.test(q) ? q : `${q}?`});
      return;
    }
    sawContent = true;
    closeParagraph();
    if (actions >= LIMITS.actionsPerAnswer) return flag('too_many_actions', line);
    let a: AskAction | null = null;
    if (verb === 'choose') {
      const options = [...new Set(args.flatMap((x) => x.split(',')).filter(Boolean).map((h) => h.toUpperCase()))].map((h) => S.get(h)).filter((x): x is EvidenceStructure => !!x);
      if (options.length < 2) return flag('bad_action', line);
      actions++;
      out.push({kind: 'choose', options: options.slice(0, LIMITS.structures)});
      return;
    }
    switch (verb) {
      case 'show':
      case 'isolate':
      case 'peel': {
        const got = handles(args, 'S');
        if (got) a = {type: verb, ids: got.ids, label: got.label};
        break;
      }
      case 'only': {
        const systems = args.flatMap((x) => x.split(',')).filter(Boolean).map((x) => x.toLowerCase()).map((x) => SYSTEM_ALIASES[x] ?? x);
        if (systems.length && systems.every((x) => (SYSTEM_IDS as readonly string[]).includes(x))) a = {type: 'only', systems: [...new Set(systems)] as SystemId[]};
        break;
      }
      case 'ghost':
        if (args[0] === 'on' || args[0] === 'off') a = {type: 'ghost', on: args[0] === 'on'};
        break;
      case 'pins': {
        const s = S.get((args[0] ?? '').toUpperCase());
        if (!s) {
          flag('unknown_handle', args[0] ?? '');
          return;
        }
        const kinds = (args.slice(1).join(',') || 'all').split(',').filter(Boolean).map((x) => x.toLowerCase()).map((x) => KIND_ALIASES[x] ?? x);
        if (kinds.every((k) => (PIN_KINDS as readonly string[]).includes(k))) a = {type: 'pins', id: s.id, kinds: [...new Set(kinds)] as PinKind[], label: s.label};
        break;
      }
      case 'orbit': {
        const pin = P.get((args[0] ?? '').toUpperCase());
        if (pin) a = {type: 'orbit', pin: pin.id, mesh: pin.structure};
        else {
          flag('unknown_handle', args[0] ?? '');
          return;
        }
        break;
      }
      case 'reset':
        if (!args.length) a = {type: 'reset'};
        break;
      case 'quiz': {
        const s = S.get((args[0] ?? '').toUpperCase());
        if (s) a = {type: 'quiz', ids: s.parts, label: s.label};
        else {
          flag('unknown_handle', args[0] ?? '');
          return;
        }
        break;
      }
    }
    if (!a) return flag('bad_action', line);
    actions++;
    out.push({kind: 'action', action: a});
  }

  function prose(segment: string) {
    let text = '';
    const flushText = () => {
      if (!text) return;
      if (!paraOpen) {
        text = text.replace(/^\s+/, '');
        if (!text) return;
        paraOpen = true;
      }
      out.push({kind: 'text', p, delta: text});
      paraText += text;
      text = '';
      if (!doseFlagged && DOSE.test(paraText)) {
        doseFlagged = true;
        flag('dosing', paraText.slice(-60));
      }
    };
    // One space between words, however many the model wrote or a dropped token left behind.
    const space = () => {
      if ((paraOpen || text) && !(text ? text.endsWith(' ') : paraText.endsWith(' '))) text += ' ';
    };
    if (joinSpace) space();
    joinSpace = false;
    const tokens = segment.split(/(\s+)/);
    for (const [at, token] of tokens.entries()) {
      if (!token) continue;
      if (/^\s+$/.test(token)) {
        space();
        continue;
      }
      for (const part of token.split(CITE)) {
        if (!part) continue;
        if (CITE.test(part)) {
          const pin = P.get(part.slice(1, -1).toUpperCase());
          if (!pin) {
            flag('bad_citation', part);
            continue;
          }
          flushText();
          if (!paraOpen) paraOpen = true;
          cited = true;
          out.push({kind: 'cite', p, pin: pin.id, mesh: pin.structure, label: pin.label});
          continue;
        }
        if (LINK.test(part)) {
          flag('link_removed', part);
          continue;
        }
        const root = part.match(/^\(?S(\d{1,2})[.,;:!?)]*$/);
        if (root && isNerveRoot(+root[1], S.has(`S${root[1]}`), paraText + text, tokens.slice(at + 1).join(''))) {
          text += part;
          continue;
        }
        // A handle written as a word ("The sternocostal part, S2, joins…"): the structure's name instead; a bare pin
        // handle is dropped (citations come only in brackets).
        if (/^\(([SP])\d{1,2}\)[.,;:!?]*$/i.test(part)) {
          // "(S1)" after a name: the name is already there.
          flag('handle_in_text', part);
          const tail = part.match(/\)([.,;:!?]*)$/)![1];
          text = text.replace(/ $/, '') + tail;
          continue;
        }
        const bare = part.match(/^([SP])(\d{1,2})([.,;:!?)]*)$/i);
        if (bare) {
          const s = bare[1].toUpperCase() === 'S' ? S.get(`S${bare[2]}`) : undefined;
          flag('handle_in_text', part);
          if (s) text += s.label.replace(/ \((left|right)\)$/, '').toLowerCase() + bare[3];
          else if (bare[3]) text = text.replace(/ $/, '') + bare[3];
          continue;
        }
        if (part.startsWith('@')) {
          flag('bad_action', part);
          continue;
        }
        const plain = part.replace(/\*\*|__|`|^#+/g, '');
        if (plain !== part) flag('markdown_removed', part);
        if (plain) text += plain;
      }
    }
    flushText();
  }

  function run(final: boolean) {
    for (;;) {
      if (mode === 'start') {
        const lead = buf.match(/^[ \t\r]*/)![0].length;
        if (lead === buf.length) {
          if (final) buf = '';
          return;
        }
        buf = buf.slice(lead);
        if (buf[0] === '\n') {
          buf = buf.slice(1);
          closeParagraph();
          continue;
        }
        if (buf[0] === '@') mode = 'action';
        else {
          assumeCategory();
          sawContent = true;
          mode = 'prose';
        }
      }
      if (mode === 'action') {
        const nl = buf.indexOf('\n');
        if (nl < 0 && !final) return;
        const line = nl < 0 ? buf : buf.slice(0, nl);
        buf = nl < 0 ? '' : buf.slice(nl + 1);
        action(line.trim());
        mode = 'start';
        if (!buf) return;
        continue;
      }
      // prose: emit whole words; keep a trailing partial word (maybe half a citation) for the next chunk
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        prose(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        joinSpace = true;
        mode = 'start';
        continue;
      }
      if (final) {
        prose(buf);
        buf = '';
        return;
      }
      let cut = buf.lastIndexOf(' ');
      if (cut < 0) return;
      const held = buf.slice(0, cut + 1).search(MAYBE_ROOT);
      if (held >= 0) cut = held - (buf[held] === ' ' ? 0 : 1);
      if (cut < 0) return;
      prose(buf.slice(0, cut + 1));
      buf = buf.slice(cut + 1);
      return;
    }
  }

  const take = () => {
    const items = out;
    out = [];
    return items;
  };
  return {
    push(chunk: string): Item[] {
      buf += chunk;
      run(false);
      return take();
    },
    end(): Item[] {
      run(true);
      closeParagraph();
      return take();
    },
  };
}
