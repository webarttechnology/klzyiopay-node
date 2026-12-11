import { randomUUID } from 'node:crypto';
import { ConnectionError, type KlyzioPayError, errorFromResponse } from './errors.js';
import { type Page, type RequestOptions } from './types.js';
import { VERSION } from './version.js';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';
export type QueryValue = string | number | boolean | null | undefined;
export type FetchFn = typeof globalThis.fetch;

export interface HttpClientConfig {
  apiKey: string;
  /** Origin of the API, e.g. `http://localhost:4000`. `/v1` is appended. */
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  fetch: FetchFn;
  /** Test hook: waits between retries. */
  sleep?: (ms: number) => Promise<void>;
  /** Test hook: source of jitter, in [0, 1). */
  random?: () => number;
}

export interface RequestSpec {
  method: HttpMethod;
  /** Path under `/v1`, starting with `/`. */
  path: string;
  query?: Record<string, QueryValue>;
  /** JSON body. `undefined` sends no body at all (and no Content-Type). */
  body?: unknown;
  options?: RequestOptions;
}

export interface ApiResult<T> {
  data: T;
  requestId: string | null;
  pagination: { has_more: boolean; next_cursor: string | null } | null;
}

/** Statuses worth retrying: rate limited, bad gateway, unavailable, gateway timeout. */
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const INITIAL_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
/** A `Retry-After` longer than this is not waited for: the error is thrown instead. */
const MAX_RETRY_AFTER_MS = 60_000;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `Retry-After` in seconds (delta-seconds or an HTTP date), or `null`. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (value === null || value.trim() === '') return null;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, (date - now) / 1000);
}

/** A new idempotency key: `sdk_` + a random UUID (40 characters, letters, digits, `-` and `_`). */
export const newIdempotencyKey = (): string => `sdk_${randomUUID()}`;

export function userAgent(): string {
  return `klyziopay-node/${VERSION} node/${process.version}`;
}

/**
 * Sends requests to the API: auth, JSON, envelope unwrapping, error mapping, timeouts, and retries
 * with exponential backoff + jitter. POST/PATCH always carry an Idempotency-Key, and the same key is
 * reused for every retry of one call, so a retry can never create a second object.
 */
export class HttpClient {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly config: HttpClientConfig) {
    this.sleep = config.sleep ?? defaultSleep;
    this.random = config.random ?? Math.random;
  }

  async request<T>(spec: RequestSpec): Promise<ApiResult<T>> {
    const { method, options } = spec;
    const url = this.buildUrl(spec.path, spec.query);
    const maxRetries = Math.max(0, options?.maxRetries ?? this.config.maxRetries);
    const timeoutMs = options?.timeoutMs ?? this.config.timeoutMs;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.apiKey}`,
      Accept: 'application/json',
      'User-Agent': userAgent(),
    };
    if (method === 'POST' || method === 'PATCH') {
      headers['Idempotency-Key'] = options?.idempotencyKey ?? newIdempotencyKey();
    }
    let body: string | undefined;
    if (spec.body !== undefined) {
      body = JSON.stringify(spec.body);
      headers['Content-Type'] = 'application/json';
    }

    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        const init: RequestInit = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
        if (body !== undefined) init.body = body;
        response = await this.config.fetch(url, init);
      } catch (cause) {
        if (attempt < maxRetries) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw connectionError(cause, timeoutMs);
      }

      const requestId = response.headers.get('x-request-id');
      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      const parsed = await readJson(response);

      if (response.ok) {
        if (isRecord(parsed) && parsed['success'] === true && 'data' in parsed) {
          const meta = isRecord(parsed['meta']) ? parsed['meta'] : null;
          const pagination = meta && isRecord(meta['pagination']) ? meta['pagination'] : null;
          return {
            data: parsed['data'] as T,
            requestId: meta && typeof meta['request_id'] === 'string' ? meta['request_id'] : requestId,
            pagination: pagination
              ? {
                  has_more: pagination['has_more'] === true,
                  next_cursor: typeof pagination['next_cursor'] === 'string' ? pagination['next_cursor'] : null,
                }
              : null,
          };
        }
        throw errorFromResponse(response.status, null, requestId, retryAfter);
      }

      const error = errorFromResponse(response.status, parsed, requestId, retryAfter);
      if (attempt < maxRetries && this.shouldRetry(method, response.status, error)) {
        const delay = retryAfter !== null ? retryAfter * 1000 : this.backoff(attempt);
        if (delay <= MAX_RETRY_AFTER_MS) {
          await this.sleep(delay);
          continue;
        }
      }
      throw error;
    }
  }

  /** GET a list and turn it into a `Page`. */
  async list<T>(path: string, query: Record<string, QueryValue> | undefined): Promise<Page<T>> {
    const result = await this.request<T[]>({ method: 'GET', path, query });
    return {
      data: Array.isArray(result.data) ? result.data : [],
      hasMore: result.pagination?.has_more ?? false,
      nextCursor: result.pagination?.next_cursor ?? null,
    };
  }

  private shouldRetry(method: HttpMethod, status: number, error: KlyzioPayError): boolean {
    if (!RETRYABLE_STATUSES.has(status)) return false;
    // A payment-network failure on a write is final for that idempotency key: the API stores the
    // failed result and answers it again for the same key. The caller retries with a new key.
    if (method !== 'GET' && error.code === 'PROVIDER_ERROR') return false;
    return true;
  }

  /** Exponential backoff with jitter: 500 ms, 1 s, 2 s, … capped at 8 s, each scaled by 50–100%. */
  private backoff(attempt: number): number {
    const base = Math.min(MAX_DELAY_MS, INITIAL_DELAY_MS * 2 ** attempt);
    return Math.round(base * (0.5 + this.random() * 0.5));
  }

  private buildUrl(path: string, query: Record<string, QueryValue> | undefined): string {
    const url = new URL(`${this.config.baseUrl}/v1${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }
}

async function readJson(response: Response): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return null;
  }
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function connectionError(cause: unknown, timeoutMs: number): ConnectionError {
  const name = cause instanceof Error ? cause.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new ConnectionError({
      code: 'TIMEOUT',
      message: "We couldn't reach KlyzioPay in time. Please try again.",
      detail: `No response from the KlyzioPay API within ${timeoutMs} ms.`,
      cause,
    });
  }
  return new ConnectionError({
    code: 'CONNECTION_ERROR',
    message: "We couldn't reach KlyzioPay. Please try again.",
    detail: `Could not connect to the KlyzioPay API${cause instanceof Error ? `: ${cause.message}` : ''}.`,
    cause,
  });
}

/** Encodes one path segment (an id). */
export const seg = (id: string): string => encodeURIComponent(id);

/**
 * Removes `undefined` keys. Returns `undefined` when nothing is left, so the request goes without a
 * body (the API refuses `{}` under the empty-object rule). `null` values are kept.
 */
export function compactBody(params: object | null | undefined): Record<string, unknown> | undefined {
  if (params === null || params === undefined) return undefined;
  const entries = Object.entries(params).filter(([, v]) => v !== undefined);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}
