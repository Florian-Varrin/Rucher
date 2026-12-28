import type { AgentFeed, Change, CarnetStore, FeedOutput, Turn } from '@rucher/core';
import type { EventName, EventPayload } from '@rucher/protocol';
import { actionLines } from './action-lines.ts';
import { jobLines } from './job-lines.ts';

export type Notify = <E extends EventName>(event: E, payload: EventPayload<E>) => void;

// Carnet writes come from many processes (agents' MCP calls, hooks, the CLI), so the feed is
// polled rather than pushed.
export class Relay {
  private seq: number;
  private readonly turns = new Map<string, Turn | null>();
  private readonly actions = new Map<string, string>();

  constructor(
    private readonly store: CarnetStore,
    private readonly feed: AgentFeed,
  ) {
    this.seq = store.lastSeq();
  }

  get position(): number {
    return this.seq;
  }

  // Whether changes after `since` were purged, so a reader there cannot catch up from the feed.
  missed(since: number): boolean {
    if (since >= this.seq) return false;
    const oldest = this.store.oldestSeq();
    return oldest === null || oldest > since + 1;
  }

  backlog(since: number): Change[] {
    const changes: Change[] = [];
    let cursor = since;
    while (cursor < this.seq) {
      const page = this.store.changesSince(cursor).filter((change) => change.seq <= this.seq);
      if (page.length === 0) break;
      changes.push(...page);
      cursor = page.at(-1)!.seq;
    }
    return changes;
  }

  poll(notify: Notify): number {
    const moved: Change[] = [];
    while (this.store.lastSeq() > this.seq) {
      const page = this.store.changesSince(this.seq);
      if (page.length === 0) break;
      this.seq = page.at(-1)!.seq;
      notify('changes', { changes: page });
      for (const change of page) this.derive(change, notify);
      moved.push(...page);
    }
    this.tell(moved, notify);
    this.tellActions(moved, notify);
    return this.seq;
  }

  // An agent that stops short corrects its action line with no gesture to tell it.
  private tellActions(page: readonly Change[], notify: Notify): void {
    const sessions = page.flatMap((change) =>
      change.entity === 'agent' && change.session ? [change.session] : [],
    );
    // One session must stop neither the others nor the request that polls.
    for (const session of new Set(sessions)) {
      try {
        const lines = actionLines(this.store.forSession(session), session);
        if (lines.length === 0) continue;
        const told = JSON.stringify(lines);
        if (this.actions.get(session) === told) continue;
        this.actions.set(session, told);
        notify('actions.changed', { session, lines });
      } catch (error) {
        console.error(`action lines of ${session} not told: ${(error as Error).message}`);
      }
    }
  }

  // The agents' log and what the supervisor must be called to, as this batch moved them.
  private tell(page: readonly Change[], notify: Notify): void {
    this.publish(this.feed.observe(page), notify);
  }

  reread(session: string, workspace: string, notify: Notify): void {
    this.publish(this.feed.reread(session, workspace), notify);
  }

  // The agents' log of a session as it stands now, without waiting for it to be quiet.
  settle(session: string, notify: Notify): void {
    this.poll(notify);
    this.publish(this.feed.flush(session), notify);
  }

  settleAll(notify: Notify): void {
    this.poll(notify);
    this.publish(this.feed.flushAll(), notify);
  }

  private publish({ lines, attention }: FeedOutput, notify: Notify): void {
    for (const session of new Set(lines.map((line) => line.session))) {
      const moved = new Set(lines.map((line) => line.id));
      const jobs = lines.flatMap((line) => (line.session === session ? (line.job ?? []) : []));
      for (const line of jobLines(this.store.forSession(session), session, new Set(jobs))) {
        if (!line.events.some((event) => moved.has(event.id))) continue;
        notify('job.changed', { session, line });
      }
    }
    for (const item of attention) notify('attention', item);
  }

  private derive(change: Change, notify: Notify): void {
    if (!change.session) return;
    if (change.entity === 'session') {
      notify('session.changed', { session: change.session, change });
      const turn = this.store.turn(change.session);
      if (this.turns.get(change.session) !== turn) {
        this.turns.set(change.session, turn);
        notify('turn.changed', { session: change.session, turn });
      }
    } else if (change.entity === 'job' && change.op === 'update') {
      // A renamed job's line in the thread has no new agent line to bring it.
      const carnet = this.store.forSession(change.session);
      const lines = jobLines(carnet, change.session, new Set([Number(change.id)]));
      const line = lines.find((entry) => entry.job === Number(change.id));
      if (line) notify('job.changed', { session: change.session, line });
    } else if (change.entity === 'event' && change.op === 'insert') {
      notify('journal.appended', { session: change.session, change });
    }
  }
}
