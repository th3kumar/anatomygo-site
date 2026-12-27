// The command words, shared by the edge function (fast.ts answers them) and the browser (which still sends a command
// after the daily questions are used up). No imports, so the browser bundle can take it as it is.

type SystemId = 'skeletal' | 'muscular' | 'arterial' | 'venous' | 'nervous' | 'digestive' | 'respiratory' | 'urinary' | 'reproductive' | 'lymphatic' | 'endocrine' | 'integumentary' | 'connective' | 'sensory' | 'cardiac';

/** Asking to be tested, wherever it stands in the sentence ("how do i make you test me"). A clinical test ("the drawer
 * test") isn't one. */
export const QUIZ = /\bquiz(zes)?\b|\bmcqs?\b|\b(test|examine) (me|myself|us)\b/i;
const PLEASE = String.raw`(?:\s*(?:please|pls|plz|now))?\s*[.!?]*\s*$`;
export const VIEW = new RegExp(
  String.raw`^\s*((please|ok(ay)?|now)[\s,]+)*(zoom out|reset( the)?( view| model| camera| everything)?|start (over|again)|show (me )?(the )?(whole|full|entire) body|(go )?back to (the )?((whole |full )?(body|model)|start|beginning|normal( view)?)|whole body|full body|show (me )?(everything|it all|all( the)? parts|all)|bring (back )?everything( back)?|(put|bring) ((it|them|everything) )?all( the)?( parts)? back( together| in place| on)?|(put|bring) back (everything|it all|all( the)? parts|all)|put everything back( together| in place| on)?)` + PLEASE,
  'i',
);
export const RESTORE = /\b(put (it|them|that|those|everything|all|the \w+) back|bring (it|them|that) back|undo|unpeel|unhide|restore|show (it|them|that) again)\b/i;
export const words = (q: string) => q.trim().split(/\s+/).length;
/** Verbs that cut a part away: "peel this", "hide", "remove the chest muscles", "delete it", "hid this" (a typo seen). */
const CUT = String.raw`peel|remove|cut|lift|hide|hid|delete|erase|take (?:away|off|out)|get rid of`;
export const PEEL = new RegExp(String.raw`^\s*(?:please\s+|can you\s+|could you\s+)?(${CUT})( away| off| out)?\b(.*)$`, 'i');
export const POINTS = /^\s*(it|this|that|these|those|them|the selected( one| part)?|this (one|part|muscle|bone|organ|structure)|selected( one| part)?|the part)?\s*(please|pls|plz|now)?[.!?]*\s*$/i;
/** "remove all muscles except the back ones": a region inside a system, which the model handles (or says it can't). */
export const EXCEPT = /\b(except|but( not)?|apart from|other than|besides|leave|keep|only)\b/i;
/** "hide the others", "isolate it", "show only this", "remove the neighbouring parts": the selected part on its own. */
export const ISOLATE = new RegExp(
  String.raw`^\s*(please\s+)?((isolate|focus on)( it| this| that| this one| this part| the selected( one| part)?)?|(show|keep) (only|just) (it|this|that|this one|this part)|only (this|it)( one| part)?|(hide|remove|take away|get rid of) (all )?(the )?(rest|others|other parts|everything else|neigh\w*( parts| structures)?|surrounding( parts| structures)?))` +
    PLEASE,
  'i',
);

/** The words for each system the scene can switch. "Organs" is every organ system; "vessels" both kinds. */
const ORGANS: SystemId[] = ['cardiac', 'respiratory', 'digestive', 'urinary', 'reproductive', 'endocrine', 'lymphatic', 'sensory'];
const SYSTEM_WORDS: [RegExp, SystemId[], string][] = [
  [/^skin$/, ['integumentary'], 'skin'],
  [/^(muscles?|muscle layer|muscular system|musc?kes)$/, ['muscular'], 'muscles'],
  [/^(bones?|skeleton|skeletal system)$/, ['skeletal'], 'bones'],
  [/^(nerves?|nervous system)$/, ['nervous'], 'nerves'],
  [/^(arteries|artery|arterial system)$/, ['arterial'], 'arteries'],
  [/^(veins?|venous system)$/, ['venous'], 'veins'],
  [/^(blood vessels|vessels)$/, ['arterial', 'venous'], 'blood vessels'],
  [/^(organs|internal organs|viscera)$/, ORGANS, 'organs'],
  [/^(ligaments?|connective tissue)$/, ['connective'], 'ligaments'],
  [/^(lymph nodes|lymphatics|lymphatic system)$/, ['lymphatic'], 'lymphatics'],
];
/** "the nerves and arteries" → both systems; null if any piece isn't a system word. */
export function systemsIn(phrase: string): {systems: SystemId[]; names: string[]} | null {
  const pieces = phrase
    .toLowerCase()
    .replace(/[.!?]+$/, '')
    .replace(/\b(please|pls|plz|now|back|too|also|again)\b/g, ' ')
    .split(/\s*(?:,|&|\band\b|\bplus\b)\s*/)
    .map((p) => p.replace(/^\s*(the|all( of)?( the)?|every)\s+/, '').replace(/\s+(only|layer|layers)$/, '').trim())
    .filter(Boolean);
  if (!pieces.length) return null;
  const systems: SystemId[] = [];
  const names: string[] = [];
  for (const p of pieces) {
    const hit = SYSTEM_WORDS.find(([re]) => re.test(p));
    if (!hit) return null;
    systems.push(...hit[1]);
    names.push(hit[2]);
  }
  return {systems: [...new Set(systems)], names};
}
export const OFF = /^\s*(?:please\s+)?(?:hide|remove|peel|cut away|delete|turn off|switch off|take away|take off|get rid of|without|no)\s+(.+)$/i;
export const ON = /^\s*(?:please\s+)?(?:add|turn on|switch on|bring back|put back|unhide|include|show again)\s+(.+?)(?:\s+back)?\s*$/i;
export const TURN_ON = /^\s*(?:please\s+)?(?:turn|switch)\s+(.+?)\s+on\s*[.!?]*\s*$/i;
export const TURN_OFF = /^\s*(?:please\s+)?(?:turn|switch)\s+(.+?)\s+off\s*[.!?]*\s*$/i;
export const ONLY = /^\s*(?:please\s+)?(?:show (?:me )?only|show (?:me )?just|only show|just show|only|just)\s+(.+)$/i;
export const ONLY_AFTER = /^\s*(?:please\s+)?(?:show (?:me )?)?(.+?)\s+only\s*[.!?]*\s*$/i;


/** For the browser: could this be a command (and so worth sending after the daily questions are used)? Loose on
 * purpose: the function decides, and answers anything that isn't one with the usual daily-limit reply. */
export const mightBeCommand = (q: string) =>
  words(q) <= 10 &&
  (VIEW.test(q) || RESTORE.test(q) || ISOLATE.test(q) || PEEL.test(q) || OFF.test(q) || ON.test(q) || TURN_ON.test(q) || TURN_OFF.test(q) || ONLY.test(q) || ONLY_AFTER.test(q) || QUIZ.test(q));

