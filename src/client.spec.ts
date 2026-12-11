import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KlyzioPay } from './client.js';
import {
  APIError,
  AuthenticationError,
  ConflictError,
  ConnectionError,
  KlyzioPayError,
  NotFoundError,
  PermissionError,
  RateLimitError,
  ValidationError,
} from './errors.js';
import { parseRetryAfter } from './http.js';
import KlyzioPayDefault, { webhooks as standaloneWebhooks } from './index.js';
import { BASE_URL, PAYMENT, TEST_KEY, fail, makeClient, ok, page } from './test-support/helpers.js';
import { VERSION } from './version.js';

const IDEMPOTENCY_KEY = /^sdk_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('KlyzioPay constructor', () => {
  it('reads the mode from the key', () => {
    expect(new KlyzioPay(TEST_KEY, { baseUrl: BASE_URL }).mode).toBe('test');
    expect(new KlyzioPay('kp_live_sk_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345', { baseUrl: BASE_URL }).mode).toBe('live');
  });

  it('refuses a missing or non-secret key', () => {
    expect(() => new KlyzioPay('', { baseUrl: BASE_URL })).toThrow(/API key is required/);
    expect(() => new KlyzioPay('kp_test_pk_abc', { baseUrl: BASE_URL })).toThrow(/kp_test_sk_/);
    expect(() => new KlyzioPay('sk_test_abc', { baseUrl: BASE_URL })).toThrow(/kp_test_sk_/);
  });

  it('requires baseUrl', () => {
    expect(() => new KlyzioPay(TEST_KEY, undefined as unknown as { baseUrl: string })).toThrow(/baseUrl is required/);
    expect(() => new KlyzioPay(TEST_KEY, { baseUrl: '' })).toThrow(/baseUrl is required/);
    expect(() => new KlyzioPay(TEST_KEY, { baseUrl: 'not a url' })).toThrow(/not a valid URL/);
    expect(() => new KlyzioPay(TEST_KEY, { baseUrl: 'ftp://x.example' })).toThrow(/https/);
  });

  it('accepts a trailing slash or /v1 on baseUrl without doubling it', async () => {
    for (const baseUrl of ['http://localhost:4000/', 'http://localhost:4000/v1', 'http://localhost:4000/v1/']) {
      const { client, calls } = makeClient([ok(PAYMENT)], { baseUrl });
      await client.payments.retrieve(PAYMENT.id);
      expect(calls[0]?.url).toBe(`http://localhost:4000/v1/payments/${PAYMENT.id}`);
    }
  });

  it('exports the client as default and named, and a key-less webhooks helper', () => {
    expect(KlyzioPayDefault).toBe(KlyzioPay);
    expect(typeof standaloneWebhooks.constructEvent).toBe('function');
  });

  it('keeps VERSION in step with package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});

describe('request building', () => {
  it('sends auth, user agent, JSON and an automatic idempotency key on create', async () => {
    const { client, calls } = makeClient([ok(PAYMENT, 201)]);
    const params = {
      amount: 49900,
      currency: 'INR' as const,
      return_url: 'https://your-site.example/thanks',
      reference: 'order_1042',
      customer: null,
    };
    const payment = await client.payments.create(params);

    expect(payment).toEqual(PAYMENT);
    const call = calls[0]!;
    expect(call.method).toBe('POST');
    expect(call.url).toBe(`${BASE_URL}/v1/payments`);
    expect(call.headers['authorization']).toBe(`Bearer ${TEST_KEY}`);
    expect(call.headers['content-type']).toBe('application/json');
    expect(call.headers['accept']).toBe('application/json');
    expect(call.headers['user-agent']).toBe(`klyziopay-node/${VERSION} node/${process.version}`);
    expect(call.headers['idempotency-key']).toMatch(IDEMPOTENCY_KEY);
    expect(JSON.parse(call.body!)).toEqual(params);
  });

  it('uses the caller idempotency key', async () => {
    const { client, calls } = makeClient([ok(PAYMENT, 201)]);
    await client.payments.create(
      { amount: 49900, currency: 'INR', return_url: 'https://x.example/r' },
      { idempotencyKey: 'order_1042_1' },
    );
    expect(calls[0]?.headers['idempotency-key']).toBe('order_1042_1');
  });

  it('generates a different key per call', async () => {
    const { client, calls } = makeClient([ok(PAYMENT, 201), ok(PAYMENT, 201)]);
    const p = { amount: 100, currency: 'INR' as const, return_url: 'https://x.example/r' };
    await client.payments.create(p);
    await client.payments.create(p);
    expect(calls[0]?.headers['idempotency-key']).not.toBe(calls[1]?.headers['idempotency-key']);
  });

  it('sends no idempotency key, body or content type on GET', async () => {
    const { client, calls } = makeClient([ok(PAYMENT)]);
    await client.payments.retrieve(PAYMENT.id);
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.headers['idempotency-key']).toBeUndefined();
    expect(calls[0]?.headers['content-type']).toBeUndefined();
    expect(calls[0]?.body).toBeUndefined();
  });

  it('encodes ids in the path', async () => {
    const { client, calls } = makeClient([ok(PAYMENT)]);
    await client.payments.retrieve('pay_../x?y');
    expect(calls[0]?.url).toBe(`${BASE_URL}/v1/payments/pay_..%2Fx%3Fy`);
  });

  it('builds list query parameters and skips undefined ones', async () => {
    const { client, calls } = makeClient([page([], false, null)]);
    await client.payments.list({ status: 'succeeded', limit: 10, q: undefined });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/v1/payments');
    expect(Object.fromEntries(url.searchParams)).toEqual({ status: 'succeeded', limit: '10' });
  });

  it('full refund sends no body (never {})', async () => {
    const { client, calls } = makeClient([ok({ id: 'rf_1' }, 201), ok({ id: 'rf_2' }, 201)]);
    await client.payments.refund(PAYMENT.id);
    await client.payments.refund(PAYMENT.id, { amount: undefined, reason: undefined });
    for (const call of calls) {
      expect(call.url).toBe(`${BASE_URL}/v1/payments/${PAYMENT.id}/refunds`);
      expect(call.method).toBe('POST');
      expect(call.body).toBeUndefined();
      expect(call.headers['content-type']).toBeUndefined();
      expect(call.headers['idempotency-key']).toMatch(IDEMPOTENCY_KEY);
    }
  });

  it('partial refund sends amount and reason, keeping nulls', async () => {
    const { client, calls } = makeClient([ok({ id: 'rf_1' }, 201)]);
    await client.payments.refund(PAYMENT.id, { amount: 20000, reason: null }, { idempotencyKey: 'refund_1042_1' });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ amount: 20000, reason: null });
    expect(calls[0]?.headers['idempotency-key']).toBe('refund_1042_1');
  });

  it('maps every webhook endpoint, delivery and event method to its route', async () => {
    const { client, calls } = makeClient(Array.from({ length: 12 }, () => ok({ id: 'x' })));
    await client.webhookEndpoints.create({ url: 'https://x.example/wh', enabled_events: ['*'] });
    await client.webhookEndpoints.retrieve('we_1');
    await client.webhookEndpoints.update('we_1', { status: 'disabled' });
    await client.webhookEndpoints.del('we_1');
    await client.webhookEndpoints.rotateSecret('we_1');
    await client.webhookEndpoints.rotateSecret('we_1', { expire_previous_in_hours: 0 });
    await client.webhookEndpoints.sendTest('we_1');
    await client.webhookDeliveries.retry('whd_1');
    await client.events.retrieve('evt_1');
    await client.refunds.retrieve('rf_1');

    const seen = calls.map((c) => `${c.method} ${new URL(c.url).pathname} ${c.body ?? '-'}`);
    expect(seen).toEqual([
      'POST /v1/webhook_endpoints {"url":"https://x.example/wh","enabled_events":["*"]}',
      'GET /v1/webhook_endpoints/we_1 -',
      'PATCH /v1/webhook_endpoints/we_1 {"status":"disabled"}',
      'DELETE /v1/webhook_endpoints/we_1 -',
      'POST /v1/webhook_endpoints/we_1/rotate_secret -',
      'POST /v1/webhook_endpoints/we_1/rotate_secret {"expire_previous_in_hours":0}',
      'POST /v1/webhook_endpoints/we_1/test -',
      'POST /v1/webhook_deliveries/whd_1/retry -',
      'GET /v1/events/evt_1 -',
      'GET /v1/refunds/rf_1 -',
    ]);
    expect(calls[2]?.headers['idempotency-key']).toMatch(IDEMPOTENCY_KEY); // PATCH
    expect(calls[3]?.headers['idempotency-key']).toBeUndefined(); // DELETE
  });

  it('list routes carry their filters', async () => {
    const { client, calls } = makeClient([page([], false, null), page([], false, null), page([], false, null), page([], false, null)]);
    await client.refunds.list({ payment_id: PAYMENT.id, status: 'pending' });
    await client.events.list({ type: 'payment.*', created_after: '2026-12-01T00:00:00Z' });
    await client.webhookEndpoints.list();
    await client.webhookEndpoints.listDeliveries('we_1', { status: 'failed', limit: 5 });
    const seen = calls.map((c) => {
      const u = new URL(c.url);
      return `${u.pathname}?${u.searchParams.toString()}`;
    });
    expect(seen).toEqual([
      `/v1/refunds?payment_id=${PAYMENT.id}&status=pending`,
      '/v1/events?type=payment.*&created_after=2026-12-01T00%3A00%3A00Z',
      '/v1/webhook_endpoints?',
      '/v1/webhook_endpoints/we_1/deliveries?status=failed&limit=5',
    ]);
  });
});

