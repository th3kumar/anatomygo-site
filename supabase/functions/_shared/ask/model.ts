// The model client: one streamed chat call through OpenRouter, in the OpenAI-style chat format, so going straight to
// a provider later is a change of URL and key, not a rewrite (decision D2).
//
// What we ask OpenRouter for, on every call (field names from openrouter.ai/docs, checked 10 Dec 2026):
//  - `models`: the primary model, then the fallbacks, tried in order when a provider fails or is rate-limited;
//  - `provider.zdr: true` and `provider.data_collection: 'deny'`: only endpoints that keep no prompts and don't train
//    on them (school students use the site);
//  - `reasoning.effort: 'none'`: no hidden thinking; tutoring from given evidence doesn't need it, and it costs
//    seconds. A model whose reasoning is mandatory rejects this, so the bake-off only picks models that accept it;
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
  maxTokens: number;
}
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
        temperature: 0.3,
        stream: true,
        reasoning: {effort: 'none'},
        provider: {zdr: true, data_collection: 'deny'},
        usage: {include: true},
      }),
    });
    if (!res.ok || !res.body) throw new ModelError(res.status, `OpenRouter HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    yield* readOpenRouter(res.body);
  };
}
