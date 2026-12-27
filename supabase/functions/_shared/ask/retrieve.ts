// Retrieval: from a question and the scene to the evidence the model may use (S1…S4 structures, P1…P12 pins).
//
// It runs in memory on the knowledge pack, with the search box's own word rules (app/search/text.ts) and everyday
// names (app/search-terms.ts), so "kneecap", "lungs" and "supraspinatus muscle" mean the same here as in search.
// Steps (docs/ask/README.md › Retrieval):
//  1. find names in the question: the longest run of words that is a structure name, an everyday name or a pin label;
//  2. if nothing is named, a typo fix on single words (the search box's own correction);
//  3. if still nothing, or the question says "it"/"this", the scene (open pin, selected structure), then the last
//     question;
//  4. an attachment question about a bone or a bone feature adds the muscles whose pins name it;
//  5. up to 4 structures, each on one side (the side typed, else the side on screen, else right);
//  6. up to 12 of their pins, named ones first, then by the kind asked about and by shared words.
// Nothing outside the returned evidence can appear in the answer: the parser drops any other handle.
import type {Entry} from '../../../../app/search/atlas-index.ts';
import {conceptFor} from '../../../../app/search/atlas-index.ts';
import {match} from '../../../../app/search/match.ts';
import {clean, isFiller, nameWords, singular, type Side} from '../../../../app/search/text.ts';
import {aliasesFor} from '../../../../app/search-terms.ts';
import {LIMITS, type AskRequest} from './contract.ts';
import {GENERIC, type Pack, type PackPin} from './pack.ts';
import {withHandles, type Evidence, type EvidencePin, type EvidenceStructure} from './protocol.ts';

/** Words that never name a structure on their own: question words, verbs of studying, and the words of the intents. */
const STOP = new Set(
  `what whats which where when why how who whom is are was were be been being do does did done can could should would will shall may might must
 the a an of in on at to from for with without by about into onto over under between among through during before after above below near
 and or but not no yes if then than so as also too very more most less least much many some any all each every both either neither
 i me my mine we us our you your he him his she her it its they them their this that these those there here
 tell explain describe show give list name define definition meaning mean means difference differences compare comparison vs versus
 please help know understand learn study exam question answer simple simply short brief detail details example examples
 function functions role roles action actions job work works purpose use used uses important importance happen happens
 origin origins insertion insertions attach attaches attached attachment attachments arise arises arising originate originates inserts insert
 supply supplies supplied innervation innervated innervate blood structure structures part parts located location find see like look lie lies sit sits
 move moves movement movements lift lifts raise raises bend bends straighten turn turns help helps
 quiz test zoom thickness other opposite side sides both one ones now again too also make makes made form forms formed
 only start over out whole hello hi hey thanks thank ok okay model ai removed remove peel peeled cut layer layers next
 kya hai hain karta karti karte kaha kahan ka ki ke ko mein me se aur batao dikhao kaise kyu kyon hota hoti yeh ye woh wo iska uska kaun konsa`.split(/\s+/),
);
const SEEK = new Set(['show', 'where', 'wheres', 'find', 'locate', 'see', 'point', 'display', 'dikhao']);
const DEICTIC = new Set(['it', 'its', 'this', 'that', 'these', 'those', 'they', 'them', 'here']);
/** Names of muscle groups the atlas has no row for, as the muscles in them. */
const GROUPS: Record<string, string[]> = {
  'rotator cuff': ['supraspinatus', 'infraspinatus', 'teres minor', 'subscapularis'],
  'rotator cuff muscle': ['supraspinatus', 'infraspinatus', 'teres minor', 'subscapularis'],
  quadricep: ['rectus femoris', 'vastus lateralis', 'vastus medialis', 'vastus intermedius'],
  'quadricep femori': ['rectus femoris', 'vastus lateralis', 'vastus medialis', 'vastus intermedius'],
  hamstring: ['biceps femoris', 'semitendinosus', 'semimembranosus'],
  intestine: ['small intestine', 'large intestine'],
  gut: ['small intestine', 'large intestine'],
  bowel: ['small intestine', 'large intestine'],
  // Whole organs the atlas holds only as their parts, and "disc" for what it spells "disk".
  penis: ['corpus cavernosum of penis', 'corpus spongiosum of penis', 'glans penis'],
  disc: ['intervertebral disk'],
  'intervertebral disc': ['intervertebral disk'],
  'spinal disc': ['intervertebral disk'],
  'slipped disc': ['intervertebral disk'],
  'herniated disc': ['intervertebral disk'],
  'shoulder muscle': ['deltoid', 'supraspinatus', 'infraspinatus', 'teres minor'],
  'arm muscle': ['biceps brachii', 'brachialis', 'coracobrachialis', 'triceps brachii'],
  'chest muscle': ['pectoralis major', 'pectoralis minor', 'serratus anterior'],
  'muscle chest': ['pectoralis major', 'pectoralis minor', 'serratus anterior'],
  'muscle arm': ['biceps brachii', 'brachialis', 'coracobrachialis', 'triceps brachii'],
  'muscle shoulder': ['deltoid', 'supraspinatus', 'infraspinatus', 'teres minor'],
  // Joints the atlas has no row for, as the bones that make them.
  'elbow joint': ['humerus', 'radius', 'ulna'],
  'shoulder joint': ['humerus', 'scapula'],
  'knee joint': ['femur', 'tibia', 'patella'],
  'hip joint': ['hip bone', 'femur'],
  'ankle joint': ['tibia', 'fibula', 'talus'],
  'wrist joint': ['radius', 'scaphoid', 'lunate'],
};
const ORDINAL = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
const SPINE: Record<string, [string, number]> = {c: ['cervical', 7], t: ['thoracic', 12], l: ['lumbar', 5]};
/** "L4-L5 disc", "disc at L4/5" → the atlas name, which counts a disk by the vertebra above it. */
function diskName(whole: string, region: string, n: string): string {
  const [name, last] = SPINE[region];
  if (region === 'c' && n === '2') return 'intervertebral disk of axis';
  return ORDINAL[+n] && +n <= last && !(region === 'c' && +n < 3) ? `intervertebral disk of ${ORDINAL[+n]} ${name} vertebra` : whole;
}
/** Abbreviations and nicknames, written out before matching (questionWords), so every step sees the full name. */
const PHRASES: [RegExp, string | typeof diskName][] = [
  [/\b([ctl])(\d{1,2})(?: [ctls]?\d{1,2})? dis[ck]s?\b/g, diskName],
  [/\bdis[ck]s? (?:at |between |of )?([ctl])(\d{1,2})(?: (?:and )?[ctls]?\d{1,2})?\b/g, diskName],
  [/\basis\b/g, 'anterior superior iliac spine'],
  [/\baiis\b/g, 'anterior inferior iliac spine'],
  [/\bpsis\b/g, 'posterior superior iliac spine'],
  [/\bscm\b/g, 'sternocleidomastoid'],
  [/\bfunny bone\b/g, 'medial epicondyle of the humerus'],
  [/\bsix pack\b|\bsixpack\b/g, 'rectus abdominis'],
];
/** Words a cacheable question may contain besides the name and the intent ("what nerve supplies the deltoid"). */
const INTENT_WORDS = new Set(['muscle', 'muscles', 'bone', 'bones', 'nerve', 'nerves', 'artery', 'arteries', 'vein', 'veins', 'left', 'right']);
/** A word naming a kind of structure: "axillary nerve" must not become the axillary vein because the atlas lacks the
 * nerve. */