describe('error mapping', () => {
  const cases: [number, string, new (...a: never[]) => KlyzioPayError][] = [
    [400, 'VALIDATION_ERROR', ValidationError],
    [401, 'UNAUTHORIZED', AuthenticationError],
    [403, 'ACCOUNT_NOT_APPROVED', PermissionError],
    [404, 'NOT_FOUND', NotFoundError],
    [409, 'IDEMPOTENCY_CONFLICT', ConflictError],
    [409, 'REFUND_NOT_ALLOWED', ConflictError],
    [429, 'RATE_LIMITED', RateLimitError],
    [500, 'INTERNAL_ERROR', APIError],
    [503, 'PAYMENTS_UNAVAILABLE', APIError],
  ];

  for (const [status, code, ErrorClass] of cases) {
    it(`${status} ${code} → ${ErrorClass.name}`, async () => {
      const { client } = makeClient([fail(status, code, { detail: 'tech', fields: [{ field: 'amount', issue: 'bad' }] })], {
        maxRetries: 0,
      });
      const err = await client.payments.retrieve(PAYMENT.id).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ErrorClass);
      expect(err).toBeInstanceOf(KlyzioPayError);
      expect(err).toMatchObject({
        code,
        message: 'Friendly message.',
        detail: 'tech',
        fields: [{ field: 'amount', issue: 'bad' }],
        requestId: `req_${status}`,
        statusCode: status,
        name: ErrorClass.name,
      });
    });
  }

  it('handles a non-JSON error body (e.g. a proxy page)', async () => {
    const { client } = makeClient(
      [new Response('<html>Bad gateway</html>', { status: 500, headers: { 'x-request-id': 'req_hdr' } })],
      { maxRetries: 0 },
    );
    const err = (await client.payments.retrieve(PAYMENT.id).catch((e: unknown) => e)) as APIError;
    expect(err).toBeInstanceOf(APIError);
    expect(err.code).toBe('INTERNAL_ERROR');
    expect(err.requestId).toBe('req_hdr');
    expect(err.fields).toEqual([]);
  });

  it('treats a 2xx without the success envelope as an APIError', async () => {
    const { client } = makeClient([new Response('{"hello":1}', { status: 200 })]);
    const err = (await client.payments.retrieve(PAYMENT.id).catch((e: unknown) => e)) as APIError;
    expect(err).toBeInstanceOf(APIError);
    expect(err.code).toBe('INVALID_RESPONSE');
  });

  it('wraps network failures and timeouts in ConnectionError', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const { client } = makeClient([new TypeError('fetch failed'), timeout], { maxRetries: 0 });
    const a = (await client.payments.retrieve(PAYMENT.id).catch((e: unknown) => e)) as ConnectionError;
    const b = (await client.payments.retrieve(PAYMENT.id).catch((e: unknown) => e)) as ConnectionError;
    expect(a).toBeInstanceOf(ConnectionError);
    expect(a.code).toBe('CONNECTION_ERROR');
    expect(a.statusCode).toBeNull();
    expect(a.requestId).toBeNull();
    expect(b.code).toBe('TIMEOUT');
  });
});

