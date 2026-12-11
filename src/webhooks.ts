import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SignatureVerificationError } from './errors.js';
import { type KlyzioPayEvent } from './types.js';

/**
 * Webhook signature verification, following the Standard Webhooks specification
 * (https://www.standardwebhooks.com/, checked 2026-12-08):
 *
 * - headers `webhook-id`, `webhook-timestamp` (Unix seconds) and `webhook-signature`
 *   (space-separated `v1,<base64>` values; two while a secret is being rotated);
 * - signed content `<webhook-id>.<webhook-timestamp>.<raw body>`;
 * - HMAC-SHA256 keyed with the base64-decoded part of the secret after `whsec_`;
 * - a timestamp more than 5 minutes from the local clock is refused (replay protection);
 * - signatures are compared in constant time.
 */

export const DEFAULT_TOLERANCE_SECONDS = 300;
const SECRET_PREFIX = 'whsec_';

export type WebhookHeaders =
  | Headers
  | Record<string, string | string[] | undefined>
  | { get(name: string): string | null };

export interface VerifyOptions {
  /** How far (seconds) `webhook-timestamp` may be from the local clock. Default 300 (5 minutes). */
  toleranceSeconds?: number;
}

export interface GenerateTestHeadersParams {
  /** The exact body you will send in your test, as a string or bytes. */
  payload: string | Buffer;
  /** The `whsec_…` secret your handler verifies with. */
  secret: string;
  /** `webhook-id`. Default: a random `evt_…` id. */
  id?: string;
  /** `webhook-timestamp` in Unix seconds. Default: now. */
  timestamp?: number;
}

// A type alias (not an interface) so it can be passed straight to `new Headers()` or any header record.
export type WebhookTestHeaders = {
  'webhook-id': string;
  'webhook-timestamp': string;
  'webhook-signature': string;
  'content-type': string;
};

/** Decodes a `whsec_<base64>` secret into the HMAC key. Throws on a malformed secret (a setup mistake). */
function secretKey(secret: string): Buffer {
  if (typeof secret !== 'string' || secret.trim() === '') {
    throw new TypeError('A webhook secret (whsec_…) is required to verify webhooks.');
  }
  const encoded = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new TypeError('The webhook secret is malformed. It should look like whsec_ followed by base64.');
  }
  const key = Buffer.from(encoded, 'base64');
  if (key.length === 0) {
    throw new TypeError('The webhook secret is malformed. It should look like whsec_ followed by base64.');
  }
  return key;
}

function readHeader(headers: WebhookHeaders, name: string): string | null {
  if (typeof (headers as { get?: unknown }).get === 'function') {
    return (headers as { get(name: string): string | null }).get(name);
  }
  const record = headers as Record<string, string | string[] | undefined>;
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() !== name) continue;
    if (value === undefined) return null;
    return Array.isArray(value) ? value.join(' ') : value;
  }
  return null;
}

function toBuffer(rawBody: string | Buffer | Uint8Array): Buffer {
  if (typeof rawBody === 'string') return Buffer.from(rawBody, 'utf8');
  if (Buffer.isBuffer(rawBody)) return rawBody;
  if (rawBody instanceof Uint8Array) return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
  throw new SignatureVerificationError(
    'The webhook body must be the raw request body (string or Buffer), not parsed JSON. ' +
      "With Express, use express.raw({ type: 'application/json' }) on the webhook route.",
  );
}

/** `base64(HMAC-SHA256(key, "<id>.<timestamp>.<body>"))`. */
export function computeSignature(secret: string, id: string, timestamp: number | string, rawBody: string | Buffer): string {
  return createHmac('sha256', secretKey(secret))
    .update(`${id}.${timestamp}.`, 'utf8')
    .update(toBuffer(rawBody))
    .digest('base64');
}

/**
 * Verifies and parses webhooks. Needs no API key: use it on its own
 * (`import { webhooks } from '@klyziopay/node'`) or through `klyziopay.webhooks`.
 */
export class Webhooks {
  /**
   * Verifies the signature and returns the parsed, typed event. Throws `SignatureVerificationError`
   * when the headers are missing, the timestamp is too old or too new, or no signature matches.
   *
   * @param rawBody The body exactly as received (string or Buffer). Never re-serialised JSON.
   */
  constructEvent(
    rawBody: string | Buffer,
    headers: WebhookHeaders,
    secret: string,
    options: VerifyOptions = {},
  ): KlyzioPayEvent {
    const body = toBuffer(rawBody);
    this.verify(body, headers, secret, options);
    let event: unknown;
    try {
      event = JSON.parse(body.toString('utf8'));
    } catch {
      throw new SignatureVerificationError('The webhook body is not valid JSON.');
    }
    if (typeof event !== 'object' || event === null || typeof (event as { type?: unknown }).type !== 'string') {
      throw new SignatureVerificationError('The webhook body is not a KlyzioPay event.');
    }
    return event as KlyzioPayEvent;
  }