const KIND_WORD: Record<string, string> = {nerve: 'nervous', artery: 'arterial', vein: 'venous', muscle: 'muscular', bone: 'skeletal', organ: '', blood: '', system: ''};
/** Gym and lecture short forms, expanded only before a qualifier ("pec major", "glute med"), one word for one so the
 * word positions stay the same; on their own the everyday names (app/search-terms.ts) already know them. */
const SHORT: Record<string, string> = {pec: 'pectoralis', pecs: 'pectoralis', glute: 'gluteus', glutes: 'gluteus', delt: 'deltoid', tib: 'tibialis', ext: 'extensor', flex: 'flexor', lat: 'latissimus', lats: 'latissimus'};
const QUALIFIER = new Set(
  'major minor maximus medius minimus med max min longus brevis magnus anterior posterior superior inferior medial lateral deep superficial internal external greater lesser dorsi ant post'.split(' '),
);
const EXPAND: Record<string, string> = {med: 'medius', max: 'maximus', min: 'minimus', ant: 'anterior', post: 'posterior'};
/** Question words with the short forms expanded; the same positions as clean(text). */
export function questionWords(text: string): string[] {
  let joined = clean(text);
  for (const [re, to] of PHRASES) joined = joined.replace(re, to as string);
  const t = joined.split(' ').filter(Boolean);
  return t.map((w, i) => {
    if (SHORT[w] && QUALIFIER.has(t[i + 1] ?? '')) return SHORT[w];
    if (EXPAND[w] && SHORT[t[i - 1] ?? '']) return EXPAND[w];
    return w;
  });
}
/** "Clavicular head" is what students say; the atlas names the "clavicular part" (and the "sternocostal part"). */
const PART_WORDS: [RegExp, string][] = [
  [/\bsternal head\b/, 'sternocostal part'],
  [/\bhead\b/, 'part'],
];
/** Runs longer than this many words are never one name. */
const MAX_SPAN = 6;
/** A structure made of more meshes than this is a region or a system ("thorax", "human body"): kept only when it is
 * the only thing named. */
