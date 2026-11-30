import { describe, expect, it } from 'vitest';
import { Coaade, type ChatCompletion, type ModelList } from '../src/index';
import { CREATED, TEST_KEY, USAGE, useMockAPI } from './mock-api';

const api = useMockAPI();
const client = () => new Coaade({ apiKey: TEST_KEY, baseURL: api.baseURL });

describe('chat.completions.create', () => {
  it('returns the completion', async () => {
    const completion: ChatCompletion = await client().chat.completions.create({
      model: 'coaade-mind-1',
      messages: [
        { role: 'system', content: 'You are a helpful assistant.' },
        { role: 'user', content: 'Hello' },
      ],
    });
    expect(completion.object).toBe('chat.completion');
    expect(completion.model).toBe('coaade-mind-1');
    expect(completion.choices[0]!.message).toEqual({ role: 'assistant', content: 'You said: Hello' });
    expect(completion.choices[0]!.finish_reason).toBe('stop');
    expect(completion.usage).toEqual(USAGE);
  });

  it('sends the parameters as given', async () => {
    await client().chat.completions.create({
      model: 'coaade-code-2',
      messages: [
        { role: 'developer', content: 'Be brief.' },
        { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
      ],
      temperature: 0.2,
      max_tokens: 100,
      max_completion_tokens: 50,
      reasoning_effort: 'high',
    });
    const sent = api.requests[0]!;
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('/v1/chat/completions');
    expect(sent.headers.accept).toBe('application/json');
    expect(sent.body).toEqual({
      model: 'coaade-code-2',
      messages: [
        { role: 'developer', content: 'Be brief.' },
        { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
      ],
      temperature: 0.2,
      max_tokens: 100,
      max_completion_tokens: 50,
      reasoning_effort: 'high',
    });
  });

  it('sends just the model and messages when nothing else is given', async () => {
    await client().chat.completions.create({ model: 'coaade-mind-1', messages: [{ role: 'user', content: 'Hi' }], temperature: undefined });
    expect(api.requests[0]!.body).toEqual({ model: 'coaade-mind-1', messages: [{ role: 'user', content: 'Hi' }] });
  });
});

describe('models.list', () => {
  it('lists the models', async () => {
    const models: ModelList = await client().models.list();
    expect(models.object).toBe('list');
    expect(models.data[0]).toEqual({ id: 'coaade-mind-1', object: 'model', created: CREATED, owned_by: 'coaade' });
    expect(api.requests[0]!.method).toBe('GET');
    expect(api.requests[0]!.path).toBe('/v1/models');
    expect(api.requests[0]!.body).toBeUndefined();
  });
});
