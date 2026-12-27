// What the panel shows under an answer, worked out after the words are in (no second model call):
//  - terms: the atlas structures the answer names ("clavicle", "humerus"), underlined in the text; a tap shows one;
//  - chips: two or three follow-ups that fit what just happened on the model ("Show the origin too" after the insertion,
//    "Peel the next layer" after a peel), and "Quiz me" last while the quiz is on (QUIZ_ENABLED).
// Both are plain functions of the answer, the evidence and the actions, so a cached answer replays them unchanged.
import {conceptFor, type Entry} from '../../../../app/search/atlas-index.ts';
import {QUIZ_ENABLED, type AskAction, type AskChip, type AskTerm} from './contract.ts';
import type {Pack} from './pack.ts';
import type {Evidence, EvidenceStructure} from './protocol.ts';
import {mentions, questionWords, retrieve, type Retrieval} from './retrieve.ts';
import {singular} from '../../../../app/search/text.ts';

/** A name covering more meshes than this is a region ("shoulder", "chest"): not worth a link. */
const HUGE = 150;
const MAX_TERMS = 6;
/** Everyday words for body regions: a link on "arm" or "chest" would only zoom out. */
const REGION_WORDS = new Set(
  'arm arms forearm leg legs thigh hand hands foot feet chest back neck head face shoulder shoulders hip hips knee elbow wrist ankle trunk body abdomen belly pelvis armpit armpits groin'.split(' '),
);
/** Phrases that read as anatomy but aren't one structure here: "the atlas" is the app (not the first vertebra), the
 * chest wall is many structures. */
const NOT_A_LINK = new Set(['atlas', 'chest wall', 'abdominal wall', 'palate', 'tissue']);
/** Words that make the name before them part of another thing's name: "gluteal tuberosity" is on the femur, not the
 * gluteal muscles; "obturator nerve" isn't the obturator muscle; "pectoral nerves", "intercostal vessels", "deltoid
 * tuberosity". The atlas match covers only the first word, so a link there would open the wrong structure. */
const NAME_TAIL = new Set(
  'tuberosity tubercle membrane nerve nerves vessel vessels artery arteries vein veins group groups node nodes condyle condyles foramen fossa notch groove surface line crest process border region branch branches plexus sinus canal space triangle aponeurosis fascia retinaculum bursa tendon'.split(' '),
);

const sideOf = (s: EvidenceStructure | undefined) => (s?.label.endsWith('(left)') ? 'left' : 'right');

/** Structures the actions put on screen, as atlas entries (and the wholes they are part of). */
function shownEntries(pack: Pack, evidence: Evidence, actions: AskAction[]): Set<Entry> {
  const ids = new Set(actions.flatMap((a) => ('ids' in a ? a.ids : a.type === 'pins' ? [a.id] : a.type === 'orbit' ? [a.mesh] : [])));
  const out = new Set<Entry>();
  for (const s of evidence.structures) {
    if (!s.parts.some((id) => ids.has(id))) continue;
    for (let e = pack.index.byPart.get(s.id); e && !out.has(e); e = e.parent ? pack.index.byKey.get(e.parent) : undefined) out.add(e);
  }
  return out;
}