const HUGE = 150;

const WANT_ORIGIN = /\b(origin|origins|originates?|arises?|arising|starts?)\b/;
const WANT_INSERTION = /\b(insertions?|inserts?|ends?)\b/;
const ATTACH = /\b(attach\w*|origins?|insertions?|inserts?|arises?|originat\w*)\b/;

/** Intents an answer can be cached under: the question is only one structure's name plus one of these. */
const INTENTS: [string, RegExp][] = [
  ['attach', /\b(origin and insertion|insertion and origin|attachments?|attach\w*)\b/],
  ['origin', /\b(origins?|originates?|arises?)\b/],
  ['insertion', /\b(insertions?|inserts?)\b/],
  ['nerve', /\b(nerves?|innervat\w*)\b/],
  ['blood', /\b(blood|arter\w*)\b/],
  ['function', /\b(functions?|actions?|roles?|job|do|does)\b/],
  ['where', /\b(where|locat\w*|show|find|point)\b/],
  ['what', /\b(what|define|explain|tell|describe)\b|^[^ ]+$/],
];

export type Via = 'question' | 'scene' | 'history' | 'none';
export interface Retrieval {
  evidence: Evidence;
  /** Where the structures came from: named in the question, the scene, the last question, or nothing found. */
  via: Via;
  /** "function|<concept id>" when the question is a plain, cacheable one; the handler adds the prompt version. */
  intent: string | null;
  /** Structure names picked, in order, for the log. */
  names: string[];
  /** Phrases of the question that look like a name but matched nothing ("brachial plexus": the atlas has no nerves of
   * the limbs). Logged with the turn; they feed the pin and coverage queue, like search misses. */
  missing: string[];
  /** The missing names worth telling the model about (NOT IN ATLAS): all of them when nothing was found, else only
   * those the student asked to see or find ("show me libia" with the biceps open), never ordinary words ("pump"). */
  absent: string[];
  /** Names nothing matched while the evidence came from the scene or the last question ("Palmer's longus" with the
   * supinator selected): worth a second look (lookup.ts) before answering about what is on screen instead. */
  unsure: string[];
  /** The student asked for the other side (the side now in EVIDENCE) or for both sides. */
  side: Side | 'both' | null;
}

/** Chinese, Japanese and Korean names are two or three characters long (背阔肌 is latissimus dorsi). */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,}/u;
/** Words of an ordinary follow-up about the part on screen ("clinicals", "relations", "fibre direction"): not a name. */
const FOLLOW_UP = new Set(
  `clinical clinicals relation relations direction directions fibre fibres fiber fibers leverage palpable palpate surface surfaces latin greek english word term terms
 joint joints ligament ligaments tendon tendons injury injuries damage pain picture pictures image colour color colours colors size shape length layers test tests
 fact facts summary notes table course branches branch nearby neighbours neighbors opposite same different right-side better easy detail description aspects train training exercise exercises excersise stretch strain embryology development meaning called`.split(/\s+/),
);

interface Mention {
  start: number;
  end: number;
  entries: Entry[];
  pins: PackPin[];
  /** A single generic word ("head", "neck"): used only when nothing better is named. */
  weak: boolean;
  /** 'name': the words are a name or alias in the atlas. 'search': the search box's guess for one leftover word (a typo
   * it corrects, or a word that starts a name: "biceps" → biceps brachii). Good for what students type; wrong for a
   * model's correctly spelled answer ("tibial" isn't tibialis anterior). */
  via: 'name' | 'search';
}

/** The structures an everyday name means: the exact atlas name, else the search box's best rows for it. */
function aliasEntries(pack: Pack, alias: string): Entry[] {
  const exact = pack.names.get(nameWords(alias).join(' '));
  if (exact) return [exact[0]];
  // "bicep" → biceps brachii, not biceps femoris too: the search box's first row is the one meant.
  return match(pack.index, alias)
    .hits.filter((h) => h.tier <= 1 && !h.entry.parent)
    .slice(0, 1)
    .map((h) => h.entry);
}

const groupKeyOf = (span: string[]) => span.filter((w) => w !== 'the' && w !== 'of' && w !== 'a' && w !== 'left' && w !== 'right').map(singular).join(' ');

