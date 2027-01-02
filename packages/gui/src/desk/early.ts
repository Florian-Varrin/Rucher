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
}

// By subject.
export type EarlyState = Record<string, Early>;

// The parts of the state a read renews.
export type Source = 'state' | 'sessions';

export type Sent<T> = { lost: true } | { lost: false; result: T; confirmed: Promise<void> };

export interface EarlyOptions {
  state: EarlyState;
  online: () => boolean;
  // Asks for every source to be read again.
  read: () => void;
}

const unanswered = (error: unknown): boolean =>
  isTimeout(error) ||
  (error instanceof ProtocolError && error.code === ERROR_CODES.SERVER_UNAVAILABLE);

export function createEarly({ state, online, read }: EarlyOptions) {
  let clock = 0;
  // When the last finished read of each source started.
  const done: Record<Source, number> = { state: 0, sessions: 0 };
  const waiting = new Set<{ mark: number; resolve: () => void }>();
  const latest = new Map<string, number>();
  const queues = new Map<string, Promise<unknown>>();

  function readAgain(): Promise<void> {
    const mark = ++clock;
    const after = new Promise<void>((resolve) => waiting.add({ mark, resolve }));
    read();
    return after;
  }

  return {
    state,
    online,
    // Called as a read starts; the returned function once what it read is in place.
    reading(source: Source): () => void {
      const started = ++clock;
      return () => {
        done[source] = Math.max(done[source], started);
        for (const one of waiting) {
          if (Math.min(done.state, done.sessions) < one.mark) continue;
          waiting.delete(one);
          one.resolve();
        }
      };
    },
    // Shows the effect at once; the requests of one subject go one after the other. It throws when
    // the server refuses.
    async send<T>(subject: string, effect: Effect, request: () => Promise<T>): Promise<Sent<T>> {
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
        return { lost: false, result, confirmed: readAgain().then(drop) };
      } catch (error) {
        if (!unanswered(error)) {
          if (latest.get(subject) === token) {
            state[subject] = { refused: (error as Error).message };
          }
          throw error;
        }
        if (latest.get(subject) === token) state[subject] = { effect, checking: true };
        await readAgain();
        drop();
        return { lost: true };
      }
    },
    // Says on the subject why it is back.
    refuse(subject: string, reason: string): void {
      state[subject] = { refused: reason };
    },
    // Forgets why the subject came back.
    clear(subject: string): void {
      if (state[subject]?.refused !== undefined) delete state[subject];
    },
  };
}

export type EarlyEffects = ReturnType<typeof createEarly>;

// Whether the subject is not to be drawn in its list.
export function hasLeft(state: EarlyState | undefined, subject: string): boolean {
  const early = state?.[subject];
  return early?.effect?.type === 'leaves' && !early.checking;
}

// The words a subject still drawn says, if any.
export function earlyWords(early: Early | undefined): string | null {
  if (!early) return null;
  if (early.checking) return 'Checking…';
  if (early.effect?.type === 'works') return early.effect.text;
  return early.refused ?? null;
}
