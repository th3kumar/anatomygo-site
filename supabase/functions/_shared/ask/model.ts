// The model client: one streamed chat call through OpenRouter, in the OpenAI-style chat format, so going straight to
// a provider later is a change of URL and key, not a rewrite (decision D2). Amazon Bedrock (below) came first.
import Anthropic from '@anthropic-ai/sdk';
//
// What we ask OpenRouter for, on every call (field names from openrouter.ai/docs, checked 10 Dec 2026):
//  - `models`: the primary model, then the fallbacks, tried in order when a provider fails or is rate-limited;
//  - `provider.zdr: true` and `provider.data_collection: 'deny'`: only endpoints that keep no prompts and don't train
//    on them (school students use the site);
//  - `reasoning.effort` from ask_private.config.effort: 'none' for no hidden thinking (cheap, fastest first word), or
//    'low' | 'medium' | 'high' to let the model think before it answers (14 Dec 2026: on, at 'high', with Claude Sonnet
//    5.5 — on OpenRouter 'medium' often skipped thinking altogether). The thinking is never shown or logged: only the
//    answer streams; its tokens are billed as output and count against max_tokens, so max_out leaves room for it;
//  - `max_tokens` from ask_private.config, so a runaway answer can't run up the bill;
//  - `usage.include`: token counts and the cost in the last chunk, for the log and the daily spend cap.

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
export interface ModelRequest {
  model: string;
  fallbacks: string[];
  messages: ChatMessage[];
  /** Includes the thinking when effort isn't 'none'. */
  maxTokens: number;
  /** How hard the model may think before answering; 'none' turns thinking off. */
  effort: Effort;
}
export const EFFORTS = ['none', 'low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];
export interface Usage {
  in: number | null;
  cached: number | null;
  out: number | null;
  usd: number | null;
}
/** One piece of the answer as it arrives: words, the model that actually served it, the usage at the end. */
export interface ModelChunk {
  text?: string;
  model?: string;
  usage?: Usage;
}
/** The handler only knows this shape; tests pass a scripted stream, production passes openRouter(). */
export type ModelStream = (req: ModelRequest, signal: AbortSignal) => AsyncIterable<ModelChunk>;

export class ModelError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The data payloads of a server-sent event stream, comments (": OPENROUTER PROCESSING") skipped. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const {value, done} = await reader.read();
      buf += done ? decoder.decode() : decoder.decode(value, {stream: true});
      let cut;
      while ((cut = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + (buf[cut] === '\r' ? 4 : 2));
        const data = block
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data) yield data;
      }
      if (done) {
        if (buf.trim().startsWith('data:')) yield buf.trim().slice(5).trim();
        return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

interface ORChunk {
  model?: string;
  error?: {code?: number | string; message?: string};
  choices?: {delta?: {content?: string | null}; finish_reason?: string | null; error?: {message?: string}}[];
  usage?: {prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: {cached_tokens?: number}; cost?: number};
}

/** Turns OpenRouter's stream chunks into ModelChunks. Exported for the recorded-stream tests. */
export async function* readOpenRouter(body: ReadableStream<Uint8Array>): AsyncGenerator<ModelChunk> {
  for await (const data of sseData(body)) {
    if (data === '[DONE]') return;
    let c: ORChunk;
    try {
      c = JSON.parse(data);
    } catch {
      continue;
    }
    // A failure after the stream started arrives as a chunk with an error, not as an HTTP status.
    const err = c.error ?? c.choices?.[0]?.error;
    if (err || c.choices?.[0]?.finish_reason === 'error') throw new ModelError(502, err?.message ?? 'provider error mid-stream');
    const out: ModelChunk = {};
    if (c.model) out.model = c.model;
    const text = c.choices?.[0]?.delta?.content;
    if (text) out.text = text;
    if (c.usage)
      out.usage = {
        in: c.usage.prompt_tokens ?? null,
        cached: c.usage.prompt_tokens_details?.cached_tokens ?? null,
        out: c.usage.completion_tokens ?? null,
        usd: typeof c.usage.cost === 'number' ? c.usage.cost : null,
      };
    if (out.text || out.usage || out.model) yield out;
  }
}

export function openRouter(opts: {apiKey: string; url?: string; fetch?: typeof fetch}): ModelStream {
  const url = opts.url ?? 'https://openrouter.ai/api/v1/chat/completions';
  const doFetch = opts.fetch ?? fetch;
  return async function* (req, signal) {
    const res = await doFetch(url, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${opts.apiKey}`,
        // OpenRouter's app attribution headers: the site, never anything about the student.
        'http-referer': 'https://anatomygo.in',
        'x-title': 'AnatomyGo',
      },
      body: JSON.stringify({
        model: req.model,
        models: [req.model, ...req.fallbacks],
        // The fixed system prompt is marked cacheable: Anthropic and Gemini models on OpenRouter cache only what is marked;
        // others cache automatically and ignore the mark.
        messages: req.messages.map((m) => (m.role === 'system' ? {role: 'system', content: [{type: 'text', text: m.content, cache_control: {type: 'ephemeral'}}]} : m)),
        max_tokens: req.maxTokens,
        // No temperature: Claude 5.5 models accept only the default, and thinking needs it.
        stream: true,
        // `exclude`: the thinking isn't sent to us at all (we'd only throw it away).
        reasoning: req.effort === 'none' ? {effort: 'none'} : {effort: req.effort, exclude: true},
        provider: {zdr: true, data_collection: 'deny'},
        usage: {include: true},
      }),
    });
    if (!res.ok || !res.body) throw new ModelError(res.status, `OpenRouter HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    yield* readOpenRouter(res.body);
  };
}

// ── Amazon Bedrock (Claude in Amazon Bedrock, the bedrock-mantle endpoint) ─────────────────────────────────────────
// The same Claude model, billed by AWS (added 12 Dec 2026 when OpenRouter wouldn't take an Indian card). The endpoint
// speaks the Claude Messages API, so this is the official Anthropic SDK pointed at it, with a Bedrock API key (bearer
// token) instead of SigV4 (docs: platform.claude.com › Claude in Amazon Bedrock › Bearer tokens, read 12 Dec 2026):
//  - base URL https://bedrock-mantle.{region}.api.aws/anthropic, model IDs with an `anthropic.` prefix;
//  - the global endpoint type (no premium) is served from ap-south-1 (Mumbai);
//  - thinking from the config's effort (see thinkingParams): adaptive thinking at that effort, or off;
//  - no temperature: the SDK's API version (2026-10-21) rejects sampling parameters;
//  - Bedrock doesn't return a cost, so it is worked out from the token counts at the list price below (Claude Haiku 5.5,
//    prompts up to 100K tokens: $0.10 in, $0.50 out per million; cache reads 0.1×, cache writes 1.25×). Check it
//    against the AWS bill after the first week.
const PRICE: Record<string, {in: number; out: number}> = {
  'anthropic.claude-haiku-5-5': {in: 0.1, out: 0.5},
  'anthropic.claude-sonnet-5-5': {in: 2, out: 10},
};

/** Claude Messages API thinking settings for an effort. Off: Haiku takes `disabled`; Sonnet 5.5 rejects it and
 * takes `between_tools` instead (thinking only between tool calls, and we send no tools, so none). On: adaptive
 * thinking (the model decides how much) at that effort. */
export function thinkingParams(model: string, effort: Effort): {thinking: {type: 'disabled' | 'between_tools' | 'adaptive'}; output_config?: {effort: Exclude<Effort, 'none'>}} {
  if (effort === 'none') return {thinking: {type: /sonnet-5-5/.test(model) ? 'between_tools' : 'disabled'}};
  return {thinking: {type: 'adaptive'}, output_config: {effort}};
}

/** The OpenRouter model name in ask_private.config, as a Bedrock model ID: anthropic/claude-haiku-5.5 → anthropic.claude-haiku-5-5. */
export function bedrockModelId(model: string): string {
  return model.startsWith('anthropic/') ? `anthropic.${model.slice('anthropic/'.length).replace(/\./g, '-')}` : model;
}

export function bedrockCost(model: string, u: {in: number; cacheRead: number; cacheWrite: number; out: number}): number | null {
  const p = PRICE[model];
  if (!p) return null;
  return (u.in * p.in + u.cacheRead * p.in * 0.1 + u.cacheWrite * p.in * 1.25 + u.out * p.out) / 1e6;
}

export function bedrock(opts: {apiKey: string; region?: string; model?: string; client?: Anthropic}): ModelStream {
  const client =
    opts.client ??
    // No SDK retries: a failure goes to the next provider at once, inside the answer's 45 s.
    new Anthropic({apiKey: opts.apiKey, baseURL: `https://bedrock-mantle.${opts.region ?? 'ap-south-1'}.api.aws/anthropic`, maxRetries: 0});
  return async function* (req, signal) {
    const model = opts.model ?? bedrockModelId(req.model);
    const system = req.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const messages = req.messages.filter((m) => m.role !== 'system').map((m) => ({role: m.role as 'user' | 'assistant', content: m.content}));
    const u = {in: 0, cacheRead: 0, cacheWrite: 0, out: 0};
    try {
      const stream = client.messages.stream(
        {
          model,
          max_tokens: req.maxTokens,
          // The fixed system prompt, marked cacheable (it is the same for every question).
          system: [{type: 'text', text: system, cache_control: {type: 'ephemeral'}}],
          messages,
          ...(thinkingParams(model, req.effort) as Record<string, unknown>),
        } as Anthropic.MessageStreamParams,
        {signal},
      );
      let named = false;
      for await (const ev of stream) {
        if (ev.type === 'message_start') {
          const s = ev.message.usage;
          u.in = s.input_tokens ?? 0;
          u.cacheRead = s.cache_read_input_tokens ?? 0;
          u.cacheWrite = s.cache_creation_input_tokens ?? 0;
          u.out = s.output_tokens ?? 0;
        } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta' && ev.delta.text) {
          yield named ? {text: ev.delta.text} : ((named = true), {text: ev.delta.text, model: `bedrock/${model}`});
        } else if (ev.type === 'message_delta') {
          if (ev.usage?.output_tokens != null) u.out = ev.usage.output_tokens;
          if (ev.delta.stop_reason === 'refusal') throw new ModelError(502, 'Bedrock: the model refused');
        }
      }
      yield {usage: {in: u.in + u.cacheRead + u.cacheWrite, cached: u.cacheRead, out: u.out, usd: bedrockCost(model, u)}};
    } catch (e) {
      if (e instanceof ModelError || signal.aborted) throw e;
      // Typed SDK errors carry the HTTP status (APIConnectionError has none: a network failure).
      if (e instanceof Anthropic.APIError) throw new ModelError(typeof e.status === 'number' ? e.status : 502, `Bedrock HTTP ${e.status ?? '-'}: ${e.message.slice(0, 200)}`);
      throw e;
    }
  };
}

// ── Providers in order ────────────────────────────────────────────────────────────────────────────────────────────
/** Account problems (no credit, bad key): the handler pauses Ask only when every provider answers with one of these. */
const ACCOUNT = new Set([401, 402, 403]);

/** Tries each provider in turn until one starts answering. A provider that fails before its first chunk (any HTTP
 * error, a network failure) hands the question to the next; one that fails mid-answer can't, as the student has seen
 * words. If all fail, the error thrown is an account error only if every provider's was (so one empty account doesn't
 * switch Ask off while the other works); otherwise the first outage. */
export function inOrder(providers: {name: string; stream: ModelStream}[]): ModelStream {
  return async function* (req, signal) {
    const failed: ModelError[] = [];
    for (const p of providers) {
      const it = p.stream(req, signal)[Symbol.asyncIterator]();
      let step: IteratorResult<ModelChunk>;
      try {
        step = await it.next();
      } catch (e) {
        if (signal.aborted) throw e;
        const err = e instanceof ModelError ? e : new ModelError(502, e instanceof Error ? e.message : String(e));
        failed.push(new ModelError(err.status, `${p.name}: ${err.message}`));
        console.error('ask provider failed, trying the next', p.name, err.status);
        continue;
      }
      while (!step.done) {
        yield step.value;
        step = await it.next();
      }
      return;
    }
    if (!failed.length) throw new ModelError(503, 'no model provider configured');
    const outage = failed.find((f) => !ACCOUNT.has(f.status));
    throw outage ?? new ModelError(failed[0].status, failed.map((f) => f.message).join(' · '));
  };
}

// ── TeamoRouter (added 12 Dec 2026, a stopgap while OpenRouter and Bedrock wait on payment) ────────────────────────
// An OpenAI-style gateway (api.teamorouter.com/v1) with the same Claude model under its bare ID (claude-haiku-5-5).
// Its stream has OpenRouter's chunk shape, so readOpenRouter reads it. Differences, checked by hand on 12 Dec:
//  - it rejects `reasoning.effort: 'none'`; Claude's own `thinking` (and `output_config`) pass through (thinkingParams);
//  - no cost in the usage: priced from tokens like Bedrock (its own price may be higher: check the wallet);
//  - an empty wallet is an HTTP 400 `insufficient_balance`, read here as 402 so the pause rule treats it as no credit.
export function teamoModelId(model: string): string {
  return model.startsWith('anthropic/') ? model.slice('anthropic/'.length).replace(/\./g, '-') : model;
}

export function teamoRouter(opts: {apiKey: string; url?: string; fetch?: typeof fetch}): ModelStream {
  const url = opts.url ?? 'https://api.teamorouter.com/v1/chat/completions';
  const doFetch = opts.fetch ?? fetch;
  return async function* (req, signal) {
    const model = teamoModelId(req.model);
    const res = await doFetch(url, {
      method: 'POST',
      signal,
      headers: {'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}`},
      body: JSON.stringify({
        model,
        messages: req.messages.map((m) => (m.role === 'system' ? {role: 'system', content: [{type: 'text', text: m.content, cache_control: {type: 'ephemeral'}}]} : m)),
        max_tokens: req.maxTokens,
        stream: true,
        ...thinkingParams(model, req.effort),
        stream_options: {include_usage: true},
      }),
    });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      const status = /insufficient_balance|insufficient_funds/.test(text) ? 402 : res.status;
      throw new ModelError(status, `TeamoRouter HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    let named = false;
    for await (const c of readOpenRouter(res.body)) {
      if (c.usage) {
        const cached = c.usage.cached ?? 0, fresh = Math.max(0, (c.usage.in ?? 0) - cached);
        c.usage = {...c.usage, usd: bedrockCost(`anthropic.${model}`, {in: fresh, cacheRead: cached, cacheWrite: 0, out: c.usage.out ?? 0})};
      }
      if (c.text && !named) {
        named = true;
        c.model = `teamo/${model}`;
      } else delete c.model;
      yield c;
    }
  };
}
