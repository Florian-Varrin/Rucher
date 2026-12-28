import {
  blockingLimit,
  type Carnet,
  type CarnetStore,
  coversModel,
  harnessName,
  heldForTokens,
  limitCause,
  limitTitle,
  type TokenLimit,
} from '@rucher/core';
import type { RunnerEvent } from '@rucher/protocol';

export interface TokenLimitsOptions {
  store: CarnetStore;
  harness: string;
  // Told once per limit.
  notify: (session: string, title: string, body: string) => void;
  changed: () => void;
  log: (line: string) => void;
}

/** The limits of the server's harness, kept in Carnet: they are the account's, not a session's. */
export class TokenLimits {
  constructor(private readonly options: TokenLimitsOptions) {}

  private get carnet(): Carnet {
    return this.options.store.workspace(null);
  }

  blocking(model: string | null | undefined): TokenLimit | undefined {
    const { carnet } = this;
    return blockingLimit(carnet.tokenLimits.list(), this.options.harness, model, carnet.now());
  }

  covers(limit: TokenLimit, model: string | null | undefined): boolean {
    return coversModel(limit, model);
  }

  cause(limit: TokenLimit): string {
    return limitCause(limit, this.carnet.now());
  }

  /** A turn of `session` failed for it. */
  report(session: string, event: Extract<RunnerEvent, { type: 'out-of-tokens' }>): TokenLimit {
    const { carnet } = this;
    const { harness } = this.options;
    const models = event.models ?? [];
    const key = [...models].toSorted().join();
    const known = carnet.tokenLimits
      .list()
      .find((limit) => limit.harness === harness && limit.models.join() === key);
    // One that ended is another limit, asked about anew.
    const over =
      !!known &&
      (known.lifted || (!!known.until && Date.parse(known.until) <= Date.parse(this.now())));
    // Still unanswered and shown, its question stays where it is.
    const anew = !known || (over && (known.choice !== null || (known.lifted && !this.held(known))));
    const limit = carnet.tokenLimits.put(
      { harness, models, until: event.until ?? (over ? null : (known?.until ?? null)) },
      anew ? undefined : { ...known!, since: over ? this.now() : known!.since },
    );
    carnet.tokenLimits.addSession(limit.id, session);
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

  /** The instant, to compare with the start of a limit. */
  now(): string {
    return this.carnet.now().toISOString();
  }

  /**
   * A turn that read a message at `read` ended well: the tokens it needed are back. An unanswered
   * limit stays while an agent is held for it.
   */
  answered(model: string | null | undefined, read: string | undefined): void {
    if (read === undefined) return;
    const { carnet } = this;
    for (const limit of carnet.tokenLimits.list()) {
      if (limit.harness !== this.options.harness || limit.since >= read) continue;
      if (!coversModel(limit, model)) continue;
      const asked = limit.choice === null && this.held(limit);
      if (asked && limit.lifted) continue;
      if (asked) carnet.tokenLimits.lift(limit.id);
      else carnet.tokenLimits.drop(limit.id);
      this.options.log(`${limit.harness} has tokens again`);
      this.options.changed();
    }
  }

  private held(limit: TokenLimit): boolean {
    const { agents } = this.carnet;
    return limit.sessions.some((session) => agents.list(session).some(heldForTokens));
  }
}
