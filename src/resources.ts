import type { Stream } from './streaming';
import type {
  ChatCompletion,
  ChatCompletionCreateParams,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
  ModelList,
} from './types';

/** @internal How the endpoints send requests through the client. */
export interface Requester {
  json<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T>;
  stream(path: string, body: unknown): Promise<Stream>;
}

export class Completions {
  #requester: Requester;

  /** @internal */
  constructor(requester: Requester) {
    this.#requester = requester;
  }

  /**
   * Send a conversation and get the model's answer (POST /chat/completions). With `stream: true`, the promise
   * resolves to a Stream of chunks as soon as the answer starts. Fields left undefined aren't sent.
   */
  create(params: ChatCompletionCreateParamsNonStreaming): Promise<ChatCompletion>;
  create(params: ChatCompletionCreateParamsStreaming): Promise<Stream>;
  create(params: ChatCompletionCreateParams): Promise<ChatCompletion | Stream>;
  create(params: ChatCompletionCreateParams): Promise<ChatCompletion | Stream> {
    if (params.stream) return this.#requester.stream('/chat/completions', params);
    return this.#requester.json<ChatCompletion>('POST', '/chat/completions', params);
  }
}

export class Chat {
  readonly completions: Completions;

  /** @internal */
  constructor(requester: Requester) {
    this.completions = new Completions(requester);
  }
}

export class Models {
  #requester: Requester;

  /** @internal */
  constructor(requester: Requester) {
    this.#requester = requester;
  }

  /** The models your key can call (GET /models). The list depends on the key owner's plan. */
  list(): Promise<ModelList> {
    return this.#requester.json<ModelList>('GET', '/models');
  }
}
