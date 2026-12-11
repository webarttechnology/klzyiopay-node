// Test-only helpers. Excluded from the build (tsconfig.build.json) and not a test file itself.
import { KlyzioPay, type KlyzioPayOptions } from '../client.js';

export const TEST_KEY = 'kp_test_sk_abcdefghijklmnopqrstuvwxyz012345';
export const BASE_URL = 'http://localhost:4000';

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

export type FakeReply = Response | Error | (() => Response | Error);

/** A fake `fetch` that answers from a queue and records each call. */
export function fakeFetch(replies: FakeReply[]) {
  const calls: RecordedCall[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers,
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    const next = replies.shift();
    if (next === undefined) throw new Error('fakeFetch: no reply queued');
    const reply = typeof next === 'function' ? next() : next;
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { fn: fn as typeof globalThis.fetch, calls };
}

export function ok(data: unknown, status = 200, meta: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ success: true, data, meta: { request_id: 'req_ok', ...meta } }), {
    status,
    headers: { 'content-type': 'application/json', 'x-request-id': 'req_ok' },
  });
}

export function page(data: unknown[], hasMore: boolean, nextCursor: string | null): Response {
  return ok(data, 200, { pagination: { has_more: hasMore, next_cursor: nextCursor } });
}

export function fail(
  status: number,
  code: string,
  extra: { detail?: string | null; fields?: unknown[]; headers?: Record<string, string> } = {},
): Response {
  return new Response(
    JSON.stringify({
      success: false,
      error: {
        code,
        message: 'Friendly message.',
        detail: extra.detail ?? null,
        fields: extra.fields ?? [],
        request_id: `req_${status}`,
      },
    }),
    { status, headers: { 'content-type': 'application/json', ...extra.headers } },
  );
}

/** A client with a fake fetch and a recorded, instant sleep. */
export function makeClient(replies: FakeReply[], options: Partial<KlyzioPayOptions> = {}) {
  const fetch = fakeFetch(replies);
  const sleeps: number[] = [];
  const client = new KlyzioPay(TEST_KEY, {
    baseUrl: BASE_URL,
    fetch: fetch.fn,
    ...options,
    // Internal test hooks (not public options).
    ...({ sleep: async (ms: number) => void sleeps.push(ms), random: () => 1 } as object),
  });
  return { client, calls: fetch.calls, sleeps };
}

export const PAYMENT = {
  id: 'pay_7Hn3vBc9WdKq2xLm4RtA',
  mode: 'test',
  amount: 49900,
  currency: 'INR',
  status: 'pending',
  failure_code: null,
  amount_refunded: 0,
  description: null,
  reference: 'order_1042',
  customer: { name: 'Ananya Iyer', email: 'ananya@example.com', phone: null },
  method: null,
  checkout_url: 'https://pay.example/checkout/x',
  return_url: 'https://your-site.example/thanks',
  mandate_id: null,
  created_at: '2026-11-17T10:00:00.000Z',
  updated_at: '2026-11-17T10:00:01.000Z',
} as const;
