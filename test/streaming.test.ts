import { describe, expect, it } from 'vitest';
import {
  APIError,
  APITimeoutError,
  AuthenticationError,
  Coaade,
  CoaadeError,
  Stream,
  type ChatCompletionChunk,
  type ClientOptions,
  type MessageParam,
} from '../src/index';
import { SSEDecoder } from '../src/streaming';
import { CREATED, TEST_KEY, USAGE, chunk, useMockAPI } from './mock-api';

const api = useMockAPI();
const client = (options: ClientOptions = {}) => new Coaade({ apiKey: TEST_KEY, baseURL: api.baseURL, ...options });
const COUNT: MessageParam[] = [{ role: 'user', content: 'Count to three please' }];

async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('expected an error');
}

describe('streaming', () => {
  it('yields the chunks as they arrive', async () => {
    const stream = await client().chat.completions.create({ model: 'coaade-mind-1', messages: COUNT, stream: true });
    expect(stream).toBeInstanceOf(Stream);
    const chunks: ChatCompletionChunk[] = [];
    for await (const c of stream) chunks.push(c);
    expect(chunks[0]!.choices[0]!.delta.role).toBe('assistant');
    expect(chunks.map((c) => c.choices[0]!.delta.content ?? '').join('')).toBe('You said: Count to three please');
    expect(chunks[chunks.length - 1]!.choices[0]!.finish_reason).toBe('stop');
    expect(api.requests[0]!.body.stream).toBe(true);
    expect(api.requests[0]!.headers.accept).toBe('text/event-stream');
  });

  it('finalCompletion joins the chunks', async () => {
    const stream = await client().chat.completions.create({
      model: 'coaade-mind-1',
      messages: COUNT,
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(await stream.finalCompletion()).toEqual({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      created: CREATED,
      model: 'coaade-mind-1',
      choices: [
        { index: 0, message: { role: 'assistant', content: 'You said: Count to three please' }, finish_reason: 'stop', logprobs: null },
      ],
      usage: USAGE,
    });
    expect(api.requests[0]!.body.stream_options).toEqual({ include_usage: true });
  });

  it('finalMessage after a for await loop returns what the loop read', async () => {
    const stream = await client().chat.completions.create({ model: 'coaade-mind-1', messages: COUNT, stream: true });
    let count = 0;
    for await (const _ of stream) count++;
    expect(count).toBe(8);
    expect(await stream.finalMessage()).toEqual({ role: 'assistant', content: 'You said: Count to three please' });
  });

  it('can be read once', async () => {
    const stream = await client().chat.completions.create({ model: 'coaade-mind-1', messages: COUNT, stream: true });
    await stream.finalCompletion();
    const error = await thrown(async () => {
      for await (const _ of stream) {
        // nothing left
      }
    });
    expect(error).toBeInstanceOf(CoaadeError);
  });

  it('throws an error sent inside the stream', async () => {
    const error = { error: { message: 'The model request failed. Please try again.', type: 'server_error', code: 'model_error' } };
    api.enqueue({ events: [chunk({ role: 'assistant', content: '' }), chunk({ content: 'Par' }), error, 'data: [DONE]\n\n'] });
    const stream = await client().chat.completions.create({ model: 'coaade-mind-1', messages: COUNT, stream: true });
    const seen: string[] = [];
    const caught = await thrown(async () => {
      for await (const c of stream) seen.push(c.choices[0]!.delta.content ?? '');
    });
    expect(seen).toEqual(['', 'Par']);
    expect(caught).toBeInstanceOf(APIError);
    expect(caught).toMatchObject({
      status: undefined,
      type: 'server_error',
      code: 'model_error',
      message: 'The model request failed. Please try again.',
      requestId: 'req_1',
    });
  });

  it('applies the timeout between reads', async () => {
    api.enqueue({ events: [chunk({ role: 'assistant', content: '' }), 1000, 'data: [DONE]\n\n'] });
    const stream = await client({ timeout: 300, maxRetries: 0 }).chat.completions.create({
      model: 'coaade-mind-1',
      messages: COUNT,
      stream: true,
    });
    expect(await thrown(() => stream.finalCompletion())).toBeInstanceOf(APITimeoutError);
  });

  it('throws an error status before the stream starts', async () => {
    const bad = new Coaade({ apiKey: 'coaade_sk_wrong', baseURL: api.baseURL });
    const error = await thrown(() => bad.chat.completions.create({ model: 'coaade-mind-1', messages: COUNT, stream: true }));
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error).toMatchObject({ status: 401, code: 'invalid_api_key' });
    expect(api.requests).toHaveLength(1);
  });
});

describe('SSEDecoder', () => {
  const encoder = new TextEncoder();

  it('handles split reads, comments and line endings', () => {
    const decoder = new SSEDecoder();
    const events: string[] = [];
    for (const part of ['data: {"a"', ': 1}\r', '\n\r\n: keep-alive\n\n', 'data: line one\ndata: line two\n', '\n', 'data: [DONE]']) {
      events.push(...decoder.feed(encoder.encode(part)));
    }
    events.push(...decoder.flush());
    expect(events).toEqual(['{"a": 1}', 'line one\nline two', '[DONE]']);
  });

  it('joins multibyte characters split across reads', () => {
    const bytes = encoder.encode('data: caf\u00e9\n\n');
    const decoder = new SSEDecoder();
    expect([...decoder.feed(bytes.slice(0, 10)), ...decoder.feed(bytes.slice(10))]).toEqual(['caf\u00e9']);
  });
});
