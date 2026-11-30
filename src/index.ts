export { Coaade, Coaade as default, DEFAULT_BASE_URL, DEFAULT_MAX_RETRIES, DEFAULT_TIMEOUT } from './client';
export type { ClientOptions } from './client';
export {
  APIConnectionError,
  APIError,
  APIStatusError,
  APITimeoutError,
  AuthenticationError,
  BadRequestError,
  CoaadeError,
  InternalServerError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
} from './errors';
export { Chat, Completions, Models } from './resources';
export { Stream } from './streaming';
export type * from './types';
export { VERSION } from './version';
