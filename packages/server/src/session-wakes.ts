export const WAKE_DELAY_MS = 3000;

/** The delay before a wake, so that what arrives together shares a turn. What is owed is in Carnet. */
export class SessionWakes {
  // A timer while the delay runs, undefined once the wake is due.
  private readonly waiting = new Map<string, NodeJS.Timeout | undefined>();
  private stopping = false;

  constructor(
    private readonly delayMs: number,
    private readonly wake: (session: string) => void,
  ) {}

  add(session: string, delayMs = this.delayMs): void {
    // A due wake that found the session busy is asked again.
    if (this.stopping || this.waiting.get(session)) return;
    const timer = setTimeout(() => {
      this.waiting.set(session, undefined);
      this.wake(session);
    }, delayMs);
    timer.unref();
    this.waiting.set(session, timer);
  }

  due(session: string): boolean {
    return this.waiting.has(session) && !this.waiting.get(session);
  }

  settle(session: string): void {
    clearTimeout(this.waiting.get(session));
    this.waiting.delete(session);
  }

  /** Nothing is woken from now on. */
  stop(): void {
    this.stopping = true;
    for (const session of this.waiting.keys()) this.settle(session);
  }
}
