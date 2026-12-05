import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Storage } from './storage.js';
export type RunMode = 'development' | 'eval' | 'pass';
export type Message = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string };
export type ChatCompletion = { text: string; input_tokens: number; output_tokens: number };
export interface ChatModel {
  readonly model: string;
  complete(messages: Message[], mode: RunMode): Promise<string>;
  completeWithUsage?(messages: Message[], mode: RunMode): Promise<ChatCompletion>;
}
export interface EmbeddingModel { readonly model: string; embed(texts: string[]): Promise<number[][]> }
const endpoint = z.object({ apiBase: z.url(), apiKey: z.string().min(1), model: z.string().min(1), timeoutMs: z.number().int().positive().default(60_000) });
export type Endpoint = z.input<typeof endpoint>;
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function providerConfig(prefix: 'CHAT' | 'EMBEDDING', env: NodeJS.ProcessEnv = process.env) {
  return endpoint.parse({ apiBase: env[`${prefix}_API_BASE`], apiKey: env[`${prefix}_API_KEY`], model: env[`${prefix}_MODEL`] ?? (prefix === 'EMBEDDING' ? 'text-embedding-v4' : undefined), timeoutMs: Number(env[`${prefix}_TIMEOUT_MS`] ?? 60_000) });
}
export class ChatProvider implements ChatModel {
  readonly model: string;
  private config: z.output<typeof endpoint>;
  constructor(config: Endpoint, private readonly store?: Storage, private readonly cache = false, private readonly fetcher: typeof fetch = fetch) { this.config = endpoint.parse(config); this.model = this.config.model; }
  async complete(messages: Message[], mode: RunMode): Promise<string> {
    return (await this.completeWithUsage(messages, mode)).text;
  }
  async completeWithUsage(messages: Message[], mode: RunMode): Promise<ChatCompletion> {
    const key = digest(['chat', this.config.apiBase, this.model, messages]);
    const useCache = this.cache && mode === 'development';
    const cached = useCache ? this.store?.cacheGet(key) : undefined;
    if (cached !== undefined) return { text: z.string().parse(cached), input_tokens: 0, output_tokens: 0 };
    const r = await this.fetcher(`${this.config.apiBase.replace(/\/+$/, '')}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(this.config.timeoutMs), body: JSON.stringify({ model: this.model, temperature: 0, response_format: { type: 'json_object' }, messages }) });
    if (!r.ok) throw new Error(`Chat HTTP ${r.status}`);
    const result = z.object({
      choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
      usage: z.object({ prompt_tokens: z.number().int().nonnegative(), completion_tokens: z.number().int().nonnegative() }).optional(),
    }).parse(await r.json());
    const text = result.choices[0]!.message.content;
    if (useCache) this.store?.cachePut(key, 'chat', text);
    return { text, input_tokens: result.usage?.prompt_tokens ?? 0, output_tokens: result.usage?.completion_tokens ?? 0 };
  }
}
export class EmbeddingProvider implements EmbeddingModel {
  readonly model: string;
  private config: z.output<typeof endpoint>;
  constructor(config: Endpoint, private readonly store?: Storage, private readonly cache = true, private readonly dimensions?: number, private readonly fetcher: typeof fetch = fetch) { this.config = endpoint.parse(config); this.model = this.config.model; }
  async embed(texts: string[]): Promise<number[][]> {
    const values: number[][] = [];
    for (const text of texts) {
      const key = digest(['embedding', this.config.apiBase, this.model, this.dimensions, text]);
      const cached = this.cache ? this.store?.cacheGet(key) : undefined;
      if (cached !== undefined) { values.push(z.array(z.number().finite()).min(1).parse(cached)); continue; }
      const r = await this.fetcher(`${this.config.apiBase.replace(/\/+$/, '')}/embeddings`, { method: 'POST', headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(this.config.timeoutMs), body: JSON.stringify({ model: this.model, input: [text], ...(this.dimensions ? { dimensions: this.dimensions } : {}) }) });
      if (!r.ok) throw new Error(`Embedding HTTP ${r.status}`);
      const vector = z.object({ data: z.array(z.object({ embedding: z.array(z.number().finite()).min(1) })).length(1) }).parse(await r.json()).data[0]!.embedding;
      values.push(vector); if (this.cache) this.store?.cachePut(key, 'embedding', vector);
    }
    return values;
  }
}
