import {
  type AgentLine,
  type AgentView,
  type Change,
  type Session,
  type SessionView,
} from '@rucher/carnet';
import { agentLogLines, attentionNotice } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import type { CarnetStore } from './store.ts';
import { listWorkspaces } from './workspace/workspace.ts';

export interface FeedAttention {
  session: string;
  agent: string;
  reason: 'waiting' | 'recalled';
  title: string;
  body: string;
}

export interface FeedOutput {
  lines: AgentLine[];
  attention: FeedAttention[];
}

// What moves an agent's state or what waits on the supervisor; session, journal and reference
// changes do not.
const WATCHED = new Set([
  'agent',
  'table',
  'question',
  'finding',
  'discussion',
  'launch_proposal',
  'passed_up',
]);

export const QUIET_MILLISECONDS = 100;
const MAX_FAILURES = 5;

interface Seen {
  agents: readonly AgentView[];
  waiting: ReadonlySet<string>;
}

function seenOf(view: SessionView): Seen {
  return { agents: view.agents, waiting: new Set(view.waiting.map((agent) => agent.name)) };
}

const NOTHING: Seen = { agents: [], waiting: new Set() };

/**
 * Tells what changed on the agents of the server's sessions: the lines of the main's chat, kept
 * in Carnet, and what the supervisor must be called to. A session seen for the first time is the
 * baseline, unless it was created after the feed started: then everything in it is new.
 */
export class AgentFeed {
  private readonly seen = new Map<string, Seen>();
  private readonly pending = new Map<
    string,
    { workspace: string; at: number; since: string; changedAt: string; failures: number }
  >();
  private readonly startedAt: string;

  constructor(
    private readonly store: CarnetStore,
    private readonly log: (line: string) => void = () => undefined,
  ) {
    this.startedAt = new Date().toISOString();
  }

  // The state the first changes are told against.
  prime(): void {
    for (const { name } of listWorkspaces(this.store.env)) {
      try {
        const carnet = this.store.workspace(name);
        for (const session of carnet.sessions.list({ includeTemp: true })) {
          if (session.interface === 'rucher') this.baseline(carnet, session);
        }
      } catch (error) {
        this.log(`agent feed: workspace ${name} not read: ${(error as Error).message}`);
      }
    }
  }

  // A change is often several writes (a report path, then a status): a session is read once it has
  // been quiet for QUIET_MILLISECONDS, so they come out as one line. Inside a transaction (a
  // snapshot read) nothing is read or written: the sessions stay pending for the next poll.
  observe(changes: readonly Change[], nowMs = Date.now()): FeedOutput {
    for (const change of changes) {
      if (change.session && change.workspace && WATCHED.has(change.entity)) {
        this.pending.set(change.session, {
          workspace: change.workspace,
          at: nowMs,
          since: this.pending.get(change.session)?.since ?? change.at,
          changedAt: change.at,
          failures: 0,
        });
      }
    }
    const output: FeedOutput = { lines: [], attention: [] };
    if (this.store.db.isTransaction) return output;
    for (const [id, pending] of this.pending) {
      if (nowMs - pending.at >= QUIET_MILLISECONDS) this.read(id, output);
    }
    return output;
  }

  /** Reads a session without waiting for it to be quiet. */
  flush(session: string): FeedOutput {
    const output: FeedOutput = { lines: [], attention: [] };
    if (!this.store.db.isTransaction) this.read(session, output);
    return output;
  }

  /** Reads every session still waiting to be quiet. */
  flushAll(): FeedOutput {
    const output: FeedOutput = { lines: [], attention: [] };
    if (this.store.db.isTransaction) return output;
    for (const id of this.pending.keys()) this.read(id, output);
    return output;
  }

  /** Reads a session again though nothing was written, as after a setting changed. */
  reread(session: string, workspace: string): FeedOutput {
    const at = new Date().toISOString();
    this.pending.set(session, { workspace, at: 0, since: at, changedAt: at, failures: 0 });
    return this.flush(session);
  }

  private read(id: string, output: FeedOutput): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    try {
      this.observeSession(this.store.workspace(pending.workspace), id, pending, output);
      this.pending.delete(id);
    } catch (error) {
      if (pending.failures === 0) {
        this.log(`agent feed: session ${id} not read: ${(error as Error).message}`);
      }
      if (++pending.failures >= MAX_FAILURES) this.pending.delete(id);
    }
  }

  private baseline(carnet: Carnet, session: Session): Seen {
    const seen = seenOf(carnet.status.session(session));
    this.seen.set(session.id, seen);
    return seen;
  }

  private observeSession(
    carnet: Carnet,
    id: string,
    { since, changedAt }: { since: string; changedAt: string },
    output: FeedOutput,
  ): void {
    const session = carnet.sessions.get(id);
    if (!session || session.interface !== 'rucher') return;
    const known = this.seen.get(id);
    if (!known && session.createdAt < this.startedAt) {
      this.baseline(carnet, session);
      return;
    }
    const before = known ?? NOTHING;
    const view = carnet.status.session(session);
    const texts = agentLogLines(before.agents, view.agents);
    // A line not kept leaves the baseline where it was: the next read tells it again.
    const lines = texts.length > 0 ? carnet.agentLines.add(id, changedAt, texts) : [];
    this.seen.set(id, seenOf(view));
    carnet.mainContext.link(
      id,
      lines.map((line) => line.id),
      since,
    );
    output.lines.push(...lines);
    for (const agent of view.waiting) {
      if (before.waiting.has(agent.name)) continue;
      const reason = agent.recalled ? 'recalled' : 'waiting';
      output.attention.push({
        session: id,
        agent: agent.name,
        reason,
        ...attentionNotice(reason, agent.name),
      });
    }
  }
}