function spanMatch(pack: Pack, span: string[]): {entries: Entry[]; pins: PackPin[]} {
  const kept = span.filter((w) => !isFiller(w));
  if (!kept.length) return {entries: [], pins: []};
  const withSide = kept.map(singular).join(' ');
  const noSide = kept
    .filter((w) => w !== 'left' && w !== 'right')
    .map(singular)
    .join(' ');
  // Two rows can share a name ("infraspinatus" and "infraspinatus muscle"): the pack lists the best one first.
  let entries = (pack.names.get(withSide) ?? (noSide ? pack.names.get(noSide) : undefined) ?? []).slice(0, 1);
  if (!entries.length && noSide) entries = partOf(pack, noSide);
  // Groups are looked up before "muscle" is dropped as a filler ("arm muscles" is not "arm").
  const groupKey = groupKeyOf(span);
  const group = GROUPS[groupKey] ?? GROUPS[noSide];
  if (!entries.length && group) entries = group.flatMap((a) => aliasEntries(pack, a));
  if (GROUPS[groupKey] && groupKey !== noSide) entries = GROUPS[groupKey].flatMap((a) => aliasEntries(pack, a));
  if (!entries.length) entries = aliasesFor(span.join(' ')).flatMap((a) => aliasEntries(pack, a));
  const pins = (noSide && pack.labels.get(noSide)) || pack.labels.get(withSide) || [];
  return {entries: [...new Set(entries)], pins};
}

/** "clavicular head pectoralis major" → the clavicular part of pectoralis major, when the atlas has that part. */
function partOf(pack: Pack, phrase: string): Entry[] {
  for (const [re, part] of PART_WORDS) {
    if (!re.test(phrase)) continue;
    const hit = pack.names.get(phrase.replace(re, part));
    if (hit) return hit.slice(0, 1);
  }
  return [];
}

/** Names in the text, longest first, never overlapping, in reading order. */
export function mentions(pack: Pack, text: string): Mention[] {
  const t = questionWords(text);
  const used = new Array<boolean>(t.length).fill(false);
  const found: Mention[] = [];
  for (let len = Math.min(MAX_SPAN, t.length); len >= 1; len--) {
    for (let i = 0; i + len <= t.length; i++) {
      if (used.slice(i, i + len).some(Boolean)) continue;
      const span = t.slice(i, i + len);
      // A name never starts or ends with a filler or question word ("the deltoid", "deltoid do").
      if ((STOP.has(span[0]) || STOP.has(span[len - 1]) || isFiller(span[0]) || isFiller(span[len - 1])) && !(len > 1 && GROUPS[groupKeyOf(span)])) {
        if (len > 1 || !span.every((w) => w === 'left' || w === 'right')) continue;
      }
      if (len === 1 && (span[0].length < 3 || /^\d+$/.test(span[0]))) continue;
      const m = spanMatch(pack, span);
      if (!m.entries.length && !m.pins.length) continue;
      for (let k = i; k < i + len; k++) used[k] = true;
      found.push({start: i, end: i + len, ...m, weak: len === 1 && GENERIC.has(singular(span[0])), via: 'name'});
    }
  }
  // A whole name with a letter or two wrong ("gliteus medius", "flexor digitarium superficialis"): taken only when the
  // search box corrects it onto exactly one atlas name, every word of it. Short questions only: each try is a search.
  const free = (k: number) => !used[k] && !STOP.has(t[k]) && !isFiller(t[k]) && t[k] !== 'left' && t[k] !== 'right';
  if (t.length <= 14)
    for (let len = Math.min(MAX_SPAN, t.length); len >= 2; len--)
      for (let i = 0; i + len <= t.length; i++) {
        if (!Array.from({length: len}, (_, k) => i + k).every(free)) continue;
        const r = match(pack.index, t.slice(i, i + len).join(' '));
        const top = r.hits[0];
        if (r.rescue?.kind !== 'typo' || top?.tier !== 0 || top.entry.words.length !== len) continue;
        for (let k = i; k < i + len; k++) used[k] = true;
        found.push({start: i, end: i + len, entries: [top.entry], pins: [], weak: false, via: 'search'});
      }
  // Words nothing claimed, through the search box itself: a typo it corrects onto a whole name ("supraspinatous" →
  // supraspinatus), or a word that starts at most two whole names ("biceps" → biceps brachii, then biceps femoris;
  // the first is the one students mean). "lattisimus" stays unknown: the atlas has no latissimus dorsi.
  // A word next to another unknown word is half of a name the atlas lacks ("internal oblique", "quadratus lumborum",
  // "frontal sinus"): matching half of it would show the wrong muscle, so it stays unknown.
  const content = (k: number) => k >= 0 && k < t.length && !used[k] && !STOP.has(t[k]) && !isFiller(t[k]) && t[k] !== 'left' && t[k] !== 'right' && !(singular(t[k]) in KIND_WORD);
  for (let i = 0; i < t.length; i++) {
    const w = t[i];
    if (content(i - 1) || content(i + 1)) continue;
    // A qualifier alone ("major" in "pec major") is never a name: it would find "major alar cartilage".
    if (used[i] || w.length < 5 || STOP.has(w) || isFiller(w) || QUALIFIER.has(w) || GENERIC.has(singular(w)) || singular(w) in KIND_WORD) continue;
    const r = match(pack.index, w);
    const top = r.hits[0];
    const kind = KIND_WORD[singular(t[i + 1] ?? '')];
    if (top && kind && top.entry.system !== kind) continue;
    const starts = r.hits.filter((h) => h.tier === 1 && !h.entry.parent);
    const typo = r.rescue?.kind === 'typo' && top?.tier === 0;
    if (typo || (!r.rescue && top?.tier === 1 && !top.entry.parent && starts.length <= 2)) {
      used[i] = true;
      found.push({start: i, end: i + 1, entries: [top.entry], pins: [], weak: false, via: 'search'});
    }
  }
  const strong = found.filter((m) => !m.weak);
  return (strong.length ? strong : found).sort((a, b) => a.start - b.start);
}

