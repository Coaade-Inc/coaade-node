import { describe, expect, it } from 'vitest';
import { Coaade, type ChatCompletionChunk, type MessageParam, type ToolParam } from '../src/index';
import { TEST_KEY, useMockAPI } from './mock-api';

const api = useMockAPI();
const client = () => new Coaade({ apiKey: TEST_KEY, baseURL: api.baseURL });

const WEATHER: ToolParam = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'Get the current weather for a city.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
};
const CLOCK: ToolParam = { type: 'function', function: { name: 'get_time', parameters: { type: 'object', properties: {} } } };
const ASK: MessageParam[] = [{ role: 'user', content: 'Weather in Paris?' }];

describe('tools', () => {
  it('sends tools and tool_choice', async () => {
    await client().chat.completions.create({
      model: 'coaade-mind-1',
      messages: ASK,
      tools: [WEATHER, CLOCK],
      tool_choice: 'required',
      parallel_tool_calls: false,
    });
    expect(api.requests[0]!.body.tools).toEqual([WEATHER, CLOCK]);
    expect(api.requests[0]!.body.tool_choice).toBe('required');
    expect(api.requests[0]!.body.parallel_tool_calls).toBe(false);
  });

  it('returns the tool calls', async () => {
    const completion = await client().chat.completions.create({
      model: 'coaade-mind-1',
      messages: ASK,
      tools: [WEATHER, CLOCK],
      tool_choice: { type: 'function', function: { name: 'get_time' } },
    });
    const choice = completion.choices[0]!;
    expect(choice.finish_reason).toBe('tool_calls');
    expect(choice.message.content).toBeNull();
    expect(choice.message.tool_calls).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'get_time', arguments: '{"query":"Weather in Paris?"}' } },
    ]);
  });

  it('joins streamed tool call deltas', async () => {
    const stream = await client().chat.completions.create({ model: 'coaade-mind-1', messages: ASK, tools: [WEATHER], stream: true });
    const chunks: ChatCompletionChunk[] = [];
    for await (const c of stream) chunks.push(c);
    const deltas = chunks.flatMap((c) => c.choices[0]?.delta.tool_calls ?? []);
    expect(deltas).toHaveLength(3);
    expect(deltas[0]).toMatchObject({ index: 0, id: 'call_1', function: { name: 'get_weather' } });

    const completion = await stream.finalCompletion();
    expect(completion.choices[0]!.finish_reason).toBe('tool_calls');
    const call = completion.choices[0]!.message.tool_calls![0]!;
    expect([call.id, call.type, call.function.name]).toEqual(['call_1', 'function', 'get_weather']);
    expect(JSON.parse(call.function.arguments)).toEqual({ query: 'Weather in Paris?' });
  });

  it('sends a tool call and its result back', async () => {
    const messages: MessageParam[] = [...ASK];
    const first = await client().chat.completions.create({ model: 'coaade-mind-1', messages, tools: [WEATHER] });
    const message = first.choices[0]!.message;
    const call = message.tool_calls![0]!;
    messages.push(message, { role: 'tool', tool_call_id: call.id, content: '18 C and sunny' });

    const second = await client().chat.completions.create({ model: 'coaade-mind-1', messages, tools: [WEATHER] });
    expect(second.choices[0]!.message.content).toBe('The tool returned: 18 C and sunny');
    expect(second.choices[0]!.finish_reason).toBe('stop');
    expect(api.requests[1]!.body.messages).toEqual([
      { role: 'user', content: 'Weather in Paris?' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"query":"Weather in Paris?"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '18 C and sunny' },
    ]);
  });

  it('answers in text with tool_choice none', async () => {
    const completion = await client().chat.completions.create({
      model: 'coaade-mind-1',
      messages: [{ role: 'user', content: 'Hi' }],
      tools: [WEATHER],
      tool_choice: 'none',
    });
    expect(completion.choices[0]!.message).toEqual({ role: 'assistant', content: 'You said: Hi' });
  });
});