describe('retries', () => {
  it('retries 503 then succeeds, reusing the same idempotency key', async () => {
    const { client, calls, sleeps } = makeClient([
      fail(503, 'PAYMENTS_UNAVAILABLE'),
      new TypeError('fetch failed'),
      ok(PAYMENT, 201),
    ]);
    const payment = await client.payments.create({ amount: 100, currency: 'INR', return_url: 'https://x.example/r' });
    expect(payment.id).toBe(PAYMENT.id);
    expect(calls).toHaveLength(3);
    const keys = new Set(calls.map((c) => c.headers['idempotency-key']));
    expect(keys.size).toBe(1);
    expect([...keys][0]).toMatch(IDEMPOTENCY_KEY);
    // random() = 1 → full delay: 500 ms, then 1 000 ms.
    expect(sleeps).toEqual([500, 1000]);
  });

  it('reuses the caller key across retries', async () => {
    const { client, calls } = makeClient([fail(502, 'BAD_GATEWAY'), ok({ id: 'rf_1' }, 201)]);
    await client.payments.refund(PAYMENT.id, { amount: 100 }, { idempotencyKey: 'refund_x_1' });
    expect(calls.map((c) => c.headers['idempotency-key'])).toEqual(['refund_x_1', 'refund_x_1']);
  });

  it('gives up after maxRetries and throws the last error', async () => {
    const { client, calls, sleeps } = makeClient([fail(504, 'GATEWAY_TIMEOUT'), fail(504, 'GATEWAY_TIMEOUT'), fail(504, 'GATEWAY_TIMEOUT')]);
    const err = await client.payments.retrieve(PAYMENT.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(APIError);
    expect(calls).toHaveLength(3); // 1 + maxRetries (2)
    expect(sleeps).toEqual([500, 1000]);
  });

  it('honours Retry-After on 429', async () => {
    const { client, sleeps } = makeClient([fail(429, 'RATE_LIMITED', { headers: { 'retry-after': '3' } }), ok(PAYMENT)]);
    await client.payments.retrieve(PAYMENT.id);
    expect(sleeps).toEqual([3000]);
  });

  it('does not wait for a Retry-After longer than 60 s', async () => {
    const { client, calls } = makeClient([fail(429, 'RATE_LIMITED', { headers: { 'retry-after': '120' } })]);
    const err = (await client.payments.retrieve(PAYMENT.id).catch((e: unknown) => e)) as RateLimitError;
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err.retryAfterSeconds).toBe(120);
    expect(calls).toHaveLength(1);
  });

  it('never retries other 4xx, IDEMPOTENCY_CONFLICT or 500', async () => {
    for (const [status, code] of [
      [400, 'VALIDATION_ERROR'],
      [401, 'UNAUTHORIZED'],
      [404, 'NOT_FOUND'],
      [409, 'IDEMPOTENCY_CONFLICT'],
      [500, 'INTERNAL_ERROR'],
    ] as const) {
      const { client, calls } = makeClient([fail(status, code)]);
      await expect(client.payments.create({ amount: 100, currency: 'INR', return_url: 'https://x.example/r' })).rejects.toBeInstanceOf(
        KlyzioPayError,
      );
      expect(calls).toHaveLength(1);
    }
  });

  it('does not retry a write that failed at the payment network (502 PROVIDER_ERROR)', async () => {
    const { client, calls } = makeClient([fail(502, 'PROVIDER_ERROR')]);
    const err = (await client.payments
      .create({ amount: 100, currency: 'INR', return_url: 'https://x.example/r' })
      .catch((e: unknown) => e)) as APIError;
    expect(err.code).toBe('PROVIDER_ERROR');
    expect(calls).toHaveLength(1);
  });

  it('respects per-request maxRetries', async () => {
    const { client, calls } = makeClient([fail(503, 'X'), fail(503, 'X')]);
    await expect(client.payments.retrieve(PAYMENT.id, { maxRetries: 0 })).rejects.toBeInstanceOf(APIError);
    expect(calls).toHaveLength(1);
  });

  it('caps the backoff at 8 s and applies jitter', async () => {
    const { client, sleeps } = makeClient(
      [...Array.from({ length: 6 }, () => fail(503, 'X')), ok(PAYMENT)],
      { maxRetries: 6 },
    );
    await client.payments.retrieve(PAYMENT.id);
    expect(sleeps).toEqual([500, 1000, 2000, 4000, 8000, 8000]);
  });

  it('parses Retry-After as seconds or an HTTP date', () => {
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter('5')).toBe(5);
    expect(parseRetryAfter('nonsense')).toBeNull();
    const now = Date.parse('2026-12-08T10:00:00Z');
    expect(parseRetryAfter('Tue, 08 Dec 2026 10:00:10 GMT', now)).toBe(10);
  });
});

