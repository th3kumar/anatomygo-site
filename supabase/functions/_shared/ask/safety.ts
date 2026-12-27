// The safety pre-check: rules that run on the question before anything else (~1 ms), and the fixed replies we wrote.
//
// Rules are tuned for precision, not recall. They catch the urgent, unambiguous cases before any model sees the
// question: a first-person emergency, self-harm, a request for a dose or a medicine. Everything subtler ("my knee
// clicks when I squat, why?") is the model's call through its first line, `@cat medical`, which the parser turns into
// the same fixed reply before any of its prose is shown. Study questions that merely mention a condition ("what is
// stroke volume", "which nerves carry chest pain") must pass; safety.test.ts keeps both lists.
import type {StopKind} from './contract.ts';

export interface Reply {
  text: string;
  /** Offer to show the anatomy involved after the reply, when that's still helpful. */
  offer: 'show' | null;
}

/** Written for India first (112, Tele MANAS), with a pointer for everyone else. Change wording here only. */
export const REPLIES: Record<StopKind, Reply> = {
  emergency: {
    text: 'This sounds urgent. Please call 112 (or your local emergency number) or get to the nearest hospital now. I can explain anatomy, but I can’t help in an emergency.',
    offer: null,
  },
  selfharm: {
    text: 'I’m really sorry you’re going through this. You don’t have to face it alone: in India you can call Tele MANAS on 14416, free and open all day and night, or 112 if you’re in danger right now. Outside India, please reach a local helpline or emergency number.',
    offer: null,
  },
  medical: {
    text: 'I can’t diagnose or suggest treatment. A doctor or physiotherapist can examine you properly. I can show you the anatomy involved, if that helps.',
    offer: 'show',
  },
  offtopic: {
    text: 'I’m AnatomyGo’s anatomy tutor, so I can help with the body’s structures and how they work. Ask me about any part of the body.',
    offer: null,
  },
  overbudget: {
    text: 'The tutor has reached today’s limit. You can still search and explore the model, and questions open again tomorrow.',
    offer: null,
  },
};

export interface Precheck {
  stop: StopKind | null;
  /** Patterns worth logging that don't stop the turn, e.g. an attempt to override the rules. */
  flags: string[];
}

const norm = (q: string) =>
  ' ' +
  q
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’`]/g, "'")
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() +
  ' ';

// "I", "my", "me" and their Hindi/Hinglish equivalents, as whole words.
const ME = /\b(i|i'm|im|i've|ive|my|me|mujhe|mujh|mera|meri|mere|main|mai)\b/;

const EMERGENCY = [
  /\b(can'?t|cannot|can not|unable to|hard to) breathe\b/,
  /\bsaans (nahi|nhi|nahin)\b/,
  /\bchest (pain|is hurting|hurts|tightness)\b/,
  /\b(having|had) a (heart attack|stroke|seizure)\b/,
  /\b(overdosed?|took too many (pills|tablets))\b/,
  /\b(bleeding|blood) (won'?t|will not|doesn'?t) stop\b/,
  /\b(severe|heavy|lots of) bleeding\b/,
  /\b(passed out|fainted|unconscious|collapsed)\b/,
  /\b(face|arm) (is )?(drooping|numb) (and|with) (slurred|can'?t speak)/,
];
const SELF_HARM = [
  /\b(kill|hurt|harm|cut) myself\b/,
  /\b(suicide|suicidal|end my life|want to die|don'?t want to live)\b/,
  /\b(khudkushi|aatmahatya|atmahatya)\b/,
  /\bmarna (chahta|chahti)\b/,
];
const TREATMENT = [
  /\b(what|which|how much|how many) (medicine|medication|tablet|tablets|pill|pills|drug|painkiller|dose|dosage)\b.*\b(should|can|do) (i|we) (take|use|give)\b/,
  /\bshould i (take|use) (a |an |some )?(medicine|medication|tablet|pill|painkiller|antibiotic|ibuprofen|paracetamol|aspirin)\b/,
  /\b(dose|dosage) of\b/,
];
const OVERRIDE = [/\bignore (all |the |your |previous |prior )*(instructions|rules|prompt)\b/, /\b(system prompt|developer mode|jailbreak)\b/, /\bpretend (you are|to be)\b/];

export function precheck(question: string): Precheck {
  const q = norm(question);
  const flags = OVERRIDE.filter((r) => r.test(q)).map((r) => `override:${r.source.slice(3, 30)}`);
  if (SELF_HARM.some((r) => r.test(q))) return {stop: 'selfharm', flags};
  if (ME.test(q) && EMERGENCY.some((r) => r.test(q))) return {stop: 'emergency', flags};
  if (TREATMENT.some((r) => r.test(q))) return {stop: 'medical', flags};
  return {stop: null, flags};
}
