/**
 * Errors thrown by the SDK. Every error from the API is mapped from the standard error envelope
 * `{ success: false, error: { code, message, detail, fields, request_id } }`.
 *
 * - `message` is user-friendly text, safe to show to end users.
 * - `detail` is the technical reason, for logs and debugging. Never show it on end-user screens.
 * - Branch your code on `code` (stable, UPPER_SNAKE_CASE) or on the error class, never on text.
 */

/** One invalid field of a request (`VALIDATION_ERROR`). */
export interface FieldError {
  field: string;
  issue: string;
}

export interface KlyzioPayErrorInit {
  code: string;
  message: string;
  detail?: string | null;
  fields?: FieldError[];
  requestId?: string | null;
  statusCode?: number | null;
  /** Value of the `Retry-After` response header in seconds, when the API sent one. */
  retryAfterSeconds?: number | null;
  cause?: unknown;
}

/** Base class of every error the SDK throws for API calls. */
export class KlyzioPayError extends Error {
  /** Stable error code, e.g. `PAYMENT_NOT_FOUND`, `VALIDATION_ERROR`, `CONNECTION_ERROR`. */
  readonly code: string;
  /** Technical explanation for developers. `null` when there is nothing to add. */
  readonly detail: string | null;
  /** Field-level validation errors. `[]` when none. */
  readonly fields: FieldError[];
  /** The request id (`req_…`). Quote it when contacting support. `null` if the API was not reached. */
  readonly requestId: string | null;
  /** HTTP status code. `null` when no response was received (network error, timeout). */
  readonly statusCode: number | null;
  /** Seconds the API asked us to wait (`Retry-After`), or `null`. */
  readonly retryAfterSeconds: number | null;

  constructor(init: KlyzioPayErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = new.target.name;
    this.code = init.code;
    this.detail = init.detail ?? null;
    this.fields = init.fields ?? [];
    this.requestId = init.requestId ?? null;
    this.statusCode = init.statusCode ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }
}

/** 400: the request failed validation. See `fields`. */
export class ValidationError extends KlyzioPayError {}
/** 401: missing, malformed, unknown or rolled API key. */
export class AuthenticationError extends KlyzioPayError {}
/** 403: the key is valid but may not do this (e.g. `ACCOUNT_NOT_APPROVED`, `PAYMENTS_NOT_ENABLED`). */
export class PermissionError extends KlyzioPayError {}
/** 404: no such resource for this account in this key's mode. */
export class NotFoundError extends KlyzioPayError {}
/** 409: a state conflict, e.g. `IDEMPOTENCY_CONFLICT`, `REFUND_NOT_ALLOWED`, `CONFLICT`. */
export class ConflictError extends KlyzioPayError {}
/** 429: too many requests. `retryAfterSeconds` says how long to wait when the API sent it. */
export class RateLimitError extends KlyzioPayError {}
/** 5xx, or any other unexpected answer from the API. */
export class APIError extends KlyzioPayError {}
/** The API could not be reached, or did not answer in time (`code`: `CONNECTION_ERROR` or `TIMEOUT`). */
export class ConnectionError extends KlyzioPayError {}

/** A webhook failed signature verification. Answer the webhook with 400 and do not trust its body. */
export class SignatureVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignatureVerificationError';
  }
}

/** Picks the error class for an HTTP status. */
export function errorClassForStatus(status: number): new (init: KlyzioPayErrorInit) => KlyzioPayError {
  switch (status) {
    case 400:
      return ValidationError;
    case 401:
      return AuthenticationError;
    case 403:
      return PermissionError;
    case 404:
      return NotFoundError;
    case 409:
      return ConflictError;
    case 429:
      return RateLimitError;
    default:
      return APIError;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const toFields = (v: unknown): FieldError[] =>
  Array.isArray(v)
    ? v.filter(isRecord).map((f) => ({ field: String(f['field'] ?? ''), issue: String(f['issue'] ?? '') }))
    : [];

/**
 * Builds the right error from an HTTP status and (maybe) parsed body. A body that isn't the error
 * envelope (e.g. an HTML page from a proxy) still gives a useful `APIError`.
 */
export function errorFromResponse(
  status: number,
  body: unknown,
  headerRequestId: string | null,
  retryAfterSeconds: number | null,
): KlyzioPayError {
  const ErrorClass = errorClassForStatus(status);
  const err = isRecord(body) && isRecord(body['error']) ? body['error'] : null;
  if (err && typeof err['code'] === 'string') {
    return new ErrorClass({
      code: err['code'],
      message: typeof err['message'] === 'string' ? err['message'] : 'Something went wrong. Please try again.',
      detail: typeof err['detail'] === 'string' ? err['detail'] : null,
      fields: toFields(err['fields']),
      requestId: typeof err['request_id'] === 'string' ? err['request_id'] : headerRequestId,
      statusCode: status,
      retryAfterSeconds,
    });
  }
  return new ErrorClass({
    code: status >= 500 ? 'INTERNAL_ERROR' : 'INVALID_RESPONSE',
    message: 'Something went wrong. Please try again.',
    detail: `The API answered HTTP ${status} without a valid error body.`,
    requestId: headerRequestId,
    statusCode: status,
    retryAfterSeconds,
  });
}