describe('pagination', () => {
  const p = (n: number) => ({ ...PAYMENT, id: `pay_${n}` });

  it('await gives the first page', async () => {
    const { client } = makeClient([page([p(1), p(2)], true, 'cur_2')]);
    const first = await client.payments.list({ limit: 2 });
    expect(first.data.map((x) => x.id)).toEqual(['pay_1', 'pay_2']);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBe('cur_2');
  });

  it('for await walks every page, keeping filters and moving the cursor', async () => {
    const { client, calls } = makeClient([
      page([p(1), p(2)], true, 'cur_2'),
      page([p(3)], true, 'cur_3'),
      page([], false, null),
    ]);
    const ids: string[] = [];
    for await (const payment of client.payments.list({ limit: 2, status: 'succeeded' })) ids.push(payment.id);
    expect(ids).toEqual(['pay_1', 'pay_2', 'pay_3']);
    const queries = calls.map((c) => Object.fromEntries(new URL(c.url).searchParams));
    expect(queries).toEqual([
      { limit: '2', status: 'succeeded' },
      { limit: '2', status: 'succeeded', cursor: 'cur_2' },
      { limit: '2', status: 'succeeded', cursor: 'cur_3' },
    ]);
  });

  it('starts from a given cursor', async () => {
    const { client, calls } = makeClient([page([p(9)], false, null)]);
    await client.payments.list({ cursor: 'cur_start' });
    expect(new URL(calls[0]!.url).searchParams.get('cursor')).toBe('cur_start');
  });

  it('requests the first page only once when awaited and then iterated', async () => {
    const { client, calls } = makeClient([page([p(1)], false, null)]);
    const list = client.payments.list();
    await list;
    const ids: string[] = [];
    for await (const x of list) ids.push(x.id);
    expect(ids).toEqual(['pay_1']);
    expect(calls).toHaveLength(1);
  });

  it('autoPagingEach stops when the handler returns false', async () => {
    const { client, calls } = makeClient([page([p(1), p(2)], true, 'c2'), page([p(3)], false, null)]);
    const seen: string[] = [];
    await client.payments.list().autoPagingEach((x) => {
      seen.push(x.id);
      return x.id !== 'pay_2';
    });
    expect(seen).toEqual(['pay_1', 'pay_2']);
    expect(calls).toHaveLength(1);
  });

  it('autoPagingToArray collects up to the limit', async () => {
    const { client } = makeClient([page([p(1), p(2)], true, 'c2'), page([p(3), p(4)], true, 'c3')]);
    const items = await client.payments.list().autoPagingToArray({ limit: 3 });
    expect(items.map((x) => x.id)).toEqual(['pay_1', 'pay_2', 'pay_3']);
    await expect(client.payments.list().autoPagingToArray({ limit: 0 })).rejects.toBeInstanceOf(RangeError);
  });

  it('stops when has_more is true but no cursor is given', async () => {
    const { client, calls } = makeClient([page([p(1)], true, null)]);
    const items = await client.payments.list().autoPagingToArray({ limit: 100 });
    expect(items).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('a list without pagination meta is a single page', async () => {
    const { client } = makeClient([ok([p(1)])]);
    const first = await client.webhookEndpoints.list();
    expect(first).toEqual({ data: [p(1)], hasMore: false, nextCursor: null });
  });

  it('errors reject both await and iteration', async () => {
    const { client } = makeClient([fail(401, 'UNAUTHORIZED')]);
    const list = client.payments.list();
    await expect(list).rejects.toBeInstanceOf(AuthenticationError);
    await expect(
      (async () => {
        const ids: string[] = [];
        for await (const x of list) ids.push(x.id);
      })(),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });
});
