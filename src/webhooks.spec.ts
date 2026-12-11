import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KlyzioPay } from './client.js';
import { SignatureVerificationError } from './errors.js';
import { BASE_URL, PAYMENT, TEST_KEY } from './test-support/helpers.js';
import { type KlyzioPayEvent } from './types.js';
import { Webhook, Webhooks, computeSignature, webhooks } from './webhooks.js';

// Known-answer vector from the Standard Webhooks specification test suite.
const VECTOR = {
  secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
  id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
  timestamp: 1614265330,
  payload: '{"test": 2432232314}',
  signature: 'g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
};

const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
const OTHER_SECRET = `whsec_${Buffer.from('another-secret-key-32-bytes-long').toString('base64')}`;
const NOW = 1_765_188_902; // 2025-12-08T10:15:02Z, frozen clock for every test

const EVENT = {
  id: 'evt_8sKq2LmN4pR7tV1xZ3bC5dF6',
  type: 'payment.succeeded',
  mode: 'test',
  created_at: '2026-12-08T10:15:02.113Z',
  data: { object: { ...PAYMENT, status: 'succeeded', checkout_url: null } },
};
const BODY = JSON.stringify(EVENT);

function signed(body: string | Buffer = BODY, opts: { secret?: string; timestamp?: number; id?: string } = {}) {
  return webhooks.generateTestHeaders({
    payload: body,
    secret: opts.secret ?? SECRET,
    id: opts.id ?? EVENT.id,
    timestamp: opts.timestamp ?? NOW,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW * 1000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('signature scheme', () => {
  it('matches the Standard Webhooks known-answer vector (hardcoded and recomputed)', () => {
    const key = Buffer.from(VECTOR.secret.slice('whsec_'.length), 'base64');
    const recomputed = createHmac('sha256', key)
      .update(`${VECTOR.id}.${VECTOR.timestamp}.${VECTOR.payload}`)
      .digest('base64');
    expect(recomputed).toBe(VECTOR.signature);
    expect(computeSignature(VECTOR.secret, VECTOR.id, VECTOR.timestamp, VECTOR.payload)).toBe(VECTOR.signature);
    expect(computeSignature(VECTOR.secret, VECTOR.id, VECTOR.timestamp, Buffer.from(VECTOR.payload))).toBe(
      VECTOR.signature,
    );
  });

  it('verifies the known-answer vector at its own time', () => {
    vi.setSystemTime(VECTOR.timestamp * 1000);
    const headers = {
      'webhook-id': VECTOR.id,
      'webhook-timestamp': String(VECTOR.timestamp),
      'webhook-signature': `v1,${VECTOR.signature}`,
    };
    expect(webhooks.verifySignature(VECTOR.payload, headers, VECTOR.secret)).toBe(true);
  });

  it('generateTestHeaders gives the documented header set', () => {
    const headers = signed();
    expect(headers['webhook-id']).toBe(EVENT.id);
    expect(headers['webhook-timestamp']).toBe(String(NOW));
    expect(headers['webhook-signature']).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);
    expect(headers['content-type']).toBe('application/json');
  });

  it('generateTestHeaders defaults id and timestamp', () => {
    const headers = webhooks.generateTestHeaders({ payload: BODY, secret: SECRET });
    expect(headers['webhook-id']).toMatch(/^evt_test_[0-9a-f]{24}$/);
    expect(headers['webhook-timestamp']).toBe(String(NOW));
    expect(webhooks.verifySignature(BODY, headers, SECRET)).toBe(true);
  });
});

describe('constructEvent', () => {
  it('returns the typed event for a valid string body', () => {
    const event = webhooks.constructEvent(BODY, signed(), SECRET);
    expect(event).toEqual(EVENT);
    if (event.type === 'payment.succeeded') {
      // Type narrowing: data.object is a Payment here.
      expect(event.data.object.reference).toBe('order_1042');
    } else {
      throw new Error('expected payment.succeeded');
    }
  });

  it('accepts a Buffer body (express.raw) and string[] header values', () => {
    const headers = signed();
    const nodeHeaders = { ...headers, 'webhook-signature': [headers['webhook-signature']] };
    expect(webhooks.constructEvent(Buffer.from(BODY), nodeHeaders, SECRET).id).toBe(EVENT.id);
  });

  it('accepts a Fetch Headers object and mixed-case header names', () => {
    const headers = signed();
    expect(webhooks.constructEvent(BODY, new Headers(headers), SECRET).id).toBe(EVENT.id);
    const upper = {
      'Webhook-Id': headers['webhook-id'],
      'Webhook-Timestamp': headers['webhook-timestamp'],
      'Webhook-Signature': headers['webhook-signature'],
    };
    expect(webhooks.constructEvent(BODY, upper, SECRET).id).toBe(EVENT.id);
  });

  it('works on non-ASCII bodies (UTF-8 bytes)', () => {
    const body = JSON.stringify({ ...EVENT, data: { object: { ...EVENT.data.object, description: 'Chai ☕ ₹' } } });
    expect(webhooks.constructEvent(Buffer.from(body, 'utf8'), signed(body), SECRET).type).toBe('payment.succeeded');
    expect(webhooks.constructEvent(body, signed(Buffer.from(body, 'utf8')), SECRET).type).toBe('payment.succeeded');
  });

  it('rejects the wrong secret', () => {
    expect(() => webhooks.constructEvent(BODY, signed(), OTHER_SECRET)).toThrow(SignatureVerificationError);
  });

  it('rejects a tampered body', () => {
    const tampered = BODY.replace('49900', '99');
    expect(() => webhooks.constructEvent(tampered, signed(), SECRET)).toThrow(SignatureVerificationError);
  });

  it('rejects a tampered id or timestamp', () => {
    const headers = signed();
    expect(() => webhooks.constructEvent(BODY, { ...headers, 'webhook-id': 'evt_other' }, SECRET)).toThrow(
      SignatureVerificationError,
    );
    expect(() =>
      webhooks.constructEvent(BODY, { ...headers, 'webhook-timestamp': String(NOW - 1) }, SECRET),
    ).toThrow(SignatureVerificationError);
  });

  it('rejects a timestamp older or newer than the tolerance', () => {
    expect(() => webhooks.constructEvent(BODY, signed(BODY, { timestamp: NOW - 301 }), SECRET)).toThrow(/too old/);
    expect(() => webhooks.constructEvent(BODY, signed(BODY, { timestamp: NOW + 301 }), SECRET)).toThrow(/future/);
    expect(webhooks.constructEvent(BODY, signed(BODY, { timestamp: NOW - 300 }), SECRET).id).toBe(EVENT.id);
    expect(webhooks.constructEvent(BODY, signed(BODY, { timestamp: NOW - 3600 }), SECRET, { toleranceSeconds: 7200 }).id).toBe(
      EVENT.id,
    );
  });

  it('rejects a non-numeric timestamp', () => {
    expect(() => webhooks.constructEvent(BODY, { ...signed(), 'webhook-timestamp': 'yesterday' }, SECRET)).toThrow(
      SignatureVerificationError,
    );
  });

  it('rejects missing headers', () => {
    const headers = signed();
    for (const name of ['webhook-id', 'webhook-timestamp', 'webhook-signature'] as const) {
      const partial: Record<string, string> = { ...headers };
      delete partial[name];
      expect(() => webhooks.constructEvent(BODY, partial, SECRET)).toThrow(/Missing webhook-id/);
    }
    expect(() => webhooks.constructEvent(BODY, {}, SECRET)).toThrow(SignatureVerificationError);
  });

  it('accepts any of several signatures (secret rotation), in any order', () => {
    const oldSig = signed(BODY, { secret: OTHER_SECRET })['webhook-signature'];
    const newSig = signed(BODY, { secret: SECRET })['webhook-signature'];
    for (const header of [`${newSig} ${oldSig}`, `${oldSig} ${newSig}`]) {
      const headers = { ...signed(), 'webhook-signature': header };
      expect(webhooks.constructEvent(BODY, headers, SECRET).id).toBe(EVENT.id);
      expect(webhooks.constructEvent(BODY, headers, OTHER_SECRET).id).toBe(EVENT.id);
    }
  });

  it('ignores non-v1 and malformed signature entries', () => {
    const good = signed()['webhook-signature'];
    const sig = good.slice('v1,'.length);
    expect(webhooks.verifySignature(BODY, { ...signed(), 'webhook-signature': `v2,${sig}` }, SECRET)).toBe(false);
    expect(webhooks.verifySignature(BODY, { ...signed(), 'webhook-signature': `garbage v1,abc ${good}` }, SECRET)).toBe(
      true,
    );
    expect(webhooks.verifySignature(BODY, { ...signed(), 'webhook-signature': 'v1,' }, SECRET)).toBe(false);
  });

  it('refuses a parsed (non-raw) body with a helpful message', () => {
    expect(() => webhooks.constructEvent(EVENT as unknown as string, signed(), SECRET)).toThrow(/raw request body/);
  });

  it('throws a TypeError for a malformed secret (setup mistake)', () => {
    expect(() => webhooks.constructEvent(BODY, signed(), '')).toThrow(TypeError);
    expect(() => webhooks.verifySignature(BODY, signed(), 'whsec_***')).toThrow(TypeError);
  });

  it('accepts a secret without the whsec_ prefix', () => {
    const bare = SECRET.slice('whsec_'.length);
    expect(webhooks.verifySignature(BODY, signed(), bare)).toBe(true);
  });
});

describe('verifySignature', () => {
  it('returns true / false instead of throwing', () => {
    expect(webhooks.verifySignature(BODY, signed(), SECRET)).toBe(true);
    expect(webhooks.verifySignature(BODY, signed(), OTHER_SECRET)).toBe(false);
    expect(webhooks.verifySignature(BODY, {}, SECRET)).toBe(false);
  });
});

describe('entry points', () => {
  it('klyziopay.webhooks works the same as the standalone helper', () => {
    const client = new KlyzioPay(TEST_KEY, { baseUrl: BASE_URL });
    expect(client.webhooks).toBeInstanceOf(Webhooks);
    expect(client.webhooks.constructEvent(BODY, signed(), SECRET).id).toBe(EVENT.id);
  });

  it('Webhook binds one secret and needs no API key', () => {
    const wh = new Webhook(SECRET);
    const event: KlyzioPayEvent = wh.verify(BODY, signed());
    expect(event.id).toBe(EVENT.id);
    expect(wh.isValid(BODY, signed(BODY, { secret: OTHER_SECRET }))).toBe(false);
    expect(() => new Webhook('whsec_!!')).toThrow(TypeError);
  });

  it('narrows refund and test events by type', () => {
    const refundEvent = {
      id: 'evt_r',
      type: 'refund.succeeded',
      mode: 'test',
      created_at: '2026-12-08T10:15:02.113Z',
      data: {
        object: {
          id: 'rf_1',
          payment_id: PAYMENT.id,
          mode: 'test',
          amount: 100,
          currency: 'INR',
          status: 'succeeded',
          reason: null,
          created_at: '2026-12-08T10:15:02.113Z',
          updated_at: '2026-12-08T10:15:02.113Z',
        },
      },
    };
    const body = JSON.stringify(refundEvent);
    const event = webhooks.constructEvent(body, signed(body), SECRET);
    switch (event.type) {
      case 'refund.succeeded':
        expect(event.data.object.payment_id).toBe(PAYMENT.id);
        break;
      case 'webhook_endpoint.test':
        expect(typeof event.data.object.message).toBe('string');
        break;
      default:
        throw new Error(`unexpected ${event.type}`);
    }
  });
});