interface Picked {
  entry: Entry;
  named: Set<string>;
}

function addPick(picks: Picked[], entry: Entry, named: Iterable<string> = []) {
  let p = picks.find((x) => x.entry === entry);
  if (!p) picks.push((p = {entry, named: new Set()}));
  for (const id of named) p.named.add(id);
}

/** Structures from the names found: each structure named, and for a pin label ("greater trochanter") the structure it
 * sits on, preferring one that is also named ("lateral epicondyle of the femur"). */
function picksFrom(pack: Pack, found: Mention[]): Picked[] {
  const picks: Picked[] = [];
  const named = new Set(found.flatMap((m) => m.entries));
  for (const m of found) {
    for (const e of m.entries) addPick(picks, e, m.pins.filter((p) => pack.index.byPart.get(p.mesh) === e).map((p) => p.id));
    if (m.entries.length) continue;
    const owners = new Map<Entry, PackPin[]>();
    for (const p of m.pins) {
      const e = pack.index.byPart.get(p.mesh);
      if (e) owners.set(e, [...(owners.get(e) ?? []), p]);
    }
    // "Greater trochanter" is a landmark of the femur and the insertion of two gluteal muscles: the bone it is on comes
    // first; the muscles join only for an attachment question (attachedMuscles).
    const preferred = [...owners].filter(([e]) => named.has(e));
    const onIt = [...owners].filter(([, pins]) => pins.some((p) => p.kind === 'landmark')).sort(([a], [b]) => Number(b.system === 'skeletal') - Number(a.system === 'skeletal'));
    for (const [e, pins] of (preferred.length ? preferred : onIt.length ? onIt : [...owners]).slice(0, 2))
      addPick(
        picks,
        e,
        pins.map((p) => p.id),
      );
  }
  return picks;
}

/** The scene's structures: the open pin's, then the selected ones (a whole selected by search is one entry). */
function scenePicks(pack: Pack, scene: AskRequest['scene']): Picked[] {
  const picks: Picked[] = [];
  const pin = scene.pin ? pack.pinById.get(scene.pin) : undefined;
  // An open pin on one mesh of a whole on screen (pectoralis major's insertion) belongs to the whole, not to that mesh.
  if (pin && !(scene.selected.length > 1 && scene.selected.includes(pin.mesh))) {
    const e = pack.index.byPart.get(pin.mesh);
    if (e) addPick(picks, e, [pin.id]);
  }
  // A whole picked by search or by Ask (the heart, 83 meshes; pectoralis major, 2) is one structure: the smallest row
  // that holds every selected mesh. A single tapped mesh is its own row.
  const sel = scene.selected.filter((id) => pack.index.byPart.has(id));
  if (sel.length > 1) {
    const exact = (e: Entry) => Object.values(e.sides).some((c) => c && c.elements.length === sel.length && sel.every((id) => c.elements.includes(id)));
    let best: Entry | null = null;
    for (const e of pack.index.entries) {
      if (e.elements.length < sel.length || !e.elements.includes(sel[0]) || !sel.every((id) => e.elements.includes(id))) continue;
      // Exactly one side of a row ("right pectoralis major") beats a bigger row that also holds it ("zone of …").
      if (!best || (exact(e) && !exact(best)) || (exact(e) === exact(best) && e.elements.length < best.elements.length)) best = e;
    }
    if (best) {
      addPick(picks, best, pin && best.elements.includes(pin.mesh) ? [pin.id] : []);
      return picks;
    }
    // Several structures on screen (biceps and triceps, picked together): the biggest wholes inside the selection,
    // never their heads one by one.
    const inSel = new Set(sel);
    const inside = (e: Entry) => Math.max(0, ...Object.values(e.sides).map((c) => (c && c.elements.length && c.elements.every((id) => inSel.has(id)) ? c.elements.length : 0)));
    const wholes = pack.index.entries
      .map((e) => [e, inside(e)] as const)
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1] || a[0].key.localeCompare(b[0].key));
    const covered = new Set<string>();
    for (const [e] of wholes) {
      const mine = e.elements.filter((id) => inSel.has(id) && !covered.has(id));
      if (!mine.length) continue;
      mine.forEach((id) => covered.add(id));
      addPick(picks, e);
      if (covered.size === inSel.size) break;
    }
    if (picks.length) return picks;
  }
  for (const id of sel) {
    const e = pack.index.byPart.get(id);
    if (e) addPick(picks, e);
  }
  return picks;
}

