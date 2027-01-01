// Run by the worker process: no runtime import of a workspace package.
import type { Failure } from './ipc.ts';

// An SDK message may quote the account; neither its email nor a key goes further.
export function redact(message: string): string {
  return message
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/\b(?:(?:crsr|key|sk)[_-]|grok_)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<key>');
}

// Whether the same message can go through later; otherwise it is the message that is refused.
export function passes(failure: Failure): boolean {
  return failure.kind !== 'other' || failure.passing === true;
}

const NETWORK =
  /\b(E(CONN\w+|NOTFOUND|TIMEDOUT|AI_AGAIN|PIPE|NETUNREACH|HOSTUNREACH)|fetch failed|network|socket hang up|unavailable|timed out|timeout|agent_busy)\b/i;

// Takes a thrown SDK error, or the error of a run's result.
export function failureOf(error: unknown): Failure {
  const given = (error ?? {}) as {
    message?: unknown;
    code?: unknown;
    status?: unknown;
    isRetryable?: unknown;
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
  const passing =
    given.isRetryable === true ||
    name === 'NetworkError' ||
    (typeof given.status === 'number' && given.status >= 500) ||
    NETWORK.test(said);
  return { kind: 'other', message, ...(passing ? { passing: true as const } : {}) };
}
