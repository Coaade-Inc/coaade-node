import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Coaade, { AuthenticationError, CoaadeError, VERSION } from '../src/index';
import { TEST_KEY, useMockAPI } from './mock-api';

const api = useMockAPI();
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('configuration', () => {
  it('reads the key and base URL from the environment', async () => {
    vi.stubEnv('COAADE_API_KEY', TEST_KEY);
    vi.stubEnv('COAADE_BASE_URL', api.baseURL);
    const models = await new Coaade().models.list();
    expect(models.data.map((m) => m.id)).toEqual(['coaade-mind-1', 'coaade-code-2']);
    expect(api.requests[0]!.headers.authorization).toBe(`Bearer ${TEST_KEY}`);
  });

  it('defaults to the Coaade API', () => {
    vi.stubEnv('COAADE_BASE_URL', '');
    const client = new Coaade({ apiKey: 'coaade_sk_example' });
    expect(client.baseURL).toBe('https://api.coaade.com/v1');
    expect(client.maxRetries).toBe(2);
    expect(client.timeout).toBe(60_000);
  });

  it('needs a key', () => {
    vi.stubEnv('COAADE_API_KEY', '');
    expect(() => new Coaade()).toThrow(CoaadeError);
    expect(() => new Coaade()).toThrow(/COAADE_API_KEY/);
  });

  it('sends its user agent and custom headers', async () => {
    const client = new Coaade({ apiKey: TEST_KEY, baseURL: `${api.baseURL}/`, defaultHeaders: { 'X-Team': 'search' } });
    await client.chat.completions.create({ model: 'coaade-mind-1', messages: [{ role: 'user', content: 'Hi' }] });
    const sent = api.requests[0]!;
    expect(sent.path).toBe('/v1/chat/completions');
    expect(sent.headers['user-agent']).toBe(`coaade-node/${pkg.version}`);
    expect(VERSION).toBe(pkg.version);
    expect(sent.headers['x-team']).toBe('search');
    expect(sent.headers['content-type']).toBe('application/json');
  });

  it('never shows the key', async () => {
    const secret = 'coaade_sk_live_do_not_print_me';
    const client = new Coaade({ apiKey: secret, baseURL: api.baseURL, maxRetries: 0 });
    const error = await client.models.list().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(inspect(client, { depth: 10, showHidden: true })).not.toContain(secret);
    expect(JSON.stringify(client)).not.toContain(secret);
    expect(inspect(error, { depth: 10 })).not.toContain(secret);
    expect(String(error)).toBe('AuthenticationError: Invalid API key.');
  });
});
