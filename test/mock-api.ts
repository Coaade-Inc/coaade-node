/**
 * A local stand-in for the Coaade model API, for the tests.
 *
 * It answers like the API: bearer-key auth, GET /v1/models, and POST /v1/chat/completions as JSON or as Server-Sent
 * Events (with a keep-alive comment, and a usage chunk with include_usage). Errors use the API's
 * { error: { message, type, code } } shape, and every response has an x-request-id.
 *
 * With tools, it calls the first tool (or the one tool_choice names) with { query: <the user's text> }. After a tool
 * message, it answers with the tool's result. Tests can queue scripted replies (error statuses, Retry-After, delays,
 * broken streams), which are sent first, in order.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach } from 'vitest';

export const TEST_KEY = 'coaade_sk_test_4f9c2a7e1b';
export const MODELS = ['coaade-mind-1', 'coaade-code-2'];
export const CREATED = 1767225600;
export const USAGE = { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 };

/** A stream event: an object is sent as a data event, a string is written as is, a number pauses that many ms. */
export type Event = Record<string, unknown> | string | number;

export interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  events?: Event[];
  /** Milliseconds to wait before answering */
  delay?: number;
}

export interface Recorded {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: any;
}

export function errorReply(status: number, type: string, code: string, message: string, headers: Record<string, string> = {}): Reply {
  return { status, body: { error: { message, type, code } }, headers };
}

export function chunk(delta: Record<string, unknown>, finishReason: string | null = null, model = 'coaade-mind-1') {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: CREATED,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function text(message: any): string {
  if (Array.isArray(message?.content)) return message.content.map((part: any) => part.text ?? '').join('\n');
  return message?.content ?? '';
}

function chat(body: any): Reply {
  const model = body?.model;
  if (!MODELS.includes(model)) return errorReply(404, 'not_found_error', 'model_not_found', `The model "${model}" does not exist.`);
  const messages: any[] = body.messages ?? [];
  if (!messages.length) return errorReply(422, 'invalid_request_error', 'invalid_request', 'messages must be a non-empty array.');
  const last = messages[messages.length - 1];
  const tools: any[] = body.tools ?? [];
  const toolChoice = body.tool_choice ?? 'auto';
  let call: any = null;
  let content: string | null;
  if (last.role === 'tool') {
    content = `The tool returned: ${text(last)}`;
  } else if (tools.length && toolChoice !== 'none') {
    const name = typeof toolChoice === 'object' ? toolChoice.function.name : tools[0].function.name;
    call = { id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify({ query: text(last) }) } };
    content = null;
  } else {
    content = `You said: ${text(last)}`;
  }
  const finishReason = call ? 'tool_calls' : 'stop';

  if (!body.stream) {
    const message: any = { role: 'assistant', content };
    if (call) message.tool_calls = [call];
    const choice = { index: 0, message, finish_reason: finishReason, logprobs: null };
    return { body: { id: 'chatcmpl-test', object: 'chat.completion', created: CREATED, model, choices: [choice], usage: USAGE } };
  }

  const events: Event[] = [chunk({ role: 'assistant', content: '' }, null, model), ': keep-alive\n\n'];
  if (call) {
    const args: string = call.function.arguments;
    const half = Math.floor(args.length / 2);
    const first = { index: 0, id: 'call_1', type: 'function', function: { name: call.function.name, arguments: '' } };
    events.push(chunk({ tool_calls: [first] }, null, model));
    events.push(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(0, half) } }] }, null, model));
    events.push(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(half) } }] }, null, model));
  } else {
    for (const word of (content ?? '').match(/\S+\s*/g) ?? []) events.push(chunk({ content: word }, null, model));
  }
  events.push(chunk({}, finishReason, model));
  if (body.stream_options?.include_usage) events.push({ ...chunk({}, null, model), choices: [], usage: USAGE });
  events.push('data: [DONE]\n\n');
  return { events };
}

export class MockAPI {
  requests: Recorded[] = [];
  baseURL = '';
  #replies: Reply[] = [];
  #count = 0;
  #server: Server = createServer((req, res) => {
    res.on('error', () => {});
    req.on('error', () => {});
    void (async () => {
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(part as Buffer);
      const raw = Buffer.concat(parts).toString('utf8');
      const body = raw ? JSON.parse(raw) : undefined;
      this.requests.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
      const requestId = `req_${++this.#count}`;
      const reply = this.#replies.shift() ?? this.simulate(req.method ?? '', req.url ?? '', req.headers.authorization ?? '', body);
      if (reply.delay) await sleep(reply.delay);
      if (res.destroyed) return;
      res.statusCode = reply.status ?? 200;
      res.setHeader('x-request-id', requestId);
      for (const [name, value] of Object.entries(reply.headers ?? {})) res.setHeader(name, value);
      if (!reply.events) {
        const isText = typeof reply.body === 'string';
        res.setHeader('Content-Type', isText ? 'text/html' : 'application/json');
        res.end(reply.body === undefined ? '' : isText ? (reply.body as string) : JSON.stringify(reply.body));
        return;
      }
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.flushHeaders();
      for (const event of reply.events) {
        if (typeof event === 'number') {
          await sleep(event);
          continue;
        }
        if (res.destroyed) return;
        res.write(typeof event === 'string' ? event : `data: ${JSON.stringify(event)}\n\n`);
      }
      res.end();
    })();
  });

  simulate(method: string, path: string, authorization: string, body: any): Reply {
    if (authorization !== `Bearer ${TEST_KEY}`) return errorReply(401, 'authentication_error', 'invalid_api_key', 'Invalid API key.');
    if (method === 'GET' && path === '/v1/models') {
      const data = MODELS.map((id) => ({ id, object: 'model', created: CREATED, owned_by: 'coaade' }));
      return { body: { object: 'list', data } };
    }
    if (method === 'POST' && path === '/v1/chat/completions') return chat(body);
    return errorReply(404, 'not_found_error', 'not_found', 'Not found.');
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    const { port } = this.#server.address() as AddressInfo;
    this.baseURL = `http://127.0.0.1:${port}/v1`;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  reset(): void {
    this.requests = [];
    this.#replies = [];
    this.#count = 0;
  }

  enqueue(...replies: Reply[]): void {
    this.#replies.push(...replies);
  }
}

/** A MockAPI for the test file: started before its tests, reset before each one, stopped after. */
export function useMockAPI(): MockAPI {
  const api = new MockAPI();
  beforeAll(() => api.start());
  afterAll(() => api.stop());
  beforeEach(() => api.reset());
  return api;
}
