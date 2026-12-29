import {
  blockingLimit,
  type Carnet,
  type CarnetStore,
  coversModel,
  harnessName,
  holdGone,
  holdHarness,
  limitCause,
  limitTitle,
  runsHarness,
  stillHeld,
  type TokenHold,
  type TokenLimit,
} from '@rucher/core';
import type { RunnerEvent } from '@rucher/protocol';

// The longest a try may show nothing before the next one goes: a first reply takes seconds, and
// this leaves room for a long conversation to resume and for the harness's own retries.
const TRY_MS = 5 * 60_000;

export interface TokenLimitsOptions {
  store: CarnetStore;
  harness: string;
  // Told once per limit.
  notify: (session: string, title: string, body: string) => void;
  changed: () => void;
  // Read before the user is asked, and after a restart.
  readModels: () => void;
  log: (line: string) => void;
}

// `later`: not now, ask again. `gone`: nothing is held there any more.
export type Started = 'started' | 'later' | 'gone';

/** How what a limit holds goes on; a subject is `agent:<id>` or `session:<id>`. */
export interface LimitHands {
  // `trial`: before anything shows the tokens are back.
  start: (subject: string, trial: boolean) => Started;
  // Whether one started still waits for its turn to start.
  queued: (subject: string) => boolean;
  running: (subject: string) => boolean;
  // `no`: nothing is set to take its place, or it already did.
  substitute: (subject: string, limit: TokenLimit) => 'replacing' | 'no';
  // Whether it is to be replaced, or is being.
  replaceable: (subject: string, limit: TokenLimit) => boolean;
  // A limit is over: what waited only for it may go, in any session.
  over: () => void;
}

/** The limits of the harnesses the server runs, kept in Carnet: they are the account's, not a session's. */
export class TokenLimits {
  // What each limit waited for has started, to see whether it is over.
  private readonly tried = new Map<number, { subject: string; at: number }>();
  // What failed to start: kept and tried again, without keeping a limit up by itself.
  private readonly failed = new Set<string>();

  constructor(
    private readonly options: TokenLimitsOptions,
    private readonly hands: LimitHands,
  ) {
    if (this.mine().length > 0) options.readModels();
  }

  private get carnet(): Carnet {
    return this.options.store.workspace(null);
  }

  private mine(): TokenLimit[] {
    return this.carnet.tokenLimits.list().filter((one) => runsHarness(one.harness));
  }

  blocking(
    model: string | null | undefined,
    besides?: number,
    harness: string = this.options.harness,
  ): TokenLimit | undefined {
    const limits = this.mine().filter((limit) => limit.id !== besides);
    return blockingLimit(limits, harness, model, this.carnet.now());
  }

  covers(limit: TokenLimit, model: string | null | undefined): boolean {
    return coversModel(limit, model);
  }

  cause(limit: TokenLimit): string {
    return limitCause(limit, this.carnet.now());
  }

  /** A turn of `session` failed for it; `cut` when it was the session's own. */
  report(
    session: string,
    event: Extract<RunnerEvent, { type: 'out-of-tokens' }>,
    cut = false,
    harness: string = this.options.harness,
  ): TokenLimit {
    const { carnet } = this;
    const models = event.models ?? [];
    const key = [...models].toSorted().join();
    const known = this.mine().find(
      (limit) => limit.harness === harness && limit.models.join() === key,
    );
    const ahead = (time: string | null | undefined) =>
      time && Date.parse(time) > Date.parse(this.now()) ? time : null;
    const passed = !!known?.until && !ahead(known.until);
    // Lifted, or answered with Do nothing and past its time, it is over: this is another one.
    const another = !known || known.lifted || (known.choice === 'nothing' && passed);
    let anew = another;
    let until = event.until ?? null;
    let kept: Parameters<Carnet['tokenLimits']['put']>[1];
    const waiting = known?.choice === 'wait' || (known?.choice === 'substitute' && !!known.until);
    if (!another && waiting) {
      until = ahead(event.until) ?? ahead(known.until);
      // With no time left to wait for, the choice is the user's again.
      anew = until === null;
      kept = { ...known, since: this.now(), choice: anew ? null : known.choice };
    } else if (!another) {
      until ??= passed ? null : known.until;
      kept = { ...known, since: passed ? this.now() : known.since };
    }
    const limit = carnet.tokenLimits.put({ harness, models, until }, kept);
    this.tried.delete(limit.id);
    carnet.tokenLimits.addSession(limit.id, session);
    this.options.readModels();
    if (cut) {
      // It ran since what held it before, a Do nothing included.
      this.release(`session:${session}`);
      this.hold(`session:${session}`, session, limit);
    }
    if (anew) {
      this.options.log(`${harness} ${this.cause(limit)}`);
      this.options.notify(session, limitTitle(harnessName(harness), models), this.cause(limit));
    }
    this.options.changed();
    return limit;
  }

