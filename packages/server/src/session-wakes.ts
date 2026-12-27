export const WAKE_DELAY_MS = 3000;

interface Waiting {
  lines: Set<number>;
  timer?: NodeJS.Timeout | undefined;
}

/** The agent ends a session has not been woken for: in memory, so a restart wakes nobody. */
export class SessionWakes {
  private readonly waiting = new Map<string, Waiting>();
  // By session then agent: ends whose agent was at work again when the wake was due.
  private readonly deferred = new Map<string, Map<number, number[]>>();
  private stopping = false;

  constructor(
    private readonly delayMs: number,
    private readonly wake: (session: string) => void,
  ) {}

  // Ends arriving while the first one waits go with it.
  add(session: string, line: number): void {
    if (this.stopping) return;
    const known = this.waiting.get(session);
    if (known) {
      known.lines.add(line);
      return;
    }
    const waiting: Waiting = { lines: new Set([line]) };
    waiting.timer = setTimeout(() => {
      waiting.timer = undefined;
      this.wake(session);
    }, this.delayMs);
    waiting.timer.unref();
    this.waiting.set(session, waiting);
  }

  /** The lines to wake for now; none while the delay runs. */
  due(session: string): ReadonlySet<number> | undefined {
    const waiting = this.waiting.get(session);
    return waiting && !waiting.timer ? waiting.lines : undefined;
  }

  /** Keeps an end owed until its agent stops. */
  defer(session: string, agent: number, line: number): void {
    const agents = this.deferred.get(session) ?? new Map<number, number[]>();
    this.deferred.set(session, agents.set(agent, [...(agents.get(agent) ?? []), line]));
  }

  stopped(session: string, agent: number): void {
    const lines = this.deferred.get(session)?.get(agent);
    this.deferred.get(session)?.delete(agent);
    for (const line of lines ?? []) this.add(session, line);
  }

  // The wake that was due is settled: what it deferred stays owed.
  settle(session: string): void {
    clearTimeout(this.waiting.get(session)?.timer);
    this.waiting.delete(session);
  }

  /** Nothing is woken from now on. */
  stop(): void {
    this.stopping = true;
    for (const session of this.waiting.keys()) this.settle(session);
    this.deferred.clear();
  }

  forget(session: string): void {
    this.settle(session);
    this.deferred.delete(session);
  }
}
