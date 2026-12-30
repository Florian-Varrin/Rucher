// Run by the worker process: no runtime import of a workspace package.
import type { Failure } from './ipc.ts';

// An SDK message may quote the account; neither its email nor a key goes further.
export function redact(message: string): string {
  return message
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/\b(crsr|key|sk)[_-][\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<key>');
}

// Takes a thrown SDK error, or the error of a run's result.
export function failureOf(error: unknown): Failure {
  const given = (error ?? {}) as {
    message?: unknown;
    code?: unknown;
    status?: unknown;
    rateLimit?: { reset?: number };
    constructor?: { name?: string };
  };
  const name = given.constructor?.name;
  const message = redact(typeof given.message === 'string' ? given.message : String(error));
  const code = typeof given.code === 'string' ? given.code : '';
  const said = `${code} ${message}`;
  if (
    name === 'AuthenticationError' ||
    given.status === 401 ||
    /unauthenticated|invalid user api key|not logged in/i.test(said)
  ) {
    return { kind: 'auth', message };
  }
  if (
    name === 'RateLimitError' ||
    given.status === 429 ||
    /rate.?limit|usage.?limit|resource.?exhausted/i.test(said)
  ) {
    const reset = given.rateLimit?.reset;
    return {
      kind: 'rate-limit',
      message,
      ...(reset ? { until: new Date(reset * 1000).toISOString() } : {}),
    };
  }
  return { kind: 'other', message };
}
