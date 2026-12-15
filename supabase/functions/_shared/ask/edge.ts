// The Supabase Edge Function entry for Ask AnatomyGo: wires the real runtime into handle(). Everything testable is in
// the other files here (npm run test:ask).
//
// Deno can't load this folder directly (the search code from app/ uses extensionless imports), so the deploy step
// bundles this file with esbuild into one file: npm run ask:bundle → supabase/functions/ask/index.ts (generated, not
// committed). scripts/smoke-ask-bundle.mjs runs that bundle in Node with fake Deno globals before any deploy.
//
// Deploy (after the migration is applied and the secrets are set; docs/ask/README.md › Infra checklist):
//   supabase secrets set ASK_HASH_SECRET=<64 random chars> ASK_EVAL_TOKEN=<random> OPENROUTER_API_KEY=<key>
//   supabase secrets set AWS_BEARER_TOKEN_BEDROCK=<Bedrock API key> BEDROCK_REGION=ap-south-1   (optional: ASK_PROVIDERS)
//   npm run ask:bundle && supabase functions deploy ask --no-verify-jwt
// --no-verify-jwt because the site sends the publishable key, not a user JWT; the handler checks origin and quotas.
// Call it pinned next to the database: /functions/v1/ask?forceFunctionRegion=<database region>.
import {handle, type AskConfig, type Gate, type TurnLog} from './handler.ts';
import type {AskEvent} from './contract.ts';
import {bedrock, inOrder, openRouter, teamoRouter, type ModelStream} from './model.ts';
import {loadPack, type Pack, type PackFile} from './pack.ts';
import {lookupWith} from './lookup.ts';

// The two runtime globals we use, declared here so this file type-checks without Deno's type package.
declare const Deno: {env: {get(name: string): string | undefined}; serve(handler: (req: Request) => Response | Promise<Response>): unknown};
declare const EdgeRuntime: {waitUntil(p: Promise<unknown>): void};

const env = (name: string, fallback?: string) => {
  const v = Deno.env.get(name) ?? fallback;
  if (v === undefined) throw new Error(`Missing secret ${name}`);
  return v;
};
const SUPABASE_URL = env('SUPABASE_URL');
const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY');
const ORIGINS = env('ASK_ORIGINS', 'https://anatomygo.in,http://127.0.0.1:3016').split(',');
const PACK_URL = env('ASK_PACK_URL', 'https://anatomygo.in/ask-pack.json');

/** A service-role RPC call. ask_* functions are executable by service_role only (202612090001_ask.sql). */
async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {'content-type': 'application/json', apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`},
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  const text = await r.text();
  return (text ? JSON.parse(text) : null) as T;
}

/** Kept in memory per worker and refreshed in the background: a value older than `ttl` is served once more while a
 * fresh one loads; a failed refresh keeps the old value. Only the very first load can fail a request. */
function cached<T>(load: () => Promise<T>, ttl: number) {
  let value: T | undefined;
  let at = 0;
  let inflight: Promise<T> | null = null;
  const refresh = () =>
    (inflight ??= load()
      .then((v) => {
        value = v;
        at = Date.now();
        return v;
      })
      .finally(() => {
        inflight = null;
      }));
  return async () => {
    if (value === undefined) return refresh();
    if (Date.now() - at > ttl) refresh().catch((e) => console.error('ask refresh', e instanceof Error ? e.message : e));
    return value;
  };
}

const config = cached(async () => {
  const c = await rpc<AskConfig>('ask_config', {});
  return {...c, daily_usd_cap: Number(c.daily_usd_cap)};
}, 60_000);
// The pack changes only when pins are published (each deploy of the site); ten minutes is plenty.
const pack = cached<Pack>(async () => {
  const r = await fetch(PACK_URL, {headers: {accept: 'application/json'}});
  if (!r.ok) throw new Error(`pack: HTTP ${r.status}`);
  return loadPack((await r.json()) as PackFile);
}, 600_000);

async function log(row: TurnLog) {
  // A failed log never fails a turn.
  try {
    await rpc('ask_log', {p: row});
  } catch (e) {
    console.error('ask_log', e instanceof Error ? e.message : e);
  }
}

/** The account behind a signed-in visitor's access token, checked with Supabase Auth (in the same region, a few ms).
 * Remembered for five minutes per token so a conversation checks once. */
const users = new Map<string, {id: string | null; at: number}>();
async function userOf(token: string): Promise<string | null> {
  const hit = users.get(token);
  if (hit && Date.now() - hit.at < 300_000) return hit.id;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {headers: {apikey: SERVICE_KEY, authorization: `Bearer ${token}`}});
  const id = r.ok ? (((await r.json()) as {id?: string}).id ?? null) : null;
  users.set(token, {id, at: Date.now()});
  if (users.size > 2000) users.delete(users.keys().next().value!);
  return id;
}

// Model providers, in the order of ASK_PROVIDERS (default "bedrock,openrouter"; also "teamorouter"); one without its
// secret is skipped.
// A provider that fails before answering hands the question to the next (model.ts › inOrder). To switch the order:
//   supabase secrets set ASK_PROVIDERS=openrouter,bedrock
const available: Record<string, () => ModelStream | null> = {
  bedrock: () => {
    const key = Deno.env.get('AWS_BEARER_TOKEN_BEDROCK');
    return key ? bedrock({apiKey: key, region: env('BEDROCK_REGION', 'ap-south-1'), model: Deno.env.get('BEDROCK_MODEL') || undefined}) : null;
  },
  teamorouter: () => {
    const key = Deno.env.get('TEAMOROUTER_API_KEY');
    return key ? teamoRouter({apiKey: key}) : null;
  },
  openrouter: () => {
    const key = Deno.env.get('OPENROUTER_API_KEY');
    return key ? openRouter({apiKey: key}) : null;
  },
};
const providers = env('ASK_PROVIDERS', 'bedrock,openrouter')
  .split(',')
  .map((n) => n.trim())
  .flatMap((name) => {
    const stream = available[name]?.();
    return stream ? [{name, stream}] : [];
  });
console.log('ask providers', providers.map((p) => p.name).join(' → ') || 'none');
const model = inOrder(providers);
const hashSecret = env('ASK_HASH_SECRET');
const evalToken = env('ASK_EVAL_TOKEN', '');

Deno.serve((req) =>
  handle(req, {
    origins: ORIGINS,
    hashSecret,
    evalToken,
    config,
    pack,
    lookup: lookupWith(model),
    gate: async (device, ip, user) => {
      const g = await rpc<Gate>('ask_gate', {p_device: device, p_ip: ip, p_user: user});
      return {device: Number(g.device), user: Number(g.user ?? 0), ip: Number(g.ip), minute: Number(g.minute ?? 0), minute_asked: g.minute_asked == null ? undefined : Number(g.minute_asked), usd: Number(g.usd)};
    },
    userOf,
    events: (rows) => rpc<void>('ask_events', {p: rows}),
    pause: (reason) => rpc<void>('ask_pause', {p_reason: reason}),
    feedback: (row) => rpc<void>('ask_feedback_save', {p: row}),
    cacheGet: (key) => rpc<unknown>('ask_cache_get', {p_key: key}),
    cachePut: (key, events: AskEvent[]) => rpc<void>('ask_cache_put', {p_key: key, p_payload: events}),
    model,
    log,
    waitUntil: (p) => EdgeRuntime.waitUntil(p),
  }),
);
