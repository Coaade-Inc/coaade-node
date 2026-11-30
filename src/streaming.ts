import { APIConnectionError, APIError, APITimeoutError, CoaadeError } from './errors';
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionMessage,
  CompletionUsage,
  FinishReason,
  ToolCall,
} from './types';

const NEWLINE = /\r\n|\r|\n/;

/** Turns the bytes of a Server-Sent Events stream into each event's data. Comments (keep-alives) are skipped. */
export class SSEDecoder {
  #text = new TextDecoder();
  #buffer = '';
  #data: string[] = [];

  feed(bytes: Uint8Array): string[] {
    return this.#lines(this.#text.decode(bytes, { stream: true }), false);
  }

  flush(): string[] {
    return this.#lines(this.#text.decode(), true);
  }

  #lines(chunk: string, final: boolean): string[] {
    let text = this.#buffer + chunk;
    let held = '';
    if (!final && text.endsWith('\r')) {
      // It may be the first half of a "\r\n" split across reads.
      held = '\r';
      text = text.slice(0, -1);
    }
    const lines = text.split(NEWLINE);
    this.#buffer = final ? '' : lines.pop()! + held;
    const events: string[] = [];
    for (const line of lines) {
      if (line === '') {
        if (this.#data.length) {
          events.push(this.#data.join('\n'));
          this.#data = [];
        }
      } else if (!line.startsWith(':')) {
        const colon = line.indexOf(':');
        const name = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? '' : line.slice(colon + 1);
        if (name === 'data') this.#data.push(value.startsWith(' ') ? value.slice(1) : value);
      }
    }
    if (final && this.#data.length) {
      events.push(this.#data.join('\n'));
      this.#data = [];
    }
    return events;
  }
}

interface ChoiceSoFar {
  content: string | null;
  toolCalls: Map<number, ToolCall>;
  finishReason: FinishReason | null;
}

/** Joins a stream's chunks into one ChatCompletion. */
class Accumulator {
  #id = '';
  #created = 0;
  #model = '';
  #usage: CompletionUsage | undefined;
  #choices = new Map<number, ChoiceSoFar>();

  add(chunk: ChatCompletionChunk): void {
    this.#id ||= chunk.id;
    this.#created ||= chunk.created;
    this.#model ||= chunk.model;
    if (chunk.usage) this.#usage = chunk.usage;
    for (const choice of chunk.choices ?? []) {
      let acc = this.#choices.get(choice.index);
      if (!acc) {
        acc = { content: null, toolCalls: new Map(), finishReason: null };
        this.#choices.set(choice.index, acc);
      }
      const delta = choice.delta ?? {};
      if (typeof delta.content === 'string') acc.content = (acc.content ?? '') + delta.content;
      for (const call of delta.tool_calls ?? []) {
        let tool = acc.toolCalls.get(call.index);
        if (!tool) {
          tool = { id: '', type: 'function', function: { name: '', arguments: '' } };
          acc.toolCalls.set(call.index, tool);
        }
        if (call.id) tool.id = call.id;
        if (call.type) tool.type = call.type;
        tool.function.name += call.function?.name ?? '';
        tool.function.arguments += call.function?.arguments ?? '';
      }
      if (choice.finish_reason) acc.finishReason = choice.finish_reason;
    }
  }

  completion(): ChatCompletion {
    const indexes = [...this.#choices.keys()].sort((a, b) => a - b);
    const choices = (indexes.length ? indexes : [0]).map((index) => {
      const acc = this.#choices.get(index) ?? { content: null, toolCalls: new Map<number, ToolCall>(), finishReason: null };
      const toolCalls = [...acc.toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
      const message: ChatCompletionMessage = { role: 'assistant', content: acc.content };
      if (toolCalls.length) message.tool_calls = toolCalls;
      return { index, message, finish_reason: acc.finishReason, logprobs: null };
    });
    const completion: ChatCompletion = { id: this.#id, object: 'chat.completion', created: this.#created, model: this.#model, choices };
    if (this.#usage) completion.usage = this.#usage;
    return completion;
  }
}

/**
 * A streamed chat completion. Read it with `for await`, once: each item is a ChatCompletionChunk. Breaking out of the
 * loop closes the connection.
 *
 * `finalCompletion()` reads the stream to the end and returns the whole answer as one ChatCompletion.
 */
export class Stream implements AsyncIterable<ChatCompletionChunk> {
  /** The HTTP response the chunks are read from. */
  readonly response: Response;
  #controller: AbortController;
  #timeout: number;
  #started = false;
  #accumulator = new Accumulator();

  /** @internal Made by `client.chat.completions.create({ stream: true })`. */
  constructor(response: Response, controller: AbortController, timeout: number) {
    this.response = response;
    this.#controller = controller;
    this.#timeout = timeout;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<ChatCompletionChunk, void, undefined> {
    if (this.#started) throw new CoaadeError('This stream has already been read. A stream can be read once.');
    this.#started = true;
    if (!this.response.body) return;
    const reader = this.response.body.getReader();
    const decoder = new SSEDecoder();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      for (;;) {
        // The timeout applies to each wait for data: a stream may run long, but not go quiet for that long.
        timer = setTimeout(() => {
          timedOut = true;
          this.#controller.abort();
        }, this.#timeout);
        let result: ReadableStreamReadResult<Uint8Array>;
        try {
          result = await reader.read();
        } catch (err) {
          throw timedOut ? new APITimeoutError({ cause: err }) : new APIConnectionError({ cause: err });
        } finally {
          clearTimeout(timer);
        }
        for (const data of result.done ? decoder.flush() : decoder.feed(result.value)) {
          if (data === '[DONE]') return;
          const chunk = this.#parse(data);
          this.#accumulator.add(chunk);
          yield chunk;
        }
        if (result.done) return;
      }
    } finally {
      clearTimeout(timer);
      reader.cancel().catch(() => {});
    }
  }

  /**
   * Read the stream to the end and return the whole answer as one ChatCompletion: the chunks' text and tool calls
   * joined, with the last finish reason and, with `stream_options: { include_usage: true }`, the usage. After a
   * `for await` loop, it returns what the loop read.
   */
  async finalCompletion(): Promise<ChatCompletion> {
    if (!this.#started) {
      for await (const _ of this) {
        // Read to the end.
      }
    }
    return this.#accumulator.completion();
  }

  /** Read the stream to the end and return the assistant's whole answer. */
  async finalMessage(): Promise<ChatCompletionMessage> {
    return (await this.finalCompletion()).choices[0]!.message;
  }

  #parse(data: string): ChatCompletionChunk {
    const payload = JSON.parse(data);
    if (payload && typeof payload === 'object' && payload.error != null) {
      // The request failed after the stream started: the API's last event is the error.
      throw new APIError('The stream ended with an error.', {
        body: payload,
        requestId: this.response.headers.get('x-request-id') ?? undefined,
      });
    }
    return payload as ChatCompletionChunk;
  }
}
