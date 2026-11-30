import {
  APIConnectionError,
  APIError,
  APIStatusError,
  APITimeoutError,
  CoaadeError,
  makeStatusError,
  parseRetryAfter,
} from './errors';
import { Chat, Models, type Requester } from './resources';
import { Stream } from './streaming';
import { VERSION } from './version';

export interface ClientOptions {
  /** A `coaade_sk_` key with the Call models permission. Defaults to the COAADE_API_KEY environment variable. */
  apiKey?: string;
  /** Defaults to the COAADE_BASE_URL environment variable, else https://api.coaade.com/v1. */
  baseURL?: string;
  /** Milliseconds to wait for the API (for a stream, between two reads) before giving up. Default 60 000. */
  timeout?: number;
  /** How many times to retry a request that failed with a connection error, a timeout, 408, 409, 429 or 5xx. Default 2. */
  maxRetries?: number;
  /** Headers to send with every request. */
  defaultHeaders?: Record<string, string>;
}

export const DEFAULT_BASE_URL = 'https://api.coaade.com/v1';
export const DEFAULT_TIMEOUT = 60_000;
export const DEFAULT_MAX_RETRIES = 2;

const INITIAL_RETRY_DELAY = 500;
const MAX_RETRY_DELAY = 8_000;
/** A Retry-After longer than this isn't waited out: the error is thrown, with retryAfter, for the caller to decide. */
const MAX_RETRY_AFTER = 60_000;

const USER_AGENT = `coaade-node/${VERSION}`;

/** @internal The wait between retries, replaced in tests. */
export const clock = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/**
 * Milliseconds to wait before trying again after attempt `attempt` (1 for the first) failed with `error`, or
 * undefined to throw it.
 */
export function retryDelay(attempt: number, error: APIError, maxRetries: number): number | undefined {
  if (attempt > maxRetries || !shouldRetry(error)) return undefined;
  if (error instanceof APIStatusError) {
    const retryAfter = parseRetryAfter(error.headers);
    if (retryAfter !== undefined) return retryAfter * 1000 <= MAX_RETRY_AFTER ? retryAfter * 1000 : undefined;
  }
  const delay = Math.min(INITIAL_RETRY_DELAY * 2 ** (attempt - 1), MAX_RETRY_DELAY);
  return delay * (1 - 0.25 * Math.random());
}

function shouldRetry(error: APIError): boolean {
  if (error instanceof APIConnectionError) return true;
  if (error instanceof APIStatusError) return [408, 409, 429].includes(error.status) || error.status >= 500;
  return false;
}

function env(name: string): string | undefined {
  return typeof process === 'undefined' ? undefined : process.env?.[name];
}

/** A failure to send the request or read its response: a timeout when the client's timer aborted it. */
function connectionError(err: unknown, controller: AbortController): APIConnectionError {
  return controller.signal.aborted ? new APITimeoutError({ cause: err }) : new APIConnectionError({ cause: err });
}

/**
 * A client for the Coaade model API.
 *
 * ```ts
 * const client = new Coaade(); // reads COAADE_API_KEY
 * const completion = await client.chat.completions.create({
 *   model: 'coaade-mind-1',
 *   messages: [{ role: 'user', content: 'Hello' }],
 * });
 * ```
 *
 * Run it on a server: an API key must never ship in browser code.
 */
export class Coaade {
  readonly baseURL: string;
  readonly timeout: number;
  readonly maxRetries: number;
  readonly chat: Chat;
  readonly models: Models;
  // Private fields, so the key never shows when the client is logged or inspected.
  #apiKey: string;
  #defaultHeaders: Record<string, string>;

  constructor(options: ClientOptions = {}) {
    const apiKey = options.apiKey ?? env('COAADE_API_KEY');
    if (!apiKey) {
      throw new CoaadeError('No API key: pass apiKey to the client or set the COAADE_API_KEY environment variable.');
    }
    this.#apiKey = apiKey;
    this.baseURL = (options.baseURL ?? (env('COAADE_BASE_URL') || DEFAULT_BASE_URL)).replace(/\/+$/, '');
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.#defaultHeaders = { ...options.defaultHeaders };
    const requester: Requester = {
      json: (method, path, body) => this.#json(method, path, body),
      stream: (path, body) => this.#stream(path, body),
    };
    this.chat = new Chat(requester);
    this.models = new Models(requester);
  }

  #json<T>(method: 'GET' | 'POST', path: string, body: unknown): Promise<T> {
    return this.#send(method, path, body, false, async (response, controller) => {
      try {
        return (await response.json()) as T;
      } catch (err) {
        if (err instanceof SyntaxError && !controller.signal.aborted) throw err;
        throw connectionError(err, controller);
      }
    });
  }

  #stream(path: string, body: unknown): Promise<Stream> {
    return this.#send('POST', path, body, true, async (response, controller) => new Stream(response, controller, this.timeout));
  }

  #headers(stream: boolean, hasBody: boolean): Headers {
    const headers = new Headers({
      Accept: stream ? 'text/event-stream' : 'application/json',
      'User-Agent': USER_AGENT,
      Authorization: `Bearer ${this.#apiKey}`,
    });
    if (hasBody) headers.set('Content-Type', 'application/json');
    for (const [name, value] of Object.entries(this.#defaultHeaders)) headers.set(name, value);
    return headers;
  }

  /** Send a request, retrying as the retry policy says, and hand a successful response to `onSuccess`. */
  async #send<T>(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    stream: boolean,
    onSuccess: (response: Response, controller: AbortController) => Promise<T>,
  ): Promise<T> {
    const url = this.baseURL + path;
    const headers = this.#headers(stream, body !== undefined);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    for (let attempt = 1; ; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeout);
      let error: APIError;
      try {
        let response: Response;
        try {
          response = await fetch(url, { method, headers, body: payload, signal: controller.signal });
        } catch (err) {
          throw connectionError(err, controller);
        }
        if (response.ok) return await onSuccess(response, controller);
        let text: string;
        try {
          text = await response.text();
        } catch (err) {
          throw connectionError(err, controller);
        }
        throw makeStatusError(response.status, response.statusText, response.headers, text);
      } catch (err) {
        if (!(err instanceof APIError)) throw err;
        error = err;
      } finally {
        clearTimeout(timer);
      }
      const delay = retryDelay(attempt, error, this.maxRetries);
      if (delay === undefined) throw error;
      await clock.sleep(delay);
    }
  }
}
