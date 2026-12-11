# @klyziopay/node

The official KlyzioPay server SDK for Node.js. Take payments, refund them, manage webhook endpoints, read events, and verify webhook signatures, with full TypeScript types.

- No runtime dependencies (Node.js built-in `fetch` and `node:crypto` only)
- ESM and CommonJS
- Automatic idempotency keys, retries with backoff, typed errors
- Async iteration over every list

> **Server-side only.** The SDK uses your **secret** API key (`kp_test_sk_…` / `kp_live_sk_…`). Never ship it to a browser or mobile app.

## Contents

- [Install](#install)
- [Configure](#configure)
- [Payments](#payments)
- [Refunds](#refunds)
- [Webhooks: receive and verify](#webhooks-receive-and-verify)
- [Webhook endpoints, deliveries and events](#webhook-endpoints-deliveries-and-events)
- [Lists and pagination](#lists-and-pagination)
- [Idempotency](#idempotency)
- [Retries and timeouts](#retries-and-timeouts)
- [Errors](#errors)
- [TypeScript](#typescript)

## Install

Requires **Node.js 22 or later**.

```bash
npm install @klyziopay/node
# or
pnpm add @klyziopay/node
```

## Configure

```ts
import KlyzioPay from '@klyziopay/node';

const klyziopay = new KlyzioPay(process.env.KLYZIOPAY_SECRET_KEY!, {
  baseUrl: process.env.KLYZIOPAY_API_URL!, // YOUR_API_BASE_URL, the API address KlyzioPay gave you (the SDK adds /v1)
});

klyziopay.mode; // 'test' or 'live', from the key
```

CommonJS:

```js
const { KlyzioPay } = require('@klyziopay/node');
const klyziopay = new KlyzioPay(process.env.KLYZIOPAY_SECRET_KEY, { baseUrl: process.env.KLYZIOPAY_API_URL });
```

| Option | Type | Default | Notes |
|---|---|---|---|
| `baseUrl` | string | **required** | Origin of the KlyzioPay API. `/v1` is appended (a trailing `/` or `/v1` is fine) |
| `timeoutMs` | number | `30000` | Timeout of each attempt |
| `maxRetries` | number | `2` | Retries after the first attempt. See [Retries](#retries-and-timeouts) |
| `fetch` | function | global `fetch` | Your own `fetch`, e.g. for a proxy or for tests |

The constructor throws a `TypeError` when the key is missing or isn't a secret key (`kp_test_sk_…` / `kp_live_sk_…`), or when `baseUrl` is missing or invalid. A test key works only with test data, a live key only with live data.

Every method takes an optional last argument, `RequestOptions`:

| Option | Notes |
|---|---|
| `idempotencyKey` | For create/update calls. See [Idempotency](#idempotency) |
| `timeoutMs` | Overrides the client timeout for this call |
| `maxRetries` | Overrides the client retries for this call |

## Payments

Create a payment, send the customer to `checkout_url`, then confirm the result from your server.

### `payments.create(params, options?) → Payment`

```ts
const payment = await klyziopay.payments.create(
  {
    amount: 49900, // minor units: ₹499.00
    currency: 'INR', // INR, USD, EUR or GBP
    return_url: 'https://your-site.example/thanks',
    reference: 'order_1042',
    description: null,
    customer: { name: 'Ananya Iyer', email: 'ananya@example.com', phone: null },
  },
  { idempotencyKey: 'order_1042_1' },
);

// Redirect the customer's browser to payment.checkout_url
```

| Param | Type | Required | Notes |
|---|---|---|---|
| `amount` | integer | yes | Minor units, `100` to `1000000000` |
| `currency` | `'INR' \| 'USD' \| 'EUR' \| 'GBP'` | yes | |
| `return_url` | string | yes | `https` (`http` only for `localhost`). We add `payment_id` and `status` to its query |
| `description` | string \| null | no | Up to 200 characters |
| `reference` | string \| null | no | Your order id, up to 100 characters |
| `customer` | `{ name?, email?, phone? }` \| null | no | Send `null` or leave it out when you have nothing. Never `{}` |

### `payments.retrieve(id, options?) → Payment`

Always confirm a payment from your server before shipping. The customer's return to your `return_url` is only a hint.

```ts
const payment = await klyziopay.payments.retrieve('pay_7Hn3vBc9WdKq2xLm4RtA');
if (payment.status === 'succeeded') {
  // fulfil the order
}
```

Statuses: `created`, `pending`, `succeeded`, `failed` (see `failure_code`), `cancelled`.

### `payments.list(params?) → ListPromise<Payment>`

```ts
const page = await klyziopay.payments.list({ status: 'succeeded', limit: 10 });
page.data; // Payment[]

for await (const payment of klyziopay.payments.list({ status: 'succeeded' })) {
  console.log(payment.id);
}
```

Params: `status`, `q` (payment id, part of your reference, or customer email), `limit` (1–100, default 25), `cursor`.

### `payments.refund(paymentId, params?, options?) → Refund`

Refunds all or part of a `succeeded` payment (`POST /v1/payments/{id}/refunds`).

```ts
// Partial refund
const refund = await klyziopay.payments.refund(
  'pay_7Hn3vBc9WdKq2xLm4RtA',
  { amount: 20000, reason: 'One item returned' },
  { idempotencyKey: 'refund_order_1042_1' },
);

// Full refund of everything still refundable: leave out params
await klyziopay.payments.refund('pay_7Hn3vBc9WdKq2xLm4RtA');
```

A refund that comes back `failed` or `pending` is not an error: check `refund.status`.

## Refunds

### `refunds.retrieve(id, options?) → Refund`

```ts
const refund = await klyziopay.refunds.retrieve('rf_Qm4xT2bLp9WcNs7KdE1a');
```

### `refunds.list(params?) → ListPromise<Refund>`

```ts
const { data } = await klyziopay.refunds.list({ payment_id: 'pay_7Hn3vBc9WdKq2xLm4RtA' });
```

Params: `status` (`pending`, `succeeded`, `failed`), `payment_id`, `limit`, `cursor`.

## Webhooks: receive and verify

KlyzioPay sends a signed event to your webhook endpoint whenever a payment or refund changes status. Signatures follow the open [Standard Webhooks](https://www.standardwebhooks.com/) specification.

**Always verify the signature on the raw body bytes.** Parsing and re-serialising the JSON changes the bytes and breaks the signature.

### Express

```ts
import express from 'express';
import KlyzioPay, { SignatureVerificationError } from '@klyziopay/node';

const klyziopay = new KlyzioPay(process.env.KLYZIOPAY_SECRET_KEY!, { baseUrl: process.env.KLYZIOPAY_API_URL! });
const app = express();

// express.raw keeps the body as a Buffer. Register it on this route BEFORE any express.json().
app.post('/webhooks/klyziopay', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = klyziopay.webhooks.constructEvent(req.body, req.headers, process.env.KLYZIOPAY_WEBHOOK_SECRET!);
  } catch (err) {
    if (err instanceof SignatureVerificationError) return res.status(400).send('invalid signature');
    throw err;
  }

  // Answer quickly (within 15 s), then do slow work in the background.
  res.sendStatus(200);

  switch (event.type) {
    case 'payment.succeeded':
      // event.data.object is a Payment here
      fulfilOrder(event.data.object.reference);
      break;
    case 'refund.succeeded':
      // event.data.object is a Refund here
      markRefunded(event.data.object.payment_id);
      break;
    default:
      // New event types may be added later: ignore the ones you don't know.
      break;
  }
});
```

### Without an API key

Webhook verification needs only the webhook secret:

```ts
import { webhooks, Webhook } from '@klyziopay/node';

const event = webhooks.constructEvent(rawBody, headers, process.env.KLYZIOPAY_WEBHOOK_SECRET!);

// or bind the secret once
const verifier = new Webhook(process.env.KLYZIOPAY_WEBHOOK_SECRET!);
const event2 = verifier.verify(rawBody, headers);
verifier.isValid(rawBody, headers); // boolean
```

Other frameworks: pass the raw body as a `string` or `Buffer` (Fastify: `addContentTypeParser('application/json', { parseAs: 'buffer' }, …)`; Next.js route handler: `await request.text()` with `request.headers`).

### `webhooks.constructEvent(rawBody, headers, secret, { toleranceSeconds = 300 }?) → KlyzioPayEvent`

- `rawBody`: `string` or `Buffer`, exactly as received.
- `headers`: Node's `req.headers`, a plain object (any header-name case, `string | string[]` values), or a Fetch `Headers` object.
- `secret`: the endpoint's `whsec_…` secret.
- Throws `SignatureVerificationError` when a header is missing, the timestamp is more than `toleranceSeconds` (default 5 minutes) away from your clock, or no signature matches. Throws a `TypeError` when the secret itself is malformed (a setup mistake).

During a [secret rotation](#webhook-endpoints-deliveries-and-events) each webhook carries two signatures; either one verifies.

The same event can arrive more than once. Use `event.id` to skip events you've already handled.

### `webhooks.verifySignature(rawBody, headers, secret, options?) → boolean`

The same check, returning `true`/`false` instead of throwing.

### `webhooks.generateTestHeaders({ payload, secret, id?, timestamp? }) → headers`

Signs a payload for your own tests:

```ts
const payload = JSON.stringify({ id: 'evt_test', type: 'payment.succeeded', mode: 'test', created_at: new Date().toISOString(), data: { object: payment } });
const headers = klyziopay.webhooks.generateTestHeaders({ payload, secret: 'whsec_…' });

await request(app).post('/webhooks/klyziopay').set(headers).send(payload);
```

Returns `{ 'webhook-id', 'webhook-timestamp', 'webhook-signature', 'content-type' }`.

### Event types

| `type` | `data.object` |
|---|---|
| `payment.created`, `payment.pending`, `payment.succeeded`, `payment.failed`, `payment.cancelled` | `Payment` |
| `refund.created`, `refund.succeeded`, `refund.failed` | `Refund` |
| `webhook_endpoint.test` | `{ message: string }` |

## Webhook endpoints, deliveries and events

### `webhookEndpoints.create(params, options?) → WebhookEndpointWithSecret`

```ts
const endpoint = await klyziopay.webhookEndpoints.create({
  url: 'https://your-site.example/webhooks/klyziopay',
  enabled_events: ['payment.succeeded', 'payment.failed', 'refund.succeeded'], // or ['*']
  description: 'Order service',
});
endpoint.secret; // whsec_… shown only now: store it safely
```

Live mode accepts `https://` addresses only. At most 16 endpoints per mode.

### `webhookEndpoints.retrieve(id, options?) → WebhookEndpoint`

### `webhookEndpoints.list() → ListPromise<WebhookEndpoint>`

```ts
const { data: endpoints } = await klyziopay.webhookEndpoints.list();
```

### `webhookEndpoints.update(id, params, options?) → WebhookEndpoint`

Send only what changes: `url`, `enabled_events`, `description` (`null` clears it), `status` (`'enabled'` / `'disabled'`).

```ts
await klyziopay.webhookEndpoints.update('we_7Hn2Kp4Lq9Rs1Tv3Wx5Y', { status: 'enabled' });
```

### `webhookEndpoints.del(id, options?) → { id, deleted: true }`

### `webhookEndpoints.rotateSecret(id, params?, options?) → WebhookEndpointWithSecret`

```ts
const { secret } = await klyziopay.webhookEndpoints.rotateSecret('we_7Hn2Kp4Lq9Rs1Tv3Wx5Y', {
  expire_previous_in_hours: 24, // 0–72, default 24; 0 stops the old secret at once
});
```

### `webhookEndpoints.sendTest(id, options?) → WebhookDelivery`

Queues a `webhook_endpoint.test` event to this endpoint only. The delivery starts `pending`; read it again later to see the result.

### `webhookEndpoints.listDeliveries(id, params?) → ListPromise<WebhookDelivery>`

```ts
for await (const delivery of klyziopay.webhookEndpoints.listDeliveries('we_…', { status: 'failed' })) {
  await klyziopay.webhookDeliveries.retry(delivery.id);
}
```

Params: `status` (`pending`, `succeeded`, `failed`), `limit`, `cursor`.

### `webhookDeliveries.retry(id, options?) → WebhookDelivery`

Sends a `failed` or `pending` delivery again now.

### `events.retrieve(id, options?) → KlyzioPayEvent`

### `events.list(params?) → ListPromise<KlyzioPayEvent>`

Catch up after downtime (events are kept 30 days):

```ts
for await (const event of klyziopay.events.list({ type: 'payment.*', created_after: '2026-12-01T00:00:00Z' })) {
  await handle(event);
}
```

## Lists and pagination

Every `list` method returns a `ListPromise<T>`, which is two things at once:

```ts
// 1. A promise of one page
const page = await klyziopay.payments.list({ limit: 25 });
page.data; // T[] (never null; [] when empty)
page.hasMore; // boolean
page.nextCursor; // string | null: pass as `cursor` for the next page

const next = await klyziopay.payments.list({ limit: 25, cursor: page.nextCursor! });

// 2. An async iterable over every item on every page (pages are fetched as you go)
for await (const payment of klyziopay.payments.list({ limit: 100 })) {
  // break whenever you like
}

// Helpers
await klyziopay.payments.list().autoPagingEach(async (payment) => {
  if (payment.status === 'failed') return false; // return false to stop
});
const recent = await klyziopay.payments.list().autoPagingToArray({ limit: 500 }); // limit required, max 10 000
```

Your filters are kept on every page; only the cursor moves.

## Idempotency

Every create or update call (`POST`, `PATCH`) sends an `Idempotency-Key` header, so a repeated request never creates a second payment, refund or endpoint.

- If you pass `{ idempotencyKey }`, that key is used. Use something tied to your own record, e.g. `order_1042_1` (8–100 letters, digits, `-` or `_`).
- Otherwise the SDK generates one (`sdk_<uuid>`) per call.
- The SDK's own retries of a call always reuse the **same** key.
- The same key with a different body is refused with `IDEMPOTENCY_CONFLICT` (a `ConflictError`). Use a new key for a new attempt.

Pass your own key when your process might crash and run the same call again: the generated key is new for every call, so only your key protects across restarts.

## Retries and timeouts

The SDK retries a call up to `maxRetries` times (default 2) when:

- the API could not be reached, or the attempt timed out;
- the API answered `429`, `502`, `503` or `504`.

It never retries other answers (`400`, `401`, `403`, `404`, `409`, `500`, …), and it does not retry a create or refund that failed at the payment network (`502 PROVIDER_ERROR`): that result is stored for its idempotency key, so try again with a new key.

Waits grow exponentially with random jitter (about 0.5 s, 1 s, 2 s, … up to 8 s). A `Retry-After` header is honoured; if it asks for more than 60 seconds, the SDK throws instead of waiting (see `err.retryAfterSeconds`).

```ts
const klyziopay = new KlyzioPay(key, { baseUrl, timeoutMs: 10_000, maxRetries: 3 });
await klyziopay.payments.retrieve(id, { timeoutMs: 5_000, maxRetries: 0 }); // per call
```

## Errors

Every failed call throws a `KlyzioPayError` subclass:

| Class | When | Typical `code` |
|---|---|---|
| `ValidationError` | 400 | `VALIDATION_ERROR` |
| `AuthenticationError` | 401 | `UNAUTHORIZED` |
| `PermissionError` | 403 | `ACCOUNT_NOT_APPROVED`, `PAYMENTS_NOT_ENABLED`, `FORBIDDEN` |
| `NotFoundError` | 404 | `NOT_FOUND` |
| `ConflictError` | 409 | `IDEMPOTENCY_CONFLICT`, `REFUND_NOT_ALLOWED`, `CONFLICT`, `WEBHOOK_ENDPOINT_LIMIT` |
| `RateLimitError` | 429 | `RATE_LIMITED` |
| `APIError` | 5xx or an unexpected answer | `PROVIDER_ERROR`, `PAYMENTS_UNAVAILABLE`, `WEBHOOKS_UNAVAILABLE`, `INTERNAL_ERROR`, `INVALID_RESPONSE` |
| `ConnectionError` | No answer | `CONNECTION_ERROR`, `TIMEOUT` |

Each error has:

| Property | Notes |
|---|---|
| `code` | Stable code. Branch on this (or on the class), never on text |
| `message` | Friendly text, safe to show to your customer |
| `detail` | Technical reason for logs. `null` if none. Don't show it to end users |
| `fields` | `{ field, issue }[]` for validation errors. `[]` if none |
| `requestId` | `req_…`. Quote it when contacting support. `null` if the API wasn't reached |
| `statusCode` | HTTP status, `null` for `ConnectionError` |
| `retryAfterSeconds` | From `Retry-After`, or `null` |

```ts
import { KlyzioPayError, ValidationError, ConflictError } from '@klyziopay/node';

try {
  await klyziopay.payments.refund(paymentId, { amount: 20000 });
} catch (err) {
  if (err instanceof ValidationError) {
    console.error(err.fields); // e.g. [{ field: 'amount', issue: '…' }]
  } else if (err instanceof ConflictError && err.code === 'REFUND_NOT_ALLOWED') {
    // not refundable
  } else if (err instanceof KlyzioPayError) {
    console.error(err.code, err.detail, err.requestId);
  }
  throw err;
}
```

`SignatureVerificationError` (webhooks) is separate from `KlyzioPayError`.

## TypeScript

All objects and params are exported as types: `Payment`, `Refund`, `WebhookEndpoint`, `WebhookEndpointWithSecret`, `WebhookDelivery`, `KlyzioPayEvent`, `PaymentEvent`, `RefundEvent`, `Page<T>`, `RequestOptions`, `PaymentCreateParams`, and more. Field names match the API (snake_case).

Empty values follow one rule: an object with nothing in it is `null` (e.g. `customer: null`), an array with nothing in it is `[]`.

`KlyzioPayEvent` is a discriminated union on `type`, so checking `event.type` narrows `event.data.object` to `Payment` or `Refund`.

## Versioning

The SDK follows semantic versioning. See [CHANGELOG.md](CHANGELOG.md).

## Developing this SDK

```bash
pnpm install
pnpm test        # unit tests (no network)
pnpm lint
pnpm typecheck
pnpm build       # dist/esm + dist/cjs
```

Releasing a new version: see [RELEASING.md](RELEASING.md).

## License

MIT. See [LICENSE](LICENSE).