/** A part of what is on screen, named without its whole: "show me the clavicular head" with pectoralis major selected
 * is the clavicular part of pectoralis major. Longest run first. */
function scenePart(pack: Pack, tokens: string[], scene: AskRequest['scene']): {mention: Mention; owner: Entry} | null {
  // A selected mesh can be a part itself (pectoralis major's meshes are its abdominal and sternocostal parts): try the
  // whole it belongs to as well.
  const owners: Entry[] = [];
  for (const {entry} of scenePicks(pack, scene)) {
    for (let e: Entry | undefined = entry; e && !owners.includes(e); e = e.parent ? pack.index.byKey.get(e.parent) : undefined) owners.push(e);
  }
  for (const owner of owners) {
    for (let len = Math.min(3, tokens.length); len >= 1; len--)
      for (let i = 0; i + len <= tokens.length; i++) {
        const span = tokens.slice(i, i + len);
        if (STOP.has(span[0]) || STOP.has(span[len - 1]) || isFiller(span[0]) || isFiller(span[len - 1])) continue;
        const phrase = `${span.filter((w) => !isFiller(w)).map(singular).join(' ')} ${owner.phrase}`;
        const hit = pack.names.get(phrase)?.slice(0, 1) ?? partOf(pack, phrase);
        if (hit.length && hit[0] !== owner) return {mention: {start: i, end: i + len, entries: hit, pins: [], weak: false, via: 'name'}, owner};
      }
  }
  return null;
}

/** Muscles whose origin or insertion pins name the bone or bone feature asked about ("what attaches to the greater
 * tubercle?"). Only explicit text links, never "nearby". */
function attachedMuscles(pack: Pack, picks: Picked[]): Picked[] {
  const targets: string[][] = [];
  for (const p of picks) {
    if (p.entry.system !== 'skeletal') continue;
    const feats = [...p.named].map((id) => pack.pinById.get(id)!).filter(Boolean);
    if (feats.length) for (const f of feats) targets.push(nameWords(f.label.replace(/\([^)]*\)/g, ' ')).filter((w) => !GENERIC.has(w) || f.label.split(' ').length <= 2));
    else targets.push(p.entry.words);
  }
  if (!targets.length) return [];
  const byMuscle = new Map<Entry, PackPin[]>();
  for (const pin of pack.pins) {
    if (pin.kind === 'landmark') continue;
    if (!targets.some((t) => t.length && t.every((w) => pin.labelWords.has(w)))) continue;
    const e = pack.index.byPart.get(pin.mesh);
    if (e && e.system === 'muscular') byMuscle.set(e, [...(byMuscle.get(e) ?? []), pin]);
  }
  return [...byMuscle]
    .sort((a, b) => b[1].length - a[1].length || a[0].key.localeCompare(b[0].key))
    .map(([entry, pins]) => ({entry, named: new Set(pins.map((p) => p.id))}));
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The side to show: the side typed, else the side of what is selected, else right. */
function sceneSide(pack: Pack, scene: AskRequest['scene']): Side {
  for (const id of scene.selected) {
    const e = pack.index.byPart.get(id);
    if (e?.sides.left?.elements.includes(id)) return 'left';
    if (e?.sides.right?.elements.includes(id)) return 'right';
  }
  return 'right';
}

/** `keepScene`: what is on screen joins the structures the question names (after a second look: "questo è il piccolo
 * pettorale?" is about the selected muscle as much as the one it names). */