  joined(limit: TokenLimit, session: string): void {
    this.carnet.tokenLimits.addSession(limit.id, session);
  }

  hold(subject: string, session: string, limit: TokenLimit): void {
    this.carnet.tokenLimits.hold({ subject, session, limit: limit.id });
  }

  /** It went on, or nothing is left of it to go on with. */
  release(subject: string): void {
    this.failed.delete(subject);
    if (this.holdOf(subject)) this.carnet.tokenLimits.release(subject);
  }

  /** The user stopped it: it stays paused until a person starts it, whatever its limit becomes. */
  leave(subject: string, session: string): void {
    // One no limit held yet: a later one must not take it over.
    if (!this.holdOf(subject)) this.carnet.tokenLimits.hold({ subject, session, limit: 0 });
    this.carnet.tokenLimits.leave(subject);
    this.options.changed();
  }

  /** The user closed the session, or took it to a terminal: no limit opens it again. */
  closed(session: string): void {
    if (this.carnet.tokenLimits.holds().length === 0) return;
    this.carnet.tokenLimits.closeSession(session);
    this.options.changed();
  }

  reopened(session: string): void {
    if (this.carnet.tokenLimits.holds().some(({ closed }) => closed)) {
      this.carnet.tokenLimits.reopenSession(session);
    }
  }

  isHeld(subject: string): boolean {
    return !!this.holdOf(subject);
  }

  isClosed(subject: string): boolean {
    return this.holdOf(subject)?.closed === true;
  }

  /** Whether the user left it with Do nothing for another limit than this one. */
  leftAlone(subject: string, limit: TokenLimit): boolean {
    const hold = this.holdOf(subject);
    return hold?.choice === 'nothing' && hold.limit !== limit.id;
  }

  private holdOf(subject: string): TokenHold | undefined {
    return this.carnet.tokenLimits.holds().find((hold) => hold.subject === subject);
  }

  private held(limit: TokenLimit): boolean {
    const { carnet } = this;
    return carnet.tokenLimits
      .holds()
      .some((hold) => hold.limit === limit.id && stillHeld(carnet, hold));
  }

  // What the server may still start by itself.
  private startable(limit: TokenLimit): boolean {
    const { carnet } = this;
    return this.waited().some(
      (hold) =>
        hold.limit === limit.id && !this.failed.has(hold.subject) && stillHeld(carnet, hold),
    );
  }

  /** Whether the user waits for something still held. */
  get awaited(): boolean {
    return [...this.waited(), ...this.chosen('substitute')].some(
      (hold) => !this.failed.has(hold.subject),
    );
  }

  /**
   * Goes on with what the user waits for: one try once its time has come, the next one if it shows
   * nothing, and the rest once one works.
   */
  due(): void {
    const { carnet } = this;
    for (const hold of carnet.tokenLimits.holds()) {
      this.guarded(hold.subject, () => {
        if (!holdGone(carnet, hold)) return;
        this.release(hold.subject);
        this.options.changed();
      });
    }
    for (const limit of this.mine()) {
      this.guarded(`limit ${limit.id}`, () => {
        if (limit.lifted && (limit.choice !== null || !this.held(limit))) {
          carnet.tokenLimits.drop(limit.id);
          this.tried.delete(limit.id);
          this.hands.over();
        }
      });
    }
    const standing = new Map(
      this.mine()
        .filter((limit) => !limit.lifted)
        .map((limit) => [limit.id, limit]),
    );
    for (const hold of this.chosen('substitute')) {
      const limit = standing.get(hold.limit);
      if (limit) this.guarded(hold.subject, () => this.hands.substitute(hold.subject, limit));
    }
    for (const hold of this.waited()) {
      if (!standing.has(hold.limit)) this.start(hold.subject, false);
    }
    for (const limit of this.mine()) {
      this.guarded(`limit ${limit.id}`, () => this.tryOne(limit));
    }
  }

