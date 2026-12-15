// The second look. The atlas search reads English names, typos and abbreviations, but not "usus buntu" (Indonesian
// for the appendix), "сечовий міхур" (Ukrainian, the bladder), "Dorsal ancho" (Spanish, latissimus dorsi) or
// "Rectus abdom". When a question names something the search found nothing for, a model says, in English,
// which structures it names; the handler searches again with those names before the answer is written, so the tutor
// never says "the 3D model doesn't show it" about a part it has. About a second and a fraction of a cent, only on a miss.
import type {ChatMessage, ModelStream} from './model.ts';

/** The same providers as the answers, in the same order. Sonnet with a little thinking, not Haiku: on 16 Dec Haiku
 * read "usus buntu" (Indonesian, the appendix) as nothing, the cecum or the large intestine, while Sonnet at 'low' named
 * the appendix 15 times out of 15, in about a second, for about $0.001. */
export const LOOKUP_MODEL = 'anthropic/claude-sonnet-5.5';
export const LOOKUP_EFFORT = 'low';
const LOOKUP_TIMEOUT = 6000;
const MAX_NAMES = 4;
/** Words that mean the model wrote a sentence, not a name ("the question asks about…", "bursitis commonly affects…"). */
const SENTENCE = /\b(the question|asks?|means?|reply|commonly|affects|berarti|is|are|so|which|that|there)\b/;

export const LOOKUP_SYSTEM = `You translate the body part a student's anatomy question asks about into its standard English anatomical name. The question may be in any language, spelling, abbreviation or Latin.
Reply with names only, on one line, separated by semicolons: the structure the question itself names, usually one name, at most ${MAX_NAMES}. Never add related, nearby or example structures, and never write a sentence.
For a joint or region, give its bones. For a bone landmark, groove or process, give the bone it is on. If the question names no body structure (a greeting, a disease, a process, a molecule, "it" or "this"), reply NONE.

Examples:
сердце → heart
paru-paru → lung
hati → liver
ginjal → kidney
riñón → kidney
bazo → spleen
omóplato → scapula
glut max → gluteus maximus
sternocleido → sternocleidomastoid
rodilla → femur; tibia; patella
sulcus nervi radialis → humerus
rotator cuff → supraspinatus; infraspinatus; teres minor; subscapularis
where does tendinitis happen → NONE
glucose → NONE
hello → NONE`;

export interface Lookup {
  names: string[];
  usd: number | null;
  ms: number;
}

/** Parses the model's one line: names separated by semicolons (or commas), or NONE. */
export function parseNames(text: string): string[] {
  const line = text.trim().split('\n')[0] ?? '';
  if (!line || /^none\b/i.test(line)) return [];
  return [
    ...new Set(
      line
        .split(/[;,]/)
        .map((n) => n.replace(/["“”'`*()[\]]/g, '').replace(/\s+/g, ' ').trim().toLowerCase())
        .filter((n) => n.length >= 3 && n.length <= 60 && /^[a-z0-9 .'-]+$/.test(n) && n.split(' ').length <= 6 && !SENTENCE.test(n)),
    ),
  ].slice(0, MAX_NAMES);
}

export function lookupWith(model: ModelStream, now: () => number = Date.now) {
  return async (q: string): Promise<Lookup | null> => {
    const started = now();
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), LOOKUP_TIMEOUT);
    const messages: ChatMessage[] = [
      {role: 'system', content: LOOKUP_SYSTEM},
      {role: 'user', content: `QUESTION: ${q.replace(/\s+/g, ' ').slice(0, 500)}`},
    ];
    let text = '';
    let usd: number | null = null;
    try {
      for await (const c of model({model: LOOKUP_MODEL, fallbacks: [], messages, maxTokens: 1500, effort: LOOKUP_EFFORT}, abort.signal)) {
        if (c.text) text += c.text;
        if (c.usage?.usd != null) usd = c.usage.usd;
      }
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
    return {names: parseNames(text), usd, ms: now() - started};
  };
}
