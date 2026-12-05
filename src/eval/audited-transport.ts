import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
export type ApiService = 'CHAT' | 'EMBEDDING' | 'JUDGE';
export type ApiContext = { phase: string; system?: string; case_id?: string; trial?: number; preparation_attempt?: number };
export class AuditedTransport {
  context: ApiContext = { phase: 'preparation' };
  private tail = Promise.resolve();
  private lastStart = 0;
  private sequence = 0;
  constructor(readonly root: string, private readonly secrets: string[], private readonly nativeFetch: typeof fetch = fetch,
    private readonly intervalMs = 1000, private readonly pause: (ms: number) => Promise<unknown> = delay) {
    mkdirSync(root, { recursive: true });
    const path = resolve(root, 'api-attempts.jsonl');
    if (existsSync(path)) for (const line of readFileSync(path, 'utf8').trim().split(/\r?\n/).filter(Boolean)) {
      const row = JSON.parse(line) as { id?: number }; this.sequence = Math.max(this.sequence, row.id ?? 0);
    }
  }
  redact(value: unknown) {
    let text = String(value);
    for (const secret of this.secrets.filter(Boolean)) text = text.split(secret).join('[REDACTED]');
    return text.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]');
  }
  private log(row: unknown) { appendFileSync(resolve(this.root, 'api-attempts.jsonl'), this.redact(JSON.stringify(row)) + '\n'); }
  forService(service: ApiService, timeoutMs = 60_000): typeof fetch {
    return (input, init) => {
      const context = { ...this.context };
      const result = this.tail.then(() => this.perform(service, context, input, init, timeoutMs));
      this.tail = result.then(() => undefined, () => undefined);
      return result;
    };
  }
  private async perform(service: ApiService, context: ApiContext, input: Parameters<typeof fetch>[0], init: RequestInit | undefined, timeoutMs: number) {
    const url = new URL(String(input)), endpoint = `${url.origin}${url.pathname}`;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const wait = Math.max(0, this.intervalMs - (Date.now() - this.lastStart));
      if (wait) await this.pause(wait);
      this.lastStart = Date.now(); const started = this.lastStart, id = ++this.sequence;
      // Deliberately whitelist body/endpoint; authorization headers and URL query credentials never enter the ledger.
      this.log({ kind: 'request', id, service, context, attempt, at: new Date().toISOString(), endpoint, body: String(init?.body ?? '') });
      let response: Response;
      try {
        // Queue time is separate from the configured on-wire request timeout.
        response = await this.nativeFetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        this.log({ kind: 'transport_error', id, service, context, attempt, duration_ms: Date.now() - started, error: this.redact(error) });
        throw new Error(`${service} transport failed: ${this.redact(error)}`);
      }
      const body = await response.clone().text();
      this.log({ kind: 'response', id, service, context, attempt, status: response.status, duration_ms: Date.now() - started, body });
      if (![429, 502, 503, 504].includes(response.status) || attempt === 5) {
        const safeBody = this.redact(body);
        return safeBody === body ? response : new Response(safeBody, { status: response.status, headers: { 'Content-Type': response.headers.get('content-type') ?? 'application/json' } });
      }
      const retryAfter = response.headers.get('retry-after');
      const suggested = retryAfter ? (/^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()) : 0;
      const backoff = Math.min(30_000, Math.max(5000 * 2 ** (attempt - 1), Number.isFinite(suggested) ? suggested : 0));
      this.log({ kind: 'backoff', id, service, context, status: response.status, delay_ms: backoff });
      console.log(JSON.stringify({ event: 'api_backoff', service, status: response.status, delay_ms: backoff, ...context }));
      await this.pause(backoff);
    }
    throw new Error('unreachable transport retry limit');
  }
}
