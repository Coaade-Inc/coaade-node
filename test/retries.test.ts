import { createServer } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APIConnectionError, APIStatusError, Coaade, InternalServerError, RateLimitError } from '../src/index';
import { clock, retryDelay } from '../src/client';
import { makeStatusError } from '../src/errors';
import { TEST_KEY, errorReply, useMockAPI } from './mock-api';

const api = useMockAPI();
const client = (options = {}) => new Coaade({ apiKey: TEST_KEY, baseURL: api.baseURL, ...options });
const HI = [{ role: 'user' as const, content: 'Hi' }];
const busy = (status = 503, headers: Record<string, string> = {}) => errorReply(status, 'server_error', 'service_unavailable', 'Try again.', headers);

let sleeps: number[];

beforeEach(() => {
  sleeps = [];
  vi.spyOn(clock, 'sleep').mockImplementation(async (ms: number) => {
    sleeps.push(ms);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function caught(run: () => Promise<unknown>): Promise<any> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('expected an error');
}

describe('retries', () => {
  it('retries, then succeeds', async () => {
    api.enqueue(busy(503), busy(500));
    const completion = await client().chat.completions.create({ model: 'coaade-mind-1', messages: HI });
    expect(completion.choices[0]!.message.content).toBe('You said: Hi');
    expect(api.requests).toHaveLength(3);
    expect(api.requests[2]!.body).toEqual(api.requests[0]!.body);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[0]).toBeGreaterThanOrEqual(375);
    expect(sleeps[0]).toBeLessThanOrEqual(500);
    expect(sleeps[1]).toBeGreaterThanOrEqual(750);
    expect(sleeps[1]).toBeLessThanOrEqual(1000);
  });

  it.each([408, 409, 429, 500, 502, 503, 504])('retries %i', async (status) => {
    api.enqueue(busy(status));
    await client().models.list();
    expect(api.requests).toHaveLength(2);
  });

  it.each([400, 401, 403, 404, 413, 422])('does not retry %i', async (status) => {
    api.enqueue(errorReply(status, 'invalid_request_error', 'nope', 'No.'));
    expect(await caught(() => client().models.list())).toBeInstanceOf(APIStatusError);
    expect(api.requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('throws the last error when the retries run out', async () => {
    api.enqueue(busy(), busy(), busy(), busy());
    expect(await caught(() => client().models.list())).toBeInstanceOf(InternalServerError);
    expect(api.requests).toHaveLength(3);
    expect(sleeps).toHaveLength(2);
  });

  it('sends once with maxRetries 0', async () => {
    api.enqueue(busy());
    expect(await caught(() => client({ maxRetries: 0 }).models.list())).toBeInstanceOf(InternalServerError);
    expect(api.requests).toHaveLength(1);
  });

  it('waits as long as Retry-After says', async () => {
    api.enqueue(errorReply(429, 'rate_limit_error', 'model_busy', 'Busy.', { 'Retry-After': '5' }));
    await client().models.list();
    expect(sleeps).toEqual([5000]);
  });

  it('throws at once when Retry-After is over a minute', async () => {
    api.enqueue(errorReply(429, 'rate_limit_error', 'rate_limit_exceeded', 'Slow down.', { 'Retry-After': '120' }));
    const error = await caught(() => client().models.list());
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error.retryAfter).toBe(120);
    expect(api.requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('retries connection errors', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    await new Promise((resolve) => server.close(resolve));
    const error = await caught(() => new Coaade({ apiKey: TEST_KEY, baseURL: `http://127.0.0.1:${port}/v1` }).models.list());
    expect(error).toBeInstanceOf(APIConnectionError);
    expect(sleeps).toHaveLength(2);
  });

  it('retries timeouts', async () => {
    api.enqueue({ delay: 1000, body: {} });
    const models = await client({ timeout: 300 }).models.list();
    expect(models.data).toHaveLength(2);
    expect(sleeps).toHaveLength(1);
  });

  it('retries a stream until it starts', async () => {
    api.enqueue(busy(502));
    const stream = await client().chat.completions.create({ model: 'coaade-mind-1', messages: HI, stream: true });
    expect((await stream.finalMessage()).content).toBe('You said: Hi');
    expect(api.requests).toHaveLength(2);
  });

  it('backs off exponentially with jitter, up to a cap', () => {
    const error = makeStatusError(500, '', new Headers(), '');
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect([1, 2, 3, 4, 5, 6].map((n) => retryDelay(n, error, 10))).toEqual([500, 1000, 2000, 4000, 8000, 8000]);
    vi.spyOn(Math, 'random').mockReturnValue(1);
    expect([1, 2, 3].map((n) => retryDelay(n, error, 10))).toEqual([375, 750, 1500]);
    expect(retryDelay(11, error, 10)).toBeUndefined();
  });
});