export function retrieve(pack: Pack, req: Pick<AskRequest, 'q' | 'scene' | 'history'> & {keepScene?: boolean}): Retrieval {
  const tokens = questionWords(req.q);
  const typed = tokens.find((w): w is Side => w === 'left' || w === 'right');
  let found = mentions(pack, req.q);
  const part = scenePart(pack, tokens, req.scene);
  // A fuller name around the word wins: "brachiocephalic trunk" with the trunk of another artery selected.
  const within = part && found.some((m) => !m.weak && m.start <= part.mention.start && m.end >= part.mention.end && m.end - m.start > part.mention.end - part.mention.start && m.entries.length);
  if (part && !within && !found.some((m) => !m.weak && m.entries.some((e) => e.phrase.endsWith(part.mention.entries[0].phrase)))) {
    found = [...found.filter((m) => !m.weak && (m.end <= part.mention.start || m.start >= part.mention.end)), part.mention].sort((a, b) => a.start - b.start);
  }
  let picks = picksFrom(pack, found);
  if (part && picks.some((p) => p.entry === part.mention.entries[0])) addPick(picks, part.owner);
  let via: Via = picks.length ? 'question' : 'none';
  const pointsAtScene = tokens.some((w) => DEICTIC.has(w));
  if (!picks.length || pointsAtScene) {
    const fromScene = scenePicks(pack, req.scene);
    if (fromScene.length) {
      // "Does it attach to the scapula?" with the deltoid open: the deltoid first, then the scapula. What the question
      // names always keeps a place, however much is on screen.
      const keep = fromScene.slice(0, Math.max(1, LIMITS.structures - picks.length));
      for (const p of picks) addPick(keep, p.entry, p.named);
      if (!picks.length) via = 'scene';
      picks = keep;
    }
  }
  if (req.keepScene && via === 'question' && !pointsAtScene) for (const p of scenePicks(pack, req.scene).slice(0, Math.max(0, LIMITS.structures - picks.length))) addPick(picks, p.entry, p.named);
  // The last question fills in only a follow-up ("and its nerve?"): a question that names something the atlas lacks
  // ("meniscus", "latissimus") is about that, not about the last structure.
  const namesNothingWeHave = tokens.some((w, i) => w.length >= 4 && !STOP.has(w) && !isFiller(w) && !found.some((m) => i >= m.start && i < m.end) && !INTENT_WORDS.has(w) && !(singular(w) in KIND_WORD));
  if (!picks.length && (!namesNothingWeHave || pointsAtScene)) {
    for (const turn of [...req.history].reverse()) {
      picks = picksFrom(pack, mentions(pack, turn.q));
      if (picks.length) {
        via = 'history';
        break;
      }
    }
  }
  const q = clean(req.q);
  if (picks.length && ATTACH.test(q) && picks.length < LIMITS.structures) for (const m of attachedMuscles(pack, picks)) addPick(picks, m.entry, m.named);
  if (picks.some((p) => p.entry.elements.length <= HUGE)) picks = picks.filter((p) => p.entry.elements.length <= HUGE);
  picks = picks.slice(0, LIMITS.structures);

  // "The other side" flips the side on screen; "both sides" gives each paired structure twice, left and right.
  const onScreen = sceneSide(pack, req.scene);
  const flip = /\b(other|opposite) (side|one)\b/.test(q);
  const both = /\bboth( sides)?\b|\bleft and right\b|\bright and left\b|\beach side\b/.test(q);
  const last: Side = flip ? (onScreen === 'left' ? 'right' : 'left') : onScreen;
  const structures: Omit<EvidenceStructure, 'handle'>[] = [];
  const candidates: {pins: PackPin[]; pick: Picked; words: Set<string>}[] = [];
  const asked = new Set(tokens.filter((w) => !STOP.has(w) && !isFiller(w) && w !== 'left' && w !== 'right').map(singular));
  const expanded: {pick: Picked; side?: Side}[] = picks.flatMap((pick) => (both && pick.entry.sides.left && pick.entry.sides.right ? [{pick, side: 'left' as Side}, {pick, side: 'right' as Side}] : [{pick}]));
  for (const {pick, side: want} of expanded.slice(0, LIMITS.structures)) {
    const c = conceptFor(pick.entry, want ?? (flip ? undefined : typed), last);
    const pins = c.elements.flatMap((id) => pack.pinsByMesh.get(id) ?? []);
    const count = (id: string) => pack.pinsByMesh.get(id)?.length ?? 0;
    const mesh = c.elements.reduce((best, id) => (count(id) > count(best) ? id : best), c.elements[0]);
    const sided = !!(pick.entry.sides.left && pick.entry.sides.right) && c !== pick.entry.sides.both;
    const side = sided ? (c === pick.entry.sides.left ? 'left' : 'right') : null;
    structures.push({id: mesh, parts: c.elements, label: side ? `${cap(pick.entry.name)} (${side})` : cap(pick.entry.name), system: pick.entry.system, region: pick.entry.region});
    // The structure's own name is in every one of its pins; it says nothing about which pin.
    const words = new Set([...asked].filter((w) => !pick.entry.words.includes(w)));
    candidates.push({pins, pick, words});
  }

  const wantO = WANT_ORIGIN.test(q) || /\battach/.test(q);
  const wantI = WANT_INSERTION.test(q) || /\battach/.test(q);
  const score = (p: PackPin, pick: Picked, words: Set<string>) => {
    let s = pick.named.has(p.id) ? 100 : 0;
    if (wantO && p.kind === 'origin') s += 20;
    if (wantI && p.kind === 'insertion') s += 20;
    if (!wantO && !wantI && pick.entry.system === 'muscular' && p.kind !== 'landmark') s += 6;
    for (const w of words) {
      if (p.labelWords.has(w)) s += 6;
      else if (p.textWords.has(w)) s += 2;
    }
    return p.text ? s : s - 5;
  };
  // A whole made of parts (the deltoid's three) repeats a label once per part: keep the best of each.
  const ranked = candidates.map(({pins, pick, words}) => {
    const list = pins.map((p) => ({p, s: score(p, pick, words)})).sort((a, b) => b.s - a.s || a.p.label.localeCompare(b.p.label));
    const labels = new Set<string>();
    return list.filter(({p}) => {
      const k = `${p.kind}|${p.label.toLowerCase()}`;
      if (labels.has(k)) return false;
      labels.add(k);
      return true;
    });
  });
  const quota = [[12], [7, 5], [5, 4, 3], [4, 3, 3, 2]][Math.max(0, ranked.length - 1)] ?? [];
  const chosen = ranked.map((list, i) => list.filter((x, k) => k < (quota[i] ?? 0) || x.s >= 100));
  // Slots a structure didn't need go to the next best pins of the others.
  let room = LIMITS.pins - chosen.reduce((n, l) => n + l.length, 0);
  for (let i = 0; room > 0 && i < ranked.length; i++) {
    const extra = ranked[i].filter((x) => !chosen[i].includes(x)).slice(0, room);
    chosen[i].push(...extra);
    room -= extra.length;
  }
  const seen = new Set<string>();
  const pins: Omit<EvidencePin, 'handle'>[] = [];
  for (const list of chosen)
    for (const {p} of list.sort((a, b) => b.s - a.s)) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      pins.push({id: p.id, structure: p.mesh, label: p.label, kind: p.kind, text: p.text});
    }

  const claimed = new Set(found.flatMap((m) => Array.from({length: m.end - m.start}, (_, k) => m.start + k)));
  // Runs of unknown words, as phrases ("axillary nerve", "brachial plexus"); a kind word alone ("nerve") isn't one.
  const missing: string[] = [];
  const sought: string[] = [];
  // Where the student asks to see or find something: a missing name after it was asked for, not just an ordinary word.
  const seekAt = tokens.findIndex((w) => SEEK.has(w));
  let run: string[] = [];
  let runAt = 0;
  const flush = () => {
    if (run.some((w) => !(singular(w) in KIND_WORD))) {
      missing.push(run.join(' '));
      if (seekAt >= 0 && runAt > seekAt) sought.push(run.join(' '));
    }
    run = [];
  };
  tokens.forEach((w, i) => {
    const unknown = !claimed.has(i) && w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w) && w !== 'left' && w !== 'right' && (!isFiller(w) || run.length > 0);
    if (unknown) {
      if (!run.length) runAt = i;
      run.push(w);
    } else flush();
  });
  flush();
  // Sent to the model as NOT IN ATLAS: everything when the question found nothing, else only what was asked for.
  const absent = via === 'none' ? missing : via === 'question' ? [] : sought;
  // Not for "how far does it stretch": "it" is already settled.
  const unsure = (via === 'scene' || via === 'history') && !pointsAtScene ? missing.filter((m) => m.split(' ').some((w) => (w.length >= 4 || CJK.test(w)) && !FOLLOW_UP.has(w))) : [];
  return {evidence: withHandles(structures, pins), via, intent: intentOf(q, tokens, found, picks, via, structures), names: picks.map((p) => p.entry.name), missing, absent, unsure, side: both ? 'both' : flip ? last : null};
}

/** A cache key, only for the plainest questions: one structure named in the question itself and nothing else but the
 * words of one intent ("what does the deltoid do", "origin of supraspinatus"). Anything more gets a fresh answer. */
function intentOf(q: string, tokens: string[], found: Mention[], picks: Picked[], via: Via, structures: Omit<EvidenceStructure, 'handle'>[]): string | null {
  if (via !== 'question' || picks.length !== 1 || found.length !== 1 || found[0].entries.length !== 1) return null;
  const rest = tokens.filter((_, i) => i < found[0].start || i >= found[0].end);
  if (rest.some((w) => !STOP.has(w) && !isFiller(w) && !INTENT_WORDS.has(w))) return null;
  const intent = INTENTS.find(([, re]) => re.test(q))?.[0] ?? 'what';
  return `${intent}|${structures[0].label.toLowerCase()}`;
}
