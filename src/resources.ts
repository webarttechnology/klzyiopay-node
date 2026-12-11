import { compactBody, type HttpClient, seg } from './http.js';
import { ListPromise } from './pagination.js';
import {
  type DeletedWebhookEndpoint,
  type EventListParams,
  type KlyzioPayEvent,
  type Payment,
  type PaymentCreateParams,
  type PaymentListParams,
  type Refund,
  type RefundCreateParams,
  type RefundListParams,
  type RequestOptions,
  type WebhookDelivery,
  type WebhookDeliveryListParams,
  type WebhookEndpoint,
  type WebhookEndpointCreateParams,
  type WebhookEndpointRotateSecretParams,
  type WebhookEndpointUpdateParams,
  type WebhookEndpointWithSecret,
} from './types.js';

type ListQuery = { cursor?: string } & Record<string, string | number | boolean | null | undefined>;

/** Builds a `ListPromise` that keeps the caller's filters and moves only the cursor. */
function listOf<T>(http: HttpClient, path: string, params: object | undefined): ListPromise<T> {
  const { cursor, ...filters } = (params ?? {}) as ListQuery;
  return new ListPromise<T>((next) => http.list<T>(path, { ...filters, cursor: next }), cursor);
}

async function data<T>(promise: Promise<{ data: T }>): Promise<T> {
  return (await promise).data;
}

/** `/v1/payments` */
export class Payments {
  constructor(private readonly http: HttpClient) {}

  /** Creates a payment. Send the customer's browser to `checkout_url`. */
  create(params: PaymentCreateParams, options?: RequestOptions): Promise<Payment> {
    return data(this.http.request<Payment>({ method: 'POST', path: '/payments', body: params, options }));
  }

  /** The payment's current state. Use it to confirm a payment after the customer returns. */
  retrieve(id: string, options?: RequestOptions): Promise<Payment> {
    return data(this.http.request<Payment>({ method: 'GET', path: `/payments/${seg(id)}`, options }));
  }

  /** Payments in the key's mode, newest first. Await it for one page, or iterate it for all. */
  list(params?: PaymentListParams): ListPromise<Payment> {
    return listOf<Payment>(this.http, '/payments', params);
  }

  /**
   * Refunds all (no params) or part of a succeeded payment: `POST /v1/payments/{id}/refunds`.
   * Leaving out `params` (or every field) sends no body, which refunds everything still refundable.
   */
  refund(paymentId: string, params?: RefundCreateParams | null, options?: RequestOptions): Promise<Refund> {
    return data(
      this.http.request<Refund>({
        method: 'POST',
        path: `/payments/${seg(paymentId)}/refunds`,
        body: compactBody(params),
        options,
      }),
    );
  }
}

/** `/v1/refunds` */
export class Refunds {
  constructor(private readonly http: HttpClient) {}

  retrieve(id: string, options?: RequestOptions): Promise<Refund> {
    return data(this.http.request<Refund>({ method: 'GET', path: `/refunds/${seg(id)}`, options }));
  }

  /** Refunds in the key's mode, newest first. */
  list(params?: RefundListParams): ListPromise<Refund> {
    return listOf<Refund>(this.http, '/refunds', params);
  }
}

/** `/v1/webhook_endpoints` */
export class WebhookEndpoints {
  constructor(private readonly http: HttpClient) {}

  /** Creates an endpoint. The response holds the signing `secret`, shown only this once. */
  create(params: WebhookEndpointCreateParams, options?: RequestOptions): Promise<WebhookEndpointWithSecret> {
    return data(
      this.http.request<WebhookEndpointWithSecret>({
        method: 'POST',
        path: '/webhook_endpoints',
        body: params,
        options,
      }),
    );
  }

  retrieve(id: string, options?: RequestOptions): Promise<WebhookEndpoint> {
    return data(this.http.request<WebhookEndpoint>({ method: 'GET', path: `/webhook_endpoints/${seg(id)}`, options }));
  }

  /** All endpoints of the key's mode (at most 16, so always one page). */
  list(): ListPromise<WebhookEndpoint> {
    return listOf<WebhookEndpoint>(this.http, '/webhook_endpoints', undefined);
  }

  /** Changes only the fields you send. `status: 'enabled'` turns a disabled endpoint back on. */
  update(id: string, params: WebhookEndpointUpdateParams, options?: RequestOptions): Promise<WebhookEndpoint> {
    return data(
      this.http.request<WebhookEndpoint>({
        method: 'PATCH',
        path: `/webhook_endpoints/${seg(id)}`,
        body: params,
        options,
      }),
    );
  }

  /** Deletes an endpoint. Its pending deliveries are dropped; events stay. */
  del(id: string, options?: RequestOptions): Promise<DeletedWebhookEndpoint> {
    return data(
      this.http.request<DeletedWebhookEndpoint>({ method: 'DELETE', path: `/webhook_endpoints/${seg(id)}`, options }),
    );
  }

  /** Issues a new secret (returned once). The old one keeps signing for the overlap (default 24 h). */
  rotateSecret(
    id: string,
    params?: WebhookEndpointRotateSecretParams | null,
    options?: RequestOptions,
  ): Promise<WebhookEndpointWithSecret> {
    return data(
      this.http.request<WebhookEndpointWithSecret>({
        method: 'POST',
        path: `/webhook_endpoints/${seg(id)}/rotate_secret`,
        body: compactBody(params),
        options,
      }),
    );
  }

  /** Queues a `webhook_endpoint.test` event to this endpoint only. Returns the (pending) delivery. */
  sendTest(id: string, options?: RequestOptions): Promise<WebhookDelivery> {
    return data(
      this.http.request<WebhookDelivery>({ method: 'POST', path: `/webhook_endpoints/${seg(id)}/test`, options }),
    );
  }

  /** The endpoint's deliveries, newest first (kept 30 days). */
  listDeliveries(id: string, params?: WebhookDeliveryListParams): ListPromise<WebhookDelivery> {
    return listOf<WebhookDelivery>(
      this.http,
      `/webhook_endpoints/${seg(id)}/deliveries`,
      params,
    );
  }
}

/** `/v1/webhook_deliveries` */
export class WebhookDeliveries {
  constructor(private readonly http: HttpClient) {}

  /** Sends a `failed` or `pending` delivery again now. */
  retry(id: string, options?: RequestOptions): Promise<WebhookDelivery> {
    return data(
      this.http.request<WebhookDelivery>({ method: 'POST', path: `/webhook_deliveries/${seg(id)}/retry`, options }),
    );
  }
}

/** `/v1/events` */
export class Events {
  constructor(private readonly http: HttpClient) {}

  retrieve(id: string, options?: RequestOptions): Promise<KlyzioPayEvent> {
    return data(this.http.request<KlyzioPayEvent>({ method: 'GET', path: `/events/${seg(id)}`, options }));
  }

  /** Events of the key's mode, newest first (kept 30 days). Use it to catch up after downtime. */
  list(params?: EventListParams): ListPromise<KlyzioPayEvent> {
    return listOf<KlyzioPayEvent>(this.http, '/events', params);
  }
}
