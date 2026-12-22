import type * as z from 'zod/v4';
import type { ChatMessageSchema } from '@rucher/protocol';

// `at` is when the transcript recorded the entry, when it did.
export type HistoryEntry = Omit<z.infer<typeof ChatMessageSchema>, 'at'> & { at?: string };

export interface HistoryPage {
  messages: HistoryEntry[];
  start: number;
  total: number;
  restarted?: true;
}

export interface HistoryReader {
  (
    session: string,
    cwd: string,
    query: { limit: number; afterMax?: number; before?: string; after?: string },
  ): Promise<HistoryPage>;
}

export const HISTORY_MAX = 1000;

export interface HistoryQuery {
  limit: number;
  afterMax?: number;
  before?: string;
  after?: string;
}

/**
 * The span of an agent's transcript one turn of a thread covers: after the entry `startRef`, to
 * `endRef`.
 */
export interface ThreadTurn {
  startRef: string;
  endRef: string | null;
  endedAt: string | null;
}

/**
 * The entries of a thread: those of its turns in the agent's transcript, up to when it settled,
 * paged as the harness pages a whole conversation. A thread with no turn has none.
 */
export async function threadHistory(
  history: HistoryReader,
  harnessRef: string | null,
  cwd: string,
  turns: readonly ThreadTurn[],
  settledAt: string | null,
  query: HistoryQuery,
): Promise<HistoryPage> {
  const empty: HistoryPage = { messages: [], start: 0, total: 0 };
  const first = turns[0]?.startRef;
  if (harnessRef === null || first === undefined) return empty;
  const read = await history(harnessRef, cwd, {
    limit: HISTORY_MAX,
    ...(first === '' ? {} : { afterMax: HISTORY_MAX, after: first }),
  });
  if (read.restarted) return empty;
  const all = read.messages;
  // An entry's position after the one `ref` names; the first turn's start is before every entry.
  const after = (ref: string): number | null => {
    if (ref === '' || ref === first) return 0;
    const index = all.findIndex((entry) => entry.id === ref);
    return index < 0 ? null : index + 1;
  };
  const kept = new Set<number>();
  for (const turn of turns) {
    const from = after(turn.startRef);
    const to = turn.endRef === null ? all.length : after(turn.endRef);
    if (from === null || to === null) continue;
    for (let index = from; index < to; index++) {
      const at = all[index]!.at;
      if (turn.endedAt === null || !at || at <= turn.endedAt) kept.add(index);
    }
  }
  const entries = all.filter(
    (entry, index) => kept.has(index) && (settledAt === null || !entry.at || entry.at <= settledAt),
  );
  const total = entries.length;
  const cursor = query.before ?? query.after;
  const index = cursor === undefined ? -1 : entries.findIndex((entry) => entry.id === cursor);
  if (cursor === undefined || index < 0) {
    const start = Math.max(0, total - query.limit);
    return {
      messages: entries.slice(start),
      start,
      total,
      ...(cursor === undefined ? {} : { restarted: true as const }),
    };
  }
  if (query.before !== undefined) {
    const start = Math.max(0, index - query.limit);
    return { messages: entries.slice(start, index), start, total };
  }
  return {
    messages: entries.slice(index + 1, index + 1 + (query.afterMax ?? query.limit)),
    start: index + 1,
    total,
  };
}
