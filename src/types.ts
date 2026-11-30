/** The models the API serves. `client.models.list()` returns the ones your key's plan can call. */
export type ChatModel = 'coaade-mind-1' | 'coaade-code-2';

/** How much Coaade Mind thinks before it answers. The default is 'low'; other models ignore it. */
export type ReasoningEffort = 'off' | 'low' | 'high';

/** Why the answer ended: it was done, it hit max_tokens, or the model is calling tools. */
export type FinishReason = 'stop' | 'length' | 'tool_calls';

// Requests

export interface TextContentPart {
  type: 'text';
  text: string;
}

export type MessageContent = string | TextContentPart[];

export interface SystemMessageParam {
  role: 'system';
  content: MessageContent;
}

/** Treated like a system message. */
export interface DeveloperMessageParam {
  role: 'developer';
  content: MessageContent;
}

export interface UserMessageParam {
  role: 'user';
  content: MessageContent;
}

/** An earlier answer. To continue after tool calls, send back the assistant message that made them. */
export interface AssistantMessageParam {
  role: 'assistant';
  content?: MessageContent | null;
  tool_calls?: ToolCall[];
}

/** The result of a tool call, sent back to the model. */
export interface ToolMessageParam {
  role: 'tool';
  tool_call_id: string;
  content: MessageContent;
}

export type MessageParam =
  | SystemMessageParam
  | DeveloperMessageParam
  | UserMessageParam
  | AssistantMessageParam
  | ToolMessageParam;

export interface FunctionDefinition {
  name: string;
  description?: string;
  /** The function's arguments, as a JSON Schema object. */
  parameters?: Record<string, unknown>;
  strict?: boolean;
}

/** A function the model may call. Your code runs it, then sends the result back in a tool message. */
export interface ToolParam {
  type: 'function';
  function: FunctionDefinition;
}

export interface NamedToolChoice {
  type: 'function';
  function: { name: string };
}

/**
 * 'auto' (the default with tools) lets the model decide, 'none' calls no tool, 'required' calls at least one, and
 * `{ type: 'function', function: { name } }` calls that one.
 */
export type ToolChoice = 'none' | 'auto' | 'required' | NamedToolChoice;

export interface StreamOptions {
  /** End the stream with one more chunk that carries the token usage (and no choices). */
  include_usage?: boolean;
}

export interface ChatCompletionCreateParamsBase {
  /** 'coaade-mind-1' or 'coaade-code-2'. */
  model: ChatModel | (string & {});
  /** The conversation, in order, ending with a user message (or with tool results). */
  messages: MessageParam[];
  /** True to get a Stream of chunks as the answer is written. */
  stream?: boolean;
  /** `{ include_usage: true }` ends a stream with a chunk that carries the usage. */
  stream_options?: StreamOptions;
  /** Sampling temperature, 0 to 2. */
  temperature?: number;
  /** The most tokens the answer may have. An answer that reaches it ends with finish_reason 'length'. */
  max_tokens?: number;
  /** The same cap; used instead of max_tokens when both are sent. */
  max_completion_tokens?: number;
  /** Coaade Mind's thinking: 'off', 'low' (the default) or 'high'. */
  reasoning_effort?: ReasoningEffort;
  /** Functions the model may call. */
  tools?: ToolParam[];
  tool_choice?: ToolChoice;
  /** false asks for at most one tool call per answer. */
  parallel_tool_calls?: boolean;
}

export interface ChatCompletionCreateParamsNonStreaming extends ChatCompletionCreateParamsBase {
  stream?: false;
}

export interface ChatCompletionCreateParamsStreaming extends ChatCompletionCreateParamsBase {
  stream: true;
}

export type ChatCompletionCreateParams = ChatCompletionCreateParamsNonStreaming | ChatCompletionCreateParamsStreaming;

// Responses

export interface CompletionUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    /** The arguments as JSON text, as the model wrote them. Parse them and check them before you act on them. */
    arguments: string;
  };
}

/** The assistant's answer. Push it onto `messages` as is to continue the conversation. */
export interface ChatCompletionMessage {
  role: 'assistant';
  content: string | null;
  tool_calls?: ToolCall[];
}

export interface ChatCompletionChoice {
  index: number;
  message: ChatCompletionMessage;
  finish_reason: FinishReason | null;
  logprobs?: null;
}

export interface ChatCompletion {
  id: string;
  object: 'chat.completion';
  /** When the completion was made, in Unix seconds. */
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage?: CompletionUsage;
}

export interface ToolCallDelta {
  /** Which tool call of the answer this slice belongs to. */
  index: number;
  id?: string;
  type?: 'function';
  function?: {
    name?: string;
    /** A slice of the arguments' JSON text: join the slices of a call, in order. */
    arguments?: string;
  };
}

export interface ChatCompletionChunkDelta {
  role?: 'assistant';
  content?: string | null;
  tool_calls?: ToolCallDelta[];
}

export interface ChatCompletionChunkChoice {
  index: number;
  delta: ChatCompletionChunkDelta;
  finish_reason: FinishReason | null;
}

export interface ChatCompletionChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  /** Empty in the last chunk of a stream with include_usage, which carries `usage` instead. */
  choices: ChatCompletionChunkChoice[];
  usage?: CompletionUsage | null;
}

export interface Model {
  id: string;
  object: 'model';
  created: number;
  owned_by: string;
}

export interface ModelList {
  object: 'list';
  data: Model[];
}