/** The text of a run of question words as it appears in the answer: "clavicle" in "…of the Clavicle and…". */
function findText(answer: string, words: string[]): string | null {
  if (!words.length) return null;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${words.join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`, 'iu');
  return answer.match(re)?.[0] ?? null;
}

export function termsIn(pack: Pack, answer: string, evidence: Evidence, actions: AskAction[]): AskTerm[] {
  if (!answer.trim()) return [];
  const shown = shownEntries(pack, evidence, actions);
  const side = sideOf(evidence.structures[0]);
  const words = questionWords(answer);
  const terms: AskTerm[] = [];
  const seen = new Set<Entry>();
  for (const m of mentions(pack, answer)) {
    if (m.weak || m.entries.length !== 1) continue;
    const e = m.entries[0];
    if (seen.has(e) || shown.has(e) || e.elements.length > HUGE) continue;
    // The search box's guesses are for what students type. In the model's own words only one kind holds: a muscle's
    // usual short name ("biceps", "triceps"). Not a typo fix ("forward" → forearm, "screen" → spleen) and not a word
    // that merely starts a name ("tibial" → tibialis anterior, "femoral" → femoral vein).
    if (m.via === 'search' && !(e.system === 'muscular' && e.name.toLowerCase().split(' ')[0] === words[m.start])) continue;
    if (m.end - m.start === 1 && REGION_WORDS.has(singular(words[m.start]))) continue;
    if (NAME_TAIL.has(words[m.end] ?? '')) continue;
    const phrase = words.slice(m.start, m.end).join(' ');
    if (NOT_A_LINK.has(phrase) || /\bwall$/.test(phrase)) continue;
    const text = findText(answer, words.slice(m.start, m.end));
    if (!text) continue;
    seen.add(e);
    const c = conceptFor(e, undefined, side);
    terms.push({text, label: e.name, ids: c.elements});
    if (terms.length >= MAX_TERMS) break;
  }
  return terms;
}

const opened = (actions: AskAction[], evidence: Evidence, kind: 'origin' | 'insertion') =>
  actions.some((a) => (a.type === 'pins' && (a.kinds.includes(kind) || a.kinds.includes('all'))) || (a.type === 'orbit' && evidence.pins.find((p) => p.id === a.pin)?.kind === kind));

/** What a chip calls the structure it asks about, or null when that name alone wouldn't find it again. A chip that says
 * "its" asks about whatever is selected when it is tapped, which may no longer be what the answer was about. */
function chipName(pack: Pack, s: EvidenceStructure): string | null {
  const name = s.label.replace(/ \((left|right)\)$/, '');
  const said = name.charAt(0).toLowerCase() + name.slice(1);
  const again = retrieve(pack, {q: `where is the ${said}?`, scene: {visible: [], selected: [], isolate: false, peeled: [], pin: null}, history: []});
  const first = again.evidence.structures[0];
  return again.via === 'question' && first?.label.replace(/ \((left|right)\)$/, '') === name ? said : null;
}

/** Follow-ups for an answer: at most three. */
export function chipsFor(pack: Pack, found: Pick<Retrieval, 'evidence' | 'absent' | 'unsure' | 'via'>, actions: AskAction[], terms: AskTerm[], answer: string): AskChip[] {
  const {evidence} = found;
  const acted = evidence.structures.find((s) => actions.some((a) => ('ids' in a && a.ids.some((id) => s.parts.includes(id))) || (a.type === 'pins' && s.parts.includes(a.id)) || (a.type === 'orbit' && s.parts.includes(a.mesh))));
  // The question was about something the atlas lacks ("show me the ATFL") and the answer moved nothing: what is on
  // screen is left over from before, so chips about it would change the subject.
  if (!acted && (found.absent.length || found.unsure.length)) return [];
  const main = acted ?? evidence.structures[0];
  if (!main) return [];
  // A word of the question matched a structure the answer never spoke of ("sciatic nerve roots" and the hip bone's
  // sciatic notch): nothing to follow up on.
  if (!acted && found.via === 'question' && !findText(answer, questionWords(main.label.replace(/ \((left|right)\)$/, '')))) return [];
  const name = chipName(pack, main);
  const chips: AskChip[] = [];
  const pinsOf = (kind: string) => evidence.pins.some((p) => p.kind === kind && main.parts.includes(p.structure));
  if (actions.some((a) => a.type === 'peel')) {
    if (terms[0]) chips.push({label: `Show ${terms[0].label}`, q: `show the ${terms[0].label}`, dot: null});
    chips.push({label: 'Peel the next layer', q: 'peel the next layer', dot: null});
  } else {
    if (main.system === 'muscular') {
      const ins = opened(actions, evidence, 'insertion');
      const org = opened(actions, evidence, 'origin');
      // Students ask for both together ("Insertion and origin" was typed more than any other question).
      if (!ins && !org && (pinsOf('insertion') || pinsOf('origin'))) chips.push({label: 'Origin and insertion', q: name ? `where are the origin and insertion of the ${name}?` : 'where are its origin and insertion?', dot: null});
      else if (ins && !org && pinsOf('origin')) chips.push({label: 'Show the origin too', q: name ? `show the origin of the ${name} too` : 'show the origin too', dot: 'origin'});
      else if (org && !ins && pinsOf('insertion')) chips.push({label: 'Show the insertion too', q: name ? `show the insertion of the ${name} too` : 'show the insertion too', dot: 'insertion'});
    } else if (main.system === 'skeletal') chips.push({label: 'What attaches here?', q: name ? `which muscles attach to the ${name}?` : 'which muscles attach to it?', dot: null});
    chips.push({label: 'What’s under it?', q: name ? `what’s under the ${name}?` : 'what’s under it?', dot: null});
  }
  if (QUIZ_ENABLED) chips.push({label: 'Quiz me', q: 'quiz me', dot: null});
  return chips.slice(-3);
}

/** The answer's own go-deeper question first (the model's @next line), then at most two of the usual chips. */
export function withDeeper(deeper: string | null, chips: AskChip[]): AskChip[] {
  if (!deeper) return chips;
  return [{label: deeper, q: deeper, dot: null, deeper: true}, ...chips.filter((c) => c.q.toLowerCase() !== deeper.toLowerCase()).slice(0, 2)];
}

/** Chips for an off-topic question while a structure is on screen: bring the student back to it. */
export function backOnTopic(pack: Pack, evidence: Evidence): AskChip[] {
  const s = evidence.structures[0];
  if (!s) return [];
  const name = s.label.replace(/ \((left|right)\)$/, '');
  const chips: AskChip[] = [{label: `What does ${name.toLowerCase()} do?`, q: `what does the ${name.toLowerCase()} do?`, dot: null}];
  if (s.system === 'muscular' && evidence.pins.some((p) => p.kind === 'insertion' || p.kind === 'origin')) chips.push({label: 'Origin and insertion', q: chipName(pack, s) ? `where are the origin and insertion of the ${name.charAt(0).toLowerCase()}${name.slice(1)}?` : 'where are its origin and insertion?', dot: null});
  if (QUIZ_ENABLED) chips.push({label: 'Quiz me', q: 'quiz me', dot: null});
  return chips;
}
