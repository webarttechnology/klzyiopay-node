import { type FetchFn, HttpClient, type HttpClientConfig } from './http.js';
import { Events, Payments, Refunds, WebhookDeliveries, WebhookEndpoints } from './resources.js';
import { type Mode } from './types.js';
import { Webhooks } from './webhooks.js';

export interface KlyzioPayOptions {
  /**
   * Origin of the KlyzioPay API, e.g. `http://localhost:4000`. Required. The SDK appends `/v1`.
   */
  baseUrl: string;
  /** Per-attempt timeout in milliseconds. Default 30 000. */
  timeoutMs?: number;
  /** Retries after the first attempt for network errors, 429, 502, 503 and 504. Default 2. */
  maxRetries?: number;
  /** A `fetch` implementation. Default: the global `fetch` of Node.js. */
  fetch?: FetchFn;
}

/** Internal: test hooks on top of the public options. Not part of the public API. */
interface InternalOptions extends KlyzioPayOptions {
  sleep?: HttpClientConfig['sleep'];
  random?: HttpClientConfig['random'];
}

const API_KEY = /^kp_(test|live)_sk_[A-Za-z0-9]+$/;

/**
 * The KlyzioPay server client.
 *
 * ```ts
 * import KlyzioPay from '@klyziopay/node';
 * const klyziopay = new KlyzioPay(process.env.KLYZIOPAY_SECRET_KEY!, { baseUrl: process.env.KLYZIOPAY_API_URL! });
 * const payment = await klyziopay.payments.create({ amount: 49900, currency: 'INR', return_url: 'https://…' });
 * ```
 */
export class KlyzioPay {
  /** `test` or `live`, from the API key. */
  readonly mode: Mode;
  readonly payments: Payments;
  readonly refunds: Refunds;
  readonly webhookEndpoints: WebhookEndpoints;
  readonly webhookDeliveries: WebhookDeliveries;
  readonly events: Events;
  /** Webhook signature verification (works without calling the API). */
  readonly webhooks: Webhooks;

  constructor(apiKey: string, options: KlyzioPayOptions) {
    if (typeof apiKey !== 'string' || apiKey.trim() === '') {
      throw new TypeError('KlyzioPay: an API key is required, e.g. new KlyzioPay("kp_test_sk_…", { baseUrl }).');
    }
    const match = API_KEY.exec(apiKey);
    if (!match) {
      throw new TypeError(
        'KlyzioPay: the API key must be a secret key starting with kp_test_sk_ or kp_live_sk_. ' +
          'Keep secret keys on your server only.',
      );
    }
    this.mode = match[1] as Mode;

    const opts = (options ?? {}) as InternalOptions;
    const baseUrl = normaliseBaseUrl(opts.baseUrl);
    const timeoutMs = opts.timeoutMs ?? 30_000;
    const maxRetries = opts.maxRetries ?? 2;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError('KlyzioPay: timeoutMs must be a positive number of milliseconds.');
    }
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new TypeError('KlyzioPay: maxRetries must be an integer of 0 or more.');
    }
    const fetchFn = opts.fetch ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new TypeError('KlyzioPay: no fetch implementation found. Use Node.js 22 or later, or pass options.fetch.');
    }

    const config: HttpClientConfig = { apiKey, baseUrl, timeoutMs, maxRetries, fetch: fetchFn };
    if (opts.sleep) config.sleep = opts.sleep;
    if (opts.random) config.random = opts.random;
    const http = new HttpClient(config);

    this.payments = new Payments(http);
    this.refunds = new Refunds(http);
    this.webhookEndpoints = new WebhookEndpoints(http);
    this.webhookDeliveries = new WebhookDeliveries(http);
    this.events = new Events(http);
    this.webhooks = new Webhooks();
  }
}

function normaliseBaseUrl(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(
      'KlyzioPay: options.baseUrl is required, e.g. new KlyzioPay(key, { baseUrl: "http://localhost:4000" }).',
    );
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new TypeError(`KlyzioPay: options.baseUrl is not a valid URL: ${value}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TypeError('KlyzioPay: options.baseUrl must start with https:// (or http:// for local testing).');
  }
  // Keep any path prefix (e.g. behind a gateway), without a trailing slash and without a repeated /v1.
  const path = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  return `${url.origin}${path}`;
}
