// OpenRouter client for the two vision calls: one per page (moves and structure)
// and one per diagram (the position). Uses only fetch, so the same code runs in
// the Node harness and in the extension.

import {
  DIAGRAM_PROMPT,
  DIAGRAM_SCHEMA,
  MOVE_PROMPT,
  MOVE_SCHEMA,
  moveUserText,
  PAGE_PROMPT,
  PAGE_SCHEMA,
  diagramUserText,
  normalizeDiagram,
  normalizePage,
  pageUserText,
  type DiagramContext,
  type MoveContext,
  type DiagramReading,
  type PageItems,
} from './prompt.ts';
import type { Token } from './types.ts';

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

const MISTRAL_NANO = 'mistralai/mistral-5-nano';
const DEEPSEEK_FLASH = 'deepseek/deepseek-v4.1-flash-1017';
export const DEFAULT_MODEL = MISTRAL_NANO;
export const DEFAULT_EFFORT = 'low';

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'max';

export interface CallOptions {
  apiKey: string;
  model?: string;
  maxTokens?: number;
  /** How hard the model should think before answering, where the model supports it. */
  reasoningEffort?: ReasoningEffort;
  /** Give up on a single attempt after this long. Dense pages on slow models can otherwise hang for minutes. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  /** In US dollars, as charged by OpenRouter. */
  cost: number;
}

export interface CallResult<T> {
  value: T;
  usage: Usage;
  ms: number;
}

export class OpenRouterError extends Error {
  readonly status: number;
  /** True when retrying cannot help until the account or key is fixed (out of credit, bad key). */
  readonly fatal: boolean;
  constructor(message: string, status: number, fatal: boolean) {
    super(message);
    this.name = 'OpenRouterError';
    this.status = status;
    this.fatal = fatal;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface JsonCall<T> {
  system: string;
  text: string;
  /** data:image/jpeg;base64,... */
  imageDataUrl: string;
  schemaName: string;
  schema: object;
  parse: (raw: unknown) => T;
  /**
   * Whether a parsed answer looks sound. An answer that fails is asked for again, up to two more
   * times; if every attempt fails, the last answer is returned anyway, since a flawed reading
   * still beats none.
   */
  sound?: (value: T) => boolean;
}

async function callJson<T>(call: JsonCall<T>, opts: CallOptions): Promise<CallResult<T>> {
  const model = opts.model ?? DEFAULT_MODEL;
  const nano = model === MISTRAL_NANO;
  const flash = model === DEEPSEEK_FLASH;
  // Nano requires reasoning and supports low, high and max. The DeepSeek
  // snapshot also accepts none when explicitly selected in the harness.
  let effort = opts.reasoningEffort;
  if (nano && effort === 'none') throw new OpenRouterError('Mistral 5 Nano requires reasoning. Use low, high or max.', 400, false);
  if (nano || flash) {
    effort ??= nano ? DEFAULT_EFFORT : 'low';
    if (effort === 'minimal') effort = 'low';
    if (effort === 'medium') effort = 'high';
  }
  const body = {
    model,
    max_tokens: opts.maxTokens ?? 20000,
    messages: [
      { role: 'system', content: call.system },
      {
        role: 'user',
        content: [
          // OpenRouter's guidance: text first, then images.
          { type: 'text', text: call.text },
          { type: 'image_url', image_url: { url: call.imageDataUrl } },
        ],
      },
    ],
    response_format: { type: 'json_schema', json_schema: { name: call.schemaName, strict: true, schema: call.schema } },
    // Only route to endpoints that actually enforce the schema.
    provider: {
      require_parameters: true,
      // Dense pages can time out on slower providers. Prefer fast routes
      // within the price ceiling (USD per million tokens), same model only.
      ...(flash ? {
        order: ['relace/prime', 'wafer/us'],
        sort: 'throughput',
        max_price: { prompt: 0.25, completion: 0.55 },
      } : {}),
    },
    ...(effort ? { reasoning: { effort } } : {}),
  };
  const timeoutMs = opts.timeoutMs ?? 180_000;

  const started = Date.now();
  // Every attempt that reached the model is billed, including those retried for a bad answer.
  const usage: Usage = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0, cost: 0 };
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: Response;
    let json: any;
    try {
      res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      });
      // OpenRouter can report a failure inside a 200 response, so always look at the body.
      json = await res.json().catch((e) => {
        // A timeout after the headers arrive is still a timeout. Treating
        // it as an empty answer would start another full-length request.
        if (timeout.aborted || opts.signal?.aborted) throw e;
        return null;
      });
    } catch (e) {
      if (timeout.aborted) throw new OpenRouterError(`no answer within ${timeoutMs / 1000}s`, 408, false);
      throw e;
    }
    const error = json?.error;
    const status: number = error?.code ?? res.status;
    usage.promptTokens += json?.usage?.prompt_tokens ?? 0;
    usage.completionTokens += json?.usage?.completion_tokens ?? 0;
    usage.reasoningTokens += json?.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
    usage.cost += json?.usage?.cost ?? 0;

    // Give a truncated transcription one more attempt at the model's lowest effort.
    if ((nano || flash) && json?.choices?.[0]?.finish_reason === 'length') {
      if (attempt || effort === 'none') throw new OpenRouterError('model output was cut off', 200, false);
      body.reasoning = { effort: nano ? 'low' : 'none' };
      continue;
    }
    if (!error && res.ok && json?.choices?.[0]?.message?.content) {
      let value: T;
      try {
        value = call.parse(JSON.parse(json.choices[0].message.content));
      } catch (e) {
        // Now and then a model rambles until it runs out of room, or emits broken JSON. A fresh attempt usually behaves.
        if (attempt < 2) continue;
        if (e instanceof Error && !(e instanceof SyntaxError)) throw new OpenRouterError(e.message, 200, false);
        const cutOff = json.choices[0].finish_reason === 'length';
        throw new OpenRouterError(cutOff ? 'model output was cut off before the JSON finished' : 'model did not return valid JSON', 200, false);
      }
      if (call.sound && !call.sound(value) && attempt < 2) continue;
      return { value, usage, ms: Date.now() - started };
    }

    // The provider's own explanation, when there is one, is far more useful than "Provider returned error".
    const upstream = typeof error?.metadata?.raw === 'string' ? `: ${error.metadata.raw.slice(0, 300)}` : '';
    // A success status with no text: the provider stopped before writing anything
    // (cut off while still reasoning, or a hiccup on its side). Worth another try.
    const emptyAnswer = !error && res.ok;
    const finish = json?.choices?.[0]?.finish_reason ?? json?.choices?.[0]?.native_finish_reason;
    const message = emptyAnswer
      ? `the model returned no text${finish ? ` (stopped: ${finish})` : ''}`
      : `${error?.message ?? `HTTP ${res.status}`}${upstream}`;
    const transient =
      emptyAnswer || status === 429 || status === 502 || status === 503 || status === 408 ||
      (status === 402 && error?.metadata?.limit_source === 'openrouter_in_flight_budget');
    // A bad key, no credit, or a key past its own spending limit fails every call the same way.
    const keyLimit = status === 403 && error?.metadata?.limit_source === 'openrouter_key_limit';
    if (!transient || attempt >= 3) throw new OpenRouterError(message, status, status === 401 || status === 402 || keyLimit);
    const retryAfter = Number(res.headers.get('retry-after'));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt);
  }
}

