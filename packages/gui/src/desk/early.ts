import { ERROR_CODES, isTimeout, ProtocolError } from '@rucher/protocol';

// What a gesture shows before the server has confirmed it, laid over what was read.
export type Effect =
  | { type: 'leaves' }
  | { type: 'value'; value: unknown }
  | { type: 'works'; text: string };

export interface Early {
  effect?: Effect;
  // The outcome is unknown until the state is read again.
  checking?: true;
  refused?: string;
  // What the refusal was about, for it to go once that changed.
  about?: unknown;
}

export type SessionChange = 'pin' | 'name' | 'done' | 'hide';

export function sessionSubject(session: string, change: SessionChange): string {
  return `session/${session}/${change}`;
}

// By subject.
export type EarlyState = Record<string, Early>;

// The parts of the state a read renews.
export type Source = 'state' | 'sessions';

export type Sent<T> =
  | { lost: true; reason?: string }
  | { lost: false; result: T; confirmed: Promise<void> };

export interface EarlyOptions {
  state: EarlyState;
  online: () => boolean;
  // Asks for every source to be read again.
  read: () => void;
}

export const CHECKING = 'Checking…';
export const NOT_CONNECTED = 'Not connected to a Rucher server';
export const LOST_ERROR = 'Connection lost: answer again';
export const LOST_WORKS_ERROR = 'Connection lost: it may still be under way';
export const LOST = {
  pin: 'Connection lost: not pinned',
  unpin: 'Connection lost: not unpinned',
  rename: 'Connection lost: not renamed',
  done: 'Connection lost: not marked done',
  hide: 'Connection lost: not hidden',
  job: 'Connection lost: the job is not marked done',
  step: 'Connection lost: the step change was not saved',
  setting: 'Connection lost: not saved',
  withdraw: 'Connection lost: not removed',
  discuss: 'Connection lost: the discussion did not open',
};
const RETRY_MS = 2_000;

// Work the server carries out may still be running: asking again would start it twice.
export const lostReason = (effect: Effect): string =>
  effect.type === 'works' ? LOST_WORKS_ERROR : LOST_ERROR;

export const unanswered = (error: unknown): boolean =>
  isTimeout(error) ||
  (error instanceof ProtocolError && error.code === ERROR_CODES.SERVER_UNAVAILABLE);

export type Answer<T> = { result: T; refusal?: never } | { refusal: Error; result?: never };

// For a mark that stays until the read whatever the answer, a refusal included.
export async function answered<T>(request: () => Promise<T>): Promise<Answer<T>> {
  try {
    return { result: await request() };
  } catch (error) {
    if (unanswered(error)) throw error;
    return { refusal: error as Error };
  }
}

export function createEarly({ state, online, read }: EarlyOptions) {
  let clock = 0;
  // When the last finished read of each source started.
  const done: Record<Source, number> = { state: 0, sessions: 0 };
  const waiting = new Set<{ mark: number; resolve: () => void; check: () => void }>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  const latest = new Map<string, number>();
  const queues = new Map<string, Promise<unknown>>();

  function readAgain(check: () => void = () => {}): Promise<void> {
    const mark = ++clock;
    const after = new Promise<void>((resolve) => waiting.add({ mark, resolve, check }));
    read();
    return after;
  }

  function readLater(): void {
    retry ??= setTimeout(() => {
      retry = undefined;
      if (waiting.size === 0) return;
      if (online()) read();
      else readLater();
    }, RETRY_MS);
  }

  // Nothing else may ask for another read.
  function failed(started: number): void {
    for (const one of waiting) if (one.mark < started) one.check();
    if (waiting.size > 0) readLater();
  }

  // Shows the effect at once; the requests of one subject go one after the other. It throws when
  // the server refuses.
  async function send<T>(
    subject: string,
    effect: Effect,
    request: () => Promise<T>,
    about?: unknown,
    // Why a subject whose reply was lost is back, once read again.
    why?: () => string | undefined,
  ): Promise<Sent<T>> {
    const token = ++clock;
    latest.set(subject, token);
    state[subject] = { effect };
    const before = queues.get(subject);
    const turn = before ? before.then(request) : request();
    const settled = turn.catch(() => undefined);
    queues.set(subject, settled);
    void settled.then(() => {
      if (queues.get(subject) === settled) queues.delete(subject);
    });
    const drop = (): void => {
      if (latest.get(subject) === token) delete state[subject];
    };
    try {
      const result = await turn;
      // An item that left stays gone: the server has answered for it.
      const check = (): void => {
        if (effect.type !== 'works' || latest.get(subject) !== token) return;
        state[subject] = { effect, checking: true };
      };
      return { lost: false, result, confirmed: readAgain(check).then(drop) };
    } catch (error) {
      if (!unanswered(error)) {
        if (latest.get(subject) === token) {
          state[subject] = { refused: (error as Error).message, about };
        }
        throw error;
      }
      if (latest.get(subject) === token) state[subject] = { effect, checking: true };
      await readAgain();
      const reason = latest.get(subject) === token ? why?.() : undefined;
      // In one step, so that a view never sees the subject back without its reason.
      if (reason === undefined) {
        drop();
        return { lost: true };
      }
      refuse(subject, reason, about);
      return { lost: true, reason };
    }
  }

  // Says on the subject why it is back.
  function refuse(subject: string, reason: string, about?: unknown): void {
    state[subject] = { refused: reason, about };
  }

  return {
    state,
    online,
    // Called as a read starts; the returned function once it ends, `whole` when all it reads is in place.
    reading(source: Source): (whole?: boolean) => void {
      const started = ++clock;
      return (whole = true) => {
        if (!whole) return failed(started);
        done[source] = Math.max(done[source], started);
        for (const one of waiting) {
          if (Math.min(done.state, done.sessions) < one.mark) continue;
          waiting.delete(one);
          one.resolve();
        }
      };
    },
    // The connection dropped: what was answered and not read again is unsure.
    lost(): void {
      for (const one of waiting) one.check();
    },
    send,
    // A gesture whose reply is lost, and whose subject is still `there` once read again, throws why.
    async sendOrSay<T>(
      subject: string,
      effect: Effect,
      request: () => Promise<T>,
      there: () => boolean,
      about?: unknown,
      reason = lostReason(effect),
    ): Promise<Sent<T>> {
      const sent = await send(subject, effect, request, about, () =>
        there() ? reason : undefined,
      );
      if (sent.lost && sent.reason !== undefined) throw new Error(sent.reason);
      return sent;
    },
    refuse,
    // Forgets why the subject came back.
    clear(subject: string): void {
      if (state[subject]?.refused !== undefined) delete state[subject];
    },
  };
}

export type EarlyEffects = ReturnType<typeof createEarly>;

// What a pending value effect shows, undefined when none does.
export function earlyValue(state: EarlyState | undefined, subject: string): unknown {
  const effect = state?.[subject]?.effect;
  return effect?.type === 'value' ? effect.value : undefined;
}

// Whether the subject is not to be drawn in its list.
export function hasLeft(state: EarlyState | undefined, subject: string): boolean {
  const early = state?.[subject];
  return early?.effect?.type === 'leaves' && !early.checking;
}

// The words a subject still drawn says, if any.
export function earlyWords(early: Early | undefined): string | null {
  if (!early) return null;
  if (early.checking) return CHECKING;
  if (early.effect?.type === 'works') return early.effect.text;
  return early.refused ?? null;
}

// What is said of a gesture on its way; a refusal is told elsewhere.
export function worksWords(early: Early | undefined): string | null {
  return early?.effect ? earlyWords(early) : null;
}