  // One that fails stops neither the others nor the server.
  private guarded(what: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.options.log(`${what} not resumed: ${(error as Error).message}`);
    }
  }

  // Those of this server's harnesses: another's stay held.
  private chosen(choice: string): TokenHold[] {
    const { carnet } = this;
    return carnet.tokenLimits
      .holds()
      .filter(
        (hold) => hold.choice === choice && !hold.closed && runsHarness(holdHarness(carnet, hold)),
      );
  }

  // Sessions go before agents. Under Substitute, what nothing can replace waits too.
  private waited(): TokenHold[] {
    const isSession = ({ subject }: TokenHold) => Number(subject.startsWith('session:'));
    const limits = this.mine();
    const left = this.chosen('substitute').filter((hold) => {
      const limit = limits.find((one) => one.id === hold.limit);
      return !limit || limit.lifted || !this.hands.replaceable(hold.subject, limit);
    });
    return [...this.chosen('wait'), ...left].toSorted(
      (one, other) => isSession(other) - isSession(one),
    );
  }

  private start(subject: string, trial: boolean): Started {
    try {
      const started = this.hands.start(subject, trial);
      this.failed.delete(subject);
      if (started === 'gone') this.release(subject);
      return started;
    } catch (error) {
      // Said once: it is asked again at every tick.
      if (!this.failed.has(subject)) {
        this.options.log(`${subject} not resumed: ${(error as Error).message}`);
      }
      this.failed.add(subject);
      return 'later';
    }
  }

  private tryOne(limit: TokenLimit): void {
    const now = Date.parse(this.now());
    if ((limit.choice !== 'wait' && limit.choice !== 'substitute') || limit.lifted) return;
    // With no time, Substitute waits for nothing.
    if (limit.until === null && limit.choice === 'substitute') return;
    if (limit.until !== null && Date.parse(limit.until) > now) return;
    const trial = this.tried.get(limit.id);
    if (trial) {
      if (this.hands.queued(trial.subject)) return void (trial.at = now);
      if (this.hands.running(trial.subject) && now - trial.at < TRY_MS) return;
      this.tried.delete(limit.id);
      // Closed meanwhile, it keeps its place.
      if (!this.isClosed(trial.subject)) this.release(trial.subject);
    }
    const next = this.waited().find(
      (hold) => hold.limit === limit.id && this.start(hold.subject, true) === 'started',
    );
    if (next) this.tried.set(limit.id, { subject: next.subject, at: now });
    // Nothing left to try with: the next refusal is another limit.
    else if (!this.startable(limit)) this.carnet.tokenLimits.lift(limit.id);
    else return;
    this.options.changed();
  }

  private unanswered(limit: TokenLimit): boolean {
    return limit.choice === null && this.held(limit);
  }

  /** The instant, to compare with the start of a limit. */
  now(): string {
    return this.carnet.now().toISOString();
  }

  /**
   * The model did something after reading a message at `read`: the tokens it needed are back. An
   * unanswered limit stays while something is held for it.
   */
  answered(
    model: string | null | undefined,
    read: string | undefined,
    by: string,
    harness: string = this.options.harness,
  ): void {
    if (read === undefined) return;
    this.release(by);
    const { carnet } = this;
    for (const limit of this.mine()) {
      if (limit.harness !== harness || limit.lifted || limit.since >= read) continue;
      if (!coversModel(limit, model) && this.tried.get(limit.id)?.subject !== by) continue;
      if (limit.choice === 'wait' || limit.choice === 'substitute' || this.unanswered(limit)) {
        carnet.tokenLimits.lift(limit.id);
      } else {
        carnet.tokenLimits.drop(limit.id);
        this.hands.over();
      }
      this.tried.delete(limit.id);
      this.options.log(`${limit.harness} has tokens again`);
      this.options.changed();
    }
  }
}