/**
 * Whether a page reading has fallen into a loop. Now and then the model starts writing the same
 * move over and over (seen as "31.Qd7 switch" five times where the book printed "31.Qd7+") and
 * then stops, losing every move after it. A book never prints the same move twice with the same
 * words, so the same move on the same tokens twice gives it away. (Two different moves on one
 * token do happen, where the text layer ran two words together.)
 */
export function repeatsItself(page: PageItems): boolean {
  const seen = new Set<string>();
  for (const item of page.items) {
    if (!item.t.length) continue;
    const key = `${item.t.join(',')}|${item.m}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/** Read the moves and structure of one page. `tokens` already contain a marker for each diagram. */
export function readPage(tokens: Token[], imageDataUrl: string, opts: CallOptions): Promise<CallResult<PageItems>> {
  const ids = new Set(tokens.map((t) => t.id));
  return callJson(
    {
      system: PAGE_PROMPT,
      text: pageUserText(tokens),
      imageDataUrl,
      schemaName: 'page_reading',
      schema: PAGE_SCHEMA,
      parse: (raw) => {
        if (!Array.isArray((raw as Partial<PageItems>)?.items)) throw new Error('missing items');
        const page = normalizePage(raw);
        for (const item of page.items) {
          item.t = [...new Set(item.t.filter((id) => ids.has(id)))];
          if (item.k === 'diagram' || item.k === 'game') continue;
          // A schema-valid response can still collapse an entire line into
          // one highlight. cleanSan would silently discard all but one move.
          if (!item.m.trim() || (!item.p && /\s/.test(item.m.trim()))) throw new Error('expected one move per annotation');
        }
        return page;
      },
      sound: (page) => !repeatsItself(page),
    },
    opts,
  );
}

/** Read one move again from a magnified crop of where it is printed. Returns "" if it cannot be made out. */
export function readMove(imageDataUrl: string, context: MoveContext, opts: CallOptions): Promise<CallResult<string>> {
  return callJson(
    {
      system: MOVE_PROMPT,
      text: moveUserText(context),
      imageDataUrl,
      schemaName: 'move_reading',
      schema: MOVE_SCHEMA,
      parse: (raw: any) => String(raw?.m ?? '').trim(),
    },
    { maxTokens: 4000, ...opts },
  );
}

/** Read the position from a close crop of one diagram, given whatever is known about it locally. */
export function readDiagram(imageDataUrl: string, context: DiagramContext, opts: CallOptions): Promise<CallResult<DiagramReading>> {
  return callJson(
    {
      system: DIAGRAM_PROMPT,
      text: diagramUserText(context),
      imageDataUrl,
      schemaName: 'diagram_reading',
      schema: DIAGRAM_SCHEMA,
      parse: normalizeDiagram,
    },
    { maxTokens: 8000, ...opts },
  );
}
