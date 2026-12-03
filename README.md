# Coaade TypeScript and JavaScript SDK

The official Node.js library for the [Coaade model API](https://docs.coaade.com/docs/api/chat-completions). Call Coaade Mind 1.0 and Coaade Code 2.0 from TypeScript or JavaScript, with streaming, tool calling, full types and automatic retries. It runs on Node.js 18 or later, using the built-in `fetch`, and ships as both an ES module and CommonJS.

> [!WARNING]
> Never put an API key in browser code. Anyone who opens your site can read a key that ships to the browser, and use it as you. Call the API from your server, and have your front end talk to your server.

## Install

```bash
npm install @coaade/sdk
```

## Quickstart

Create an API key with **Call models** turned on in the [Coaade Console](https://platform.coaade.com/api-keys), and save it in the `COAADE_API_KEY` environment variable.

```ts
import Coaade from '@coaade/sdk';

const client = new Coaade(); // reads COAADE_API_KEY

const completion = await client.chat.completions.create({
  model: 'coaade-mind-1',
  messages: [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'Write a haiku about databases.' },
  ],
});
console.log(completion.choices[0].message.content);
```

With CommonJS, use `const { Coaade } = require('@coaade/sdk');`.

`completion.choices[0].finish_reason` is `'stop'`, or `'length'` when the answer reached `max_tokens`, and `completion.usage` holds the token counts. Every request and response is typed: `ChatCompletion`, `ChatCompletionChunk`, `MessageParam`, `ToolParam` and the rest are exported from `@coaade/sdk`.

| Model id | Name | Plans |
| --- | --- | --- |
| `coaade-mind-1` | Coaade Mind 1.0 | All plans |
| `coaade-code-2` | Coaade Code 2.0 | Pro, Team and Enterprise |

`await client.models.list()` returns the models your key can call. With Coaade Mind, `reasoning_effort` sets how much it thinks before it answers: `'off'`, `'low'` (the default) or `'high'`. Its thinking is never returned.

`create()` also takes `temperature` (0 to 2), `max_tokens` (or `max_completion_tokens`), `stream`, `stream_options`, `tools`, `tool_choice` and `parallel_tool_calls`.

## Streaming

With `stream: true`, `create()` resolves to a `Stream` of typed `ChatCompletionChunk` objects as the answer is written. Read it with `for await`:

```ts
const stream = await client.chat.completions.create({
  model: 'coaade-mind-1',
  messages: [{ role: 'user', content: 'Count to five.' }],
  stream: true,
  stream_options: { include_usage: true },
});

for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta.content ?? '');
}

const completion = await stream.finalCompletion();
console.log('\n', completion.usage);
```

`stream.finalCompletion()` returns the whole answer as one `ChatCompletion`: the text and tool calls joined, the finish reason and, with `include_usage`, the usage. `stream.finalMessage()` returns just the message. Call either one without a loop to wait for the whole answer. A stream can be read once. Breaking out of the loop closes the connection.

If the request fails after the stream has started, the loop throws an `APIError` with the API's `code` and `message`.

## Tools

Describe functions in `tools`, and the model can ask you to call them. Your code runs each call and sends the result back in a `tool` message, then the model answers with it.

```ts
import Coaade, { type MessageParam, type ToolParam } from '@coaade/sdk';

const client = new Coaade();

const tools: ToolParam[] = [
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get the current weather in a city.',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
      },
    },
  },
];

function getWeather(city: string): string {
  return `18 C and sunny in ${city}`; // call your weather service here
}

const messages: MessageParam[] = [{ role: 'user', content: "What's the weather in Paris?" }];
let completion = await client.chat.completions.create({ model: 'coaade-mind-1', messages, tools });
let message = completion.choices[0].message;

while (message.tool_calls?.length) {
  messages.push(message); // send the assistant's tool calls back as they came
  for (const call of message.tool_calls) {
    const args = JSON.parse(call.function.arguments);
    messages.push({ role: 'tool', tool_call_id: call.id, content: getWeather(args.city) });
  }
  completion = await client.chat.completions.create({ model: 'coaade-mind-1', messages, tools });
  message = completion.choices[0].message;
}

console.log(message.content);
```

- `tool_choice` is `'auto'` (the model decides), `'none'`, `'required'`, or `{ type: 'function', function: { name: 'get_weather' } }` to call that function.
- `parallel_tool_calls: false` asks for at most one tool call per answer.
- `call.function.arguments` is JSON text written by the model. Check it before you act on it.
- When streaming, tool calls arrive in pieces in `chunk.choices[0].delta.tool_calls`. `(await stream.finalMessage()).tool_calls` has them joined.

Tool calling is rolling out on the API. Until it's available, a request with `tools` gets `400 tools_not_supported` (a `BadRequestError`).

## Errors and retries

Every error the SDK throws is a `CoaadeError`, and every failed request throws an `APIError`:

| Error | When |
| --- | --- |
| `BadRequestError` | 400 or 422: the request is invalid |
| `AuthenticationError` | 401: the API key is missing, malformed or unknown |
| `PermissionDeniedError` | 403: the key has no model access, or its plan doesn't include the model |
| `NotFoundError` | 404: no such model |
| `RateLimitError` | 429: a rate or fair-use limit was hit, or the model is busy |
| `InternalServerError` | 5xx: the API or the model failed |
| `APIStatusError` | Any other error status, such as 413 `context_length_exceeded`. The base of the six above |
| `APIConnectionError` | The API couldn't be reached, or the connection broke |
| `APITimeoutError` | No answer within the timeout. A kind of `APIConnectionError` |

An `APIError` has `message`, `type`, `code` (branch on this), `param`, `status` and `requestId`, the response's `x-request-id`. Quote the request id if you contact support. Status errors also have the response `headers`, including any `x-ratelimit-*` headers, and a `RateLimitError` has `retryAfter`, in seconds.

```ts
import Coaade, { APIConnectionError, APIStatusError, RateLimitError } from '@coaade/sdk';

const client = new Coaade();

try {
  await client.chat.completions.create({ model: 'coaade-code-2', messages: [{ role: 'user', content: 'Hello' }] });
} catch (err) {
  if (err instanceof RateLimitError) {
    console.log(`Limited (${err.code}); try again in ${err.retryAfter} s`);
  } else if (err instanceof APIStatusError) {
    console.log(err.status, err.code, err.message, err.requestId);
  } else if (err instanceof APIConnectionError) {
    console.log("Couldn't reach the Coaade API");
  } else {
    throw err;
  }
}
```

The SDK retries a request that failed with a connection error, a timeout, 408, 409, 429 or 5xx, twice by default. It waits with exponential backoff and jitter (about 0.5 s, then 1 s, doubling up to 8 s). When the response has a `Retry-After` header, it waits that long instead. If `Retry-After` asks for more than 60 seconds, the error is thrown at once so you can decide. Other 4xx errors are never retried. A stream is retried only until it starts.

Set `maxRetries: 0` to turn retries off.

## Configuration

```ts
import Coaade from '@coaade/sdk';

const client = new Coaade({
  apiKey: process.env.MY_COAADE_KEY, // default: the COAADE_API_KEY environment variable
  baseURL: 'https://api.coaade.com/v1', // default: COAADE_BASE_URL, else this URL
  timeout: 30_000, // milliseconds; default 60 000
  maxRetries: 3, // default 2
  defaultHeaders: { 'X-My-App': 'reports' }, // sent with every request
});
```

| Option | Default | Description |
| --- | --- | --- |
| `apiKey` | `COAADE_API_KEY` | A `coaade_sk_` key with **Call models** on |
| `baseURL` | `COAADE_BASE_URL`, else `https://api.coaade.com/v1` | Where the API is |
| `timeout` | `60000` | Milliseconds to wait for the API, and between two reads of a stream |
| `maxRetries` | `2` | Retries after a retryable failure |
| `defaultHeaders` | none | Headers to send with every request |

Keep keys out of your source code: read them from the environment or a secrets manager. Requests send a `User-Agent` of `coaade-node/<version>`.

## Requirements

Node.js 18 or later. The SDK has no runtime dependencies.

## License

MIT. See [LICENSE](LICENSE).
