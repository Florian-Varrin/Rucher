import type { Session } from '@rucher/carnet';
import type { AttentionReason, PendingEntry, PendingItem } from '@rucher/protocol';
import { attentionNotice, turnFailedNotice } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { jobLeader, LEAD_STOPPED } from './orchestrator.ts';
import { APPLY_OPTION, type PendingList } from './pending.ts';

export interface Notice {
  session: string;
  agent?: string;
  reason: AttentionReason;
  title: string;
  body: string;
}

// The runner that holds them tells them at once.
const TOLD_AS_ASKED: ReadonlySet<PendingItem['type']> = new Set(['permission', 'session-question']);

// One question, listed in every session it is about.
const SHARED = ['limit:', 'raise:'];

// A blocked apply keeps the id of what its agent handed in.
function keyOf(entry: PendingEntry, item: PendingItem): string {
  const blocked = item.options.some(({ id }) => id.startsWith(APPLY_OPTION));
  return item.type === 'apply' && blocked ? `${entry.id}!` : entry.id;
}

function waitingOn(list: PendingList): Map<string, PendingItem> {
  const items = new Map(list.items.map((item) => [item.id, item]));
  return new Map(
    list.entries.map((entry) => {
      const item = items.get(entry.items[0]!)!;
      return [keyOf(entry, item), item];
    }),
  );
}

// An orchestrator stops by hand on the user's gesture or word only: nothing to call them for.
function stoppedByUser(carnet: Carnet, session: string, item: PendingItem): boolean {
  if (!item.id.startsWith('lead:')) return false;
  const lead = jobLeader(carnet, session, Number(item.id.slice('lead:'.length)));
  return lead?.stopped?.cause === LEAD_STOPPED;
}

export function failedTurnNotice(carnet: Carnet, session: string): Notice {
  const name = carnet.sessions.require(session).name ?? session;
  return { session, reason: 'waiting', ...turnFailedNotice(name) };
}

/**
 * The calls for what newly waits on the user in the server's sessions. A session seen for the first
 * time is the baseline, unless it was created since: then everything in it is new.
 */
export class Notices {
  private readonly seen = new Map<string, ReadonlySet<string>>();
  // The items last left to an owner, by session.
  private readonly owned = new Map<string, ReadonlySet<string>>();
  // The sessions whose list was last read as open.
  private readonly open = new Set<string>();
  private readonly startedAt = new Date().toISOString();

  // open: whether the list was read with the session running.
  baseline(session: string, list: PendingList, open: boolean): void {
    this.keep(session, waitingOn(list), list, open);
  }

  newly(carnet: Carnet, session: Session, list: PendingList, open: boolean): Notice[] {
    if (session.interface !== 'rucher') return [];
    const before = this.seen.get(session.id);
    if (!before && session.createdAt < this.startedAt) {
      this.baseline(session.id, list, open);
      return [];
    }
    const now = waitingOn(list);
    const fresh = [...now].filter(
      ([key, item]) =>
        !before?.has(key) &&
        !TOLD_AS_ASKED.has(item.type) &&
        !this.toldElsewhere(key) &&
        !stoppedByUser(carnet, session.id, item) &&
        !this.byClosing(session, item),
    );
    this.keep(session.id, now, list, open);
    if (fresh.length === 0) return [];
    const recalled = new Set(
      carnet.status
        .session(session)
        .waiting.filter((agent) => agent.recalled)
        .map((agent) => agent.name),
    );
    return fresh.map(([, item]) => {
      const reason = item.agent && recalled.has(item.agent) ? 'recalled' : 'waiting';
      return {
        session: session.id,
        ...(item.agent ? { agent: item.agent } : {}),
        reason,
        ...attentionNotice(reason, item.agent ?? item.title),
      };
    });
  }

  // What only closing the session hands the user: nobody failed to settle it.
  private byClosing(session: Session, item: PendingItem): boolean {
    // Listed as soon as the session starts to close, while the server still holds it.
    if (item.id.startsWith('closed:')) return this.open.has(session.id);
    if (session.attachedTo?.kind === 'server' || item.passedUp) return false;
    return !!this.owned.get(session.id)?.has(item.id);
  }

  private keep(
    session: string,
    waiting: Map<string, PendingItem>,
    list: PendingList,
    open: boolean,
  ): void {
    if (open) this.open.add(session);
    else this.open.delete(session);
    this.seen.set(session, new Set(waiting.keys()));
    const left = list.items.filter((item) => item.expected?.who === 'owner');
    this.owned.set(session, new Set(left.map((item) => item.id)));
  }

  private toldElsewhere(key: string): boolean {
    return (
      SHARED.some((prefix) => key.startsWith(prefix)) &&
      [...this.seen.values()].some((keys) => keys.has(key))
    );
  }
}