  /** `true` if the webhook is authentic and fresh, `false` otherwise. Throws only on a malformed secret. */
  verifySignature(
    rawBody: string | Buffer,
    headers: WebhookHeaders,
    secret: string,
    options: VerifyOptions = {},
  ): boolean {
    secretKey(secret); // a malformed secret is a setup error: let it throw
    try {
      this.verify(toBuffer(rawBody), headers, secret, options);
      return true;
    } catch (err) {
      if (err instanceof SignatureVerificationError) return false;
      throw err;
    }
  }

  /**
   * Builds valid webhook headers for a payload, for your own tests:
   * `const headers = klyziopay.webhooks.generateTestHeaders({ payload, secret })`.
   */
  generateTestHeaders(params: GenerateTestHeadersParams): WebhookTestHeaders {
    const id = params.id ?? `evt_test_${randomBytes(12).toString('hex')}`;
    const timestamp = params.timestamp ?? Math.floor(Date.now() / 1000);
    return {
      'webhook-id': id,
      'webhook-timestamp': String(timestamp),
      'webhook-signature': `v1,${computeSignature(params.secret, id, timestamp, params.payload)}`,
      'content-type': 'application/json',
    };
  }

  private verify(body: Buffer, headers: WebhookHeaders, secret: string, options: VerifyOptions): void {
    const key = secretKey(secret);
    if (headers === null || typeof headers !== 'object') {
      throw new SignatureVerificationError('Webhook headers are missing.');
    }
    const id = readHeader(headers, 'webhook-id');
    const timestampHeader = readHeader(headers, 'webhook-timestamp');
    const signatureHeader = readHeader(headers, 'webhook-signature');
    if (!id || !timestampHeader || !signatureHeader) {
      throw new SignatureVerificationError(
        'Missing webhook-id, webhook-timestamp or webhook-signature header.',
      );
    }

    if (!/^\d{1,15}$/.test(timestampHeader.trim())) {
      throw new SignatureVerificationError('The webhook-timestamp header is not a Unix timestamp.');
    }
    const timestamp = Number(timestampHeader.trim());
    const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
    const now = Math.floor(Date.now() / 1000);
    if (now - timestamp > tolerance) {
      throw new SignatureVerificationError('The webhook timestamp is too old.');
    }
    if (timestamp - now > tolerance) {
      throw new SignatureVerificationError('The webhook timestamp is too far in the future.');
    }

    const expected = createHmac('sha256', key)
      .update(`${id}.${timestampHeader.trim()}.`, 'utf8')
      .update(body)
      .digest();

    for (const part of signatureHeader.split(' ')) {
      const comma = part.indexOf(',');
      if (comma === -1) continue;
      if (part.slice(0, comma) !== 'v1') continue;
      const candidate = Buffer.from(part.slice(comma + 1), 'base64');
      if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) return;
    }
    throw new SignatureVerificationError('No webhook signature matches the expected signature.');
  }
}

/**
 * A verifier bound to one secret, for code that has no API key:
 * `const wh = new Webhook(process.env.KLYZIOPAY_WEBHOOK_SECRET); const event = wh.verify(rawBody, headers);`
 */
export class Webhook {
  private readonly webhooks = new Webhooks();

  constructor(
    private readonly secret: string,
    private readonly options: VerifyOptions = {},
  ) {
    secretKey(secret); // fail fast on a malformed secret
  }

  /** Verifies and returns the typed event, or throws `SignatureVerificationError`. */
  verify(rawBody: string | Buffer, headers: WebhookHeaders): KlyzioPayEvent {
    return this.webhooks.constructEvent(rawBody, headers, this.secret, this.options);
  }

  /** `true` if the webhook is authentic and fresh. */
  isValid(rawBody: string | Buffer, headers: WebhookHeaders): boolean {
    return this.webhooks.verifySignature(rawBody, headers, this.secret, this.options);
  }
}

/** A ready-made `Webhooks` instance, usable without an API key. */
export const webhooks = new Webhooks();
