import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  APIConnectionError,
  APIError,
  APIStatusError,
  APITimeoutError,
  AuthenticationError,
  BadRequestError,
  Coaade,
  InternalServerError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
} from '../src/index';
import { parseRetryAfter } from '../src/errors';
import { TEST_KEY, errorReply, useMockAPI } from './mock-api';

const api = useMockAPI();
const once = (options = {}) => new Coaade({ apiKey: TEST_KEY, baseURL: api.baseURL, maxRetries: 0, ...options });
const HI = [{ role: 'user' as const, content: 'Hi' }];

async function caught(run: () => Promise<unknown>): Promise<any> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('expected an error');
}

/** A local port with nothing listening on it. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe('errors', () => {
  const cases: [number, typeof APIStatusError, string, string][] = [
    [400, BadRequestError, 'invalid_request_error', 'unsupported_content'],
    [422, BadRequestError, 'invalid_request_error', 'invalid_request'],
    [401, AuthenticationError, 'authentication_error', 'invalid_api_key'],
    [403, PermissionDeniedError, 'permission_error', 'model_not_in_plan'],
    [404, NotFoundError, 'not_found_error', 'model_not_found'],
    [429, RateLimitError, 'rate_limit_error', 'rate_limit_exceeded'],
    [500, InternalServerError, 'server_error', 'internal_error'],
    [502, InternalServerError, 'server_error', 'model_error'],
    [503, InternalServerError, 'server_error', 'service_unavailable'],
    [504, InternalServerError, 'server_error', 'model_timeout'],
    [413, APIStatusError, 'invalid_request_error', 'context_length_exceeded'],
  ];

  it.each(cases)('status %i throws its error class', async (status, ErrorClass, type, code) => {
    api.enqueue(errorReply(status, type, code, 'Something about the request.'));
    const error = await caught(() => once().chat.completions.create({ model: 'coaade-mind-1', messages: HI }));
    expect(error.constructor).toBe(ErrorClass);
    expect(error).toBeInstanceOf(APIError);
    expect(error).toMatchObject({ name: ErrorClass.name, status, type, code, message: 'Something about the request.', requestId: 'req_1' });
    expect(error.headers.get('x-request-id')).toBe('req_1');
  });

  it('reads param when the API sends it', async () => {
    const body = { error: { message: 'temperature must be a number between 0 and 2.', type: 'invalid_request_error', code: 'invalid_request', param: 'temperature' } };
    api.enqueue({ status: 422, body });
    const error = await caught(() => once().chat.completions.create({ model: 'coaade-mind-1', messages: HI, temperature: 3 }));
    expect(error).toBeInstanceOf(BadRequestError);
    expect(error.param).toBe('temperature');
  });

  it('gives a rate limit error retryAfter and the rate limit headers', async () => {
    const headers = { 'Retry-After': '7', 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '7' };
    api.enqueue(errorReply(429, 'rate_limit_error', 'model_busy', 'Coaade Mind is busy right now.', headers));
    const error = await caught(() => once().chat.completions.create({ model: 'coaade-mind-1', messages: HI }));
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error.retryAfter).toBe(7);
    expect(error.headers.get('x-ratelimit-remaining')).toBe('0');
    expect(error.code).toBe('model_busy');
  });

  it('reads Retry-After as seconds or a date', () => {
    const headers = (value?: string) => new Headers(value === undefined ? {} : { 'retry-after': value });
    expect(parseRetryAfter(headers('2.5'))).toBe(2.5);
    expect(parseRetryAfter(headers('-3'))).toBe(0);
    expect(parseRetryAfter(headers('soon'))).toBeUndefined();
    expect(parseRetryAfter(headers())).toBeUndefined();
    const inTen = parseRetryAfter(headers(new Date(Date.now() + 10_000).toUTCString()))!;
    expect(inTen).toBeGreaterThanOrEqual(8);
    expect(inTen).toBeLessThanOrEqual(10);
  });

  it('throws for a body that is not JSON', async () => {
    api.enqueue({ status: 502, body: '<html>Bad gateway</html>' });
    const error = await caught(() => once().chat.completions.create({ model: 'coaade-mind-1', messages: HI }));
    expect(error).toBeInstanceOf(InternalServerError);
    expect(error.message).toBe('HTTP 502 Bad Gateway');
    expect(error.code).toBeUndefined();
    expect(error.body).toBe('<html>Bad gateway</html>');
  });

  it('gets not found for an unknown model from the mock API', async () => {
    const error = await caught(() => once().chat.completions.create({ model: 'no-such-model', messages: HI }));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('model_not_found');
  });

  it('throws a connection error when the API is unreachable', async () => {
    const client = new Coaade({ apiKey: TEST_KEY, baseURL: `http://127.0.0.1:${await closedPort()}/v1`, maxRetries: 0 });
    const error = await caught(() => client.models.list());
    expect(error.constructor).toBe(APIConnectionError);
    expect(error.status).toBeUndefined();
    expect(error.cause).toBeDefined();
  });

  it('throws a timeout error when the answer is too slow', async () => {
    api.enqueue({ delay: 1000, body: {} });
    const error = await caught(() => once({ timeout: 300 }).models.list());
    expect(error).toBeInstanceOf(APITimeoutError);
    expect(error).toBeInstanceOf(APIConnectionError);
  });
});
