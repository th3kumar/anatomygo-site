// Privacy helpers for the turn log. School classes use the site and India's DPDP Act treats everyone under 18 as a
// child, so the log is anonymous by design: no account id, identifiers hashed with a secret and the date (they can't be
// reversed or linked across days), and contact details scrubbed from question text before it is stored.

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Ten or more digits, allowing spaces, dots, dashes and a leading +: phone numbers, Aadhaar-like numbers.
const LONG_NUMBER = /\+?\d[\d\s.-]{8,}\d/g;

export function scrub(text: string): string {
  return text.replace(EMAIL, '[email]').replace(LONG_NUMBER, (m) => (m.replace(/\D/g, '').length >= 10 ? '[number]' : m));
}

/** HMAC-SHA-256 of a value with no date: the same person every day (a signed-in account's user_key), still not
 * reversible without the secret. */
export async function stableHash(secret: string, value: string): Promise<string> {
  if (secret.length < 32) throw new Error('ASK_HASH_SECRET must be at least 32 characters');
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`stable|${value}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/** HMAC-SHA-256 of value + UTC day, hex, first 32 characters. Same value on the same day gives the same hash (so daily
 * quotas work); the next day it changes. Uses Web Crypto, present in Deno, browsers and Node 22. */
export async function dailyHash(secret: string, value: string, now = new Date()): Promise<string> {
  if (secret.length < 32) throw new Error('ASK_HASH_SECRET must be at least 32 characters');
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${value}|${now.toISOString().slice(0, 10)}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
