/** The base of every error the SDK throws. */
export class CoaadeError extends Error {
  static {
    this.prototype.name = 'CoaadeError';
  }
}

interface APIErrorInit {
  status?: number;
  body?: unknown;
  requestId?: string;
  cause?: unknown;
}

/** A request failed: the API answered with an error, or it could not be reached. */
export class APIError extends CoaadeError {
  static {
    this.prototype.name = 'APIError';
  }

  /** The HTTP status, or undefined when there is none (a connection error, or an error inside a stream). */
  readonly status: number | undefined;
  /** The error's type, such as 'rate_limit_error'. */
  readonly type: string | undefined;
  /** The machine-readable code, such as 'model_busy'. Branch on this, not on the message. */
  readonly code: string | undefined;
  /** The request field the error is about, when the API names one. */
  readonly param: string | undefined;
  /** The response's x-request-id header. Quote it if you contact support. */
  readonly requestId: string | undefined;
  /** The error body: the parsed JSON, or the text when it isn't JSON. */
  readonly body: unknown;

  /** `message` is used when the body has no message of its own. */
  constructor(message: string, init: APIErrorInit = {}) {
    const error = isRecord(init.body) && isRecord(init.body.error) ? init.body.error : {};
    const apiMessage = typeof error.message === 'string' && error.message ? error.message : message;
    super(apiMessage, init.cause === undefined ? undefined : { cause: init.cause });
    this.status = init.status;
    this.type = stringOrUndefined(error.type);
    this.code = stringOrUndefined(error.code);
    this.param = stringOrUndefined(error.param);
    this.requestId = init.requestId;
    this.body = init.body;
  }
}

interface APIStatusErrorInit {
  status: number;
  headers: Headers;
  body?: unknown;
}

/** The API answered with an error status (4xx or 5xx). */
export class APIStatusError extends APIError {
  static {
    this.prototype.name = 'APIStatusError';
  }

  declare readonly status: number;
  /** The response headers, including any x-ratelimit-* headers. */
  readonly headers: Headers;

  constructor(message: string, init: APIStatusErrorInit) {
    super(message, { status: init.status, body: init.body, requestId: init.headers.get('x-request-id') ?? undefined });
    this.headers = init.headers;
  }
}

/** 400 or 422: the request is invalid. `code` says why, such as 'invalid_request'. */
export class BadRequestError extends APIStatusError {
  static {
    this.prototype.name = 'BadRequestError';
  }
}

/** 401: the API key is missing, malformed or unknown. */
export class AuthenticationError extends APIStatusError {
  static {
    this.prototype.name = 'AuthenticationError';
  }
}

/** 403: the key may not do this, such as a key without model access or a model its plan doesn't include. */
export class PermissionDeniedError extends APIStatusError {
  static {
    this.prototype.name = 'PermissionDeniedError';
  }
}

/** 404: there is no such model or path. */
export class NotFoundError extends APIStatusError {
  static {
    this.prototype.name = 'NotFoundError';
  }
}

/** 429: a rate or fair-use limit was hit, or the model is busy. */
export class RateLimitError extends APIStatusError {
  static {
    this.prototype.name = 'RateLimitError';
  }

  /** Seconds to wait before trying again, from the Retry-After header, or undefined without one. */
  readonly retryAfter: number | undefined;

  constructor(message: string, init: APIStatusErrorInit) {
    super(message, init);
    this.retryAfter = parseRetryAfter(init.headers);
  }
}

/** 5xx: the API or the model failed. */
export class InternalServerError extends APIStatusError {
  static {
    this.prototype.name = 'InternalServerError';
  }
}

/** The API could not be reached, or the connection broke. */
export class APIConnectionError extends APIError {
  static {
    this.prototype.name = 'APIConnectionError';
  }

  constructor(init: { message?: string; cause?: unknown } = {}) {
    super(init.message ?? 'Could not connect to the Coaade API.', { cause: init.cause });
  }
}

/** The API took longer than the client's timeout to answer. */
export class APITimeoutError extends APIConnectionError {
  static {
    this.prototype.name = 'APITimeoutError';
  }

  constructor(init: { cause?: unknown } = {}) {
    super({ message: 'The request to the Coaade API timed out.', cause: init.cause });
  }
}

/** The error for a response with an error status, from its body text. */
export function makeStatusError(status: number, statusText: string, headers: Headers, text: string): APIStatusError {
  let body: unknown = text || undefined;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: keep the text.
  }
  const init = { status, headers, body };
  const message = `HTTP ${status} ${statusText}`.trim();
  if (status === 400 || status === 422) return new BadRequestError(message, init);
  if (status === 401) return new AuthenticationError(message, init);
  if (status === 403) return new PermissionDeniedError(message, init);
  if (status === 404) return new NotFoundError(message, init);
  if (status === 429) return new RateLimitError(message, init);
  if (status >= 500) return new InternalServerError(message, init);
  return new APIStatusError(message, init);
}

/** Seconds to wait, from a Retry-After header (a number of seconds or an HTTP date), or undefined. */
export function parseRetryAfter(headers: Headers): number | undefined {
  const value = headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(seconds, 0);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max((date - Date.now()) / 1000, 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
