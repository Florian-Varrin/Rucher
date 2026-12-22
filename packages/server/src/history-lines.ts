import type { AgentLine } from '@rucher/core';
import type { ReplyLine } from '@rucher/protocol';

interface Timed {
  at: string | null;
}

export interface AgentEntry {
  id: string;
  role: 'assistant';
  text: string;
  at: string;
  kind: 'agent';
  about: string;
  context: string[];
  job: number | null;
  jobTitle?: string;
  received: Received | null;
}

// What the session read about a line.
export interface Received {
  at: string;
  text: string;
}

export interface ReplyEntry {
  id: string;
  role: 'assistant';
  text: string;
  at: string;
  kind: 'reply';
  reply: ReplyLine;
  context: string[];
  received?: Received;
}

// What Carnet keeps of a conversation and the transcript does not.
export type KeptLine = (AgentLine & { received?: Received | undefined }) | ReplyEntry;

export function replyEntry(line: ReplyLine, received?: Received): ReplyEntry {
  const { id, text, at } = line;
  return {
    id,
    role: 'assistant',
    text,
    at,
    kind: 'reply',
    reply: line,
    context: [],
    ...(received ? { received } : {}),
  };
}

export interface PageEdges {
  // Entries before the page, and in all, as the harness counts them.
  start: number;
  total: number;
  count: number;
  // The time of the entry right after the page, when the page does not reach the end.
  nextAt: string | null;
  // The lines are already cut to the cursor: no lower bound from the first entry.
  cut?: boolean;
}

function entryOf(line: KeptLine): AgentEntry | ReplyEntry {
  if ('reply' in line) return line;
  return {
    id: line.id,
    role: 'assistant',
    text: line.text,
    at: line.at,
    kind: 'agent',
    about: line.agent,
    context: [],
    job: line.job,
    ...(line.jobTitle ? { jobTitle: line.jobTitle } : {}),
    received: line.received ?? null,
  };
}

/**
 * The agent lines that fall in a page's time range, each after the last entry that is not later
 * than it. The first page of a conversation also takes what happened before its first entry; one
 * that ends the conversation also takes what came after its last.
 */
export function mergeAgentLines<T extends Timed>(
  messages: readonly T[],
  lines: readonly KeptLine[],
  edges: PageEdges,
): (T | AgentEntry | ReplyEntry)[] {
  if (messages.length === 0) return edges.total === 0 ? lines.map(entryOf) : [];
  const firstAt = messages.find((message) => message.at !== null)?.at ?? null;
  const lowest = edges.cut || edges.start === 0 || firstAt === null ? '' : firstAt;
  const reachesEnd = edges.start + edges.count >= edges.total;
  const highest = reachesEnd ? null : edges.nextAt;
  const inRange = lines.filter(
    (line) => line.at >= lowest && (highest === null || line.at < highest),
  );
  const merged: (T | AgentEntry | ReplyEntry)[] = [];
  let next = 0;
  for (const message of messages) {
    if (message.at !== null) {
      while (next < inRange.length && inRange[next]!.at < message.at) {
        merged.push(entryOf(inRange[next++]!));
      }
    }
    merged.push(message);
  }
  while (next < inRange.length) merged.push(entryOf(inRange[next++]!));
  return merged;
}

export interface HistoryQueryParams {
  limit: number;
  afterMax?: number;
  before?: string;
  after?: string;
}

interface Page<T extends Timed & { id: string }> {
  messages: T[];
  start: number;
  total: number;
  restarted?: true;
}

type Reader<T extends Timed & { id: string }> = (query: HistoryQueryParams) => Promise<Page<T>>;

// The conversation entry an agent line follows: the latest one not later than it.
async function anchorOf<T extends Timed & { id: string }>(
  read: Reader<T>,
  line: KeptLine,
  chunk: number,
): Promise<string | null> {
  let before: string | undefined;
  for (;;) {
    const page = await read({ limit: chunk, ...(before === undefined ? {} : { before }) });
    for (const message of page.messages.toReversed()) {
      if (message.at !== null && message.at !== undefined && message.at <= line.at) {
        return message.id;
      }
    }
    if (page.start === 0 || page.messages.length === 0) return null;
    before = page.messages[0]!.id;
  }
}

/**
 * A page of the main's conversation with the agent lines in it. A cursor may be an agent line's
 * id: it stands for the conversation entry the line follows, and the lines move on from it.
 */
export async function mainHistory<T extends Timed & { id: string }>(
  read: Reader<T>,
  lines: readonly KeptLine[],
  query: HistoryQueryParams,
  chunk: number,
): Promise<{ page: Page<T>; messages: (T | AgentEntry | ReplyEntry)[] }> {
  const cursor = query.before ?? query.after;
  const index = cursor === undefined ? -1 : lines.findIndex((line) => line.id === cursor);
  let kept = lines;
  let cut = false;
  let effective: HistoryQueryParams = query;
  let empty = false;
  if (index >= 0) {
    const anchor = await anchorOf(read, lines[index]!, chunk);
    if (query.after !== undefined) {
      cut = true;
      kept = lines.slice(index + 1);
      const { after: _after, ...rest } = query;
      effective =
        anchor === null ? { limit: query.afterMax ?? query.limit } : { ...rest, after: anchor };
    } else {
      kept = lines.slice(0, index);
      const { before: _before, ...rest } = query;
      const next =
        anchor === null
          ? undefined
          : (await read({ limit: 1, afterMax: 1, after: anchor })).messages[0];
      empty = anchor === null;
      effective = next ? { ...rest, before: next.id } : rest;
    }
  }
  const page: Page<T> = empty
    ? { messages: [], start: 0, total: (await read({ limit: 1 })).total }
    : await read(effective);
  const last = page.messages.at(-1);
  const reachesEnd = page.start + page.messages.length >= page.total;
  const following =
    last && !reachesEnd && kept.length > 0
      ? (await read({ limit: 1, afterMax: 1, after: last.id })).messages[0]
      : undefined;
  const messages = mergeAgentLines(page.messages, kept, {
    start: page.start,
    total: page.total,
    count: page.messages.length,
    nextAt: following?.at ?? null,
    cut,
  });
  return { page, messages };
}
