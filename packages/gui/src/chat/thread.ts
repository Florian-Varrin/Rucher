import type { ChatImage, EventPayload, MethodResult } from '@rucher/protocol';
import type { ToolCall } from './tools.ts';

export interface Reasoning {
  text: string;
  durationMs: number | null;
}

export interface MessageItem {
  kind: 'message';
  id: string;
  role: 'user' | 'assistant';
  text: string;
  // Deltas still arriving: the final chat.message replaces the text.
  streaming: boolean;
  reasoning: Reasoning | null;
  // Only on a line the human just sent: history shows an [image] marker in the text.
  images?: ChatImage[];
}

// Consecutive calls, shown as one line.
export interface ToolsItem {
  kind: 'tools';
  id: string;
  tools: ToolCall[];
}

export interface NoticeItem {
  kind: 'notice';
  id: string;
  text: string;
}

// Lines the server gave the main without making it answer (`<rucher-context>`), shown folded.
export interface ContextItem {
  kind: 'context';
  id: string;
  lines: string[];
  via: EventPayload<'main.context'>['via'];
}

// A line the harness sent into the conversation (agent finished, slash command).
export interface EventItem {
  kind: 'event';
  id: string;
  text: string;
}

// What happened on one of the session's agents, for this client only: the main is not told.
export interface AgentItem {
  kind: 'agent';
  id: string;
  at: string;
  agent: string;
  text: string;
}

export type ThreadItem = MessageItem | ToolsItem | NoticeItem | ContextItem | EventItem | AgentItem;

// The messages-only view of the main hides reasoning and tools; an agent's thread shows them.
export type StreamMode = 'full' | 'messages';

export interface Thread {
  items: ThreadItem[];
  mode: StreamMode;
  history: 'none' | 'loading' | 'loaded';
}

export type ChatEvent =
  | ({ type: 'delta' } & EventPayload<'chat.delta'>)
  | ({ type: 'message' } & EventPayload<'chat.message'>)
  | ({ type: 'reasoning' } & EventPayload<'chat.reasoning'>)
  | ({ type: 'tool' } & EventPayload<'chat.tool'>);

export function newThread(mode: StreamMode): Thread {
  return { items: [], mode, history: 'none' };
}

function findMessage(thread: Thread, id: string): MessageItem | undefined {
  for (let index = thread.items.length - 1; index >= 0; index--) {
    const item = thread.items[index]!;
    if (item.kind === 'message' && item.id === id) return item;
  }
  return undefined;
}

function message(thread: Thread, id: string, role: 'user' | 'assistant'): MessageItem {
  const found = findMessage(thread, id);
  if (found) return found;
  const item: MessageItem = {
    kind: 'message',
    id,
    role,
    text: '',
    streaming: false,
    reasoning: null,
  };
  thread.items.push(item);
  return thread.items.at(-1) as MessageItem;
}

function findTool(thread: Thread, id: string): ToolCall | undefined {
  for (let index = thread.items.length - 1; index >= 0; index--) {
    const item = thread.items[index]!;
    if (item.kind !== 'tools') continue;
    const tool = item.tools.find((call) => call.id === id);
    if (tool) return tool;
  }
  return undefined;
}

// A result carries no input or name: the started call keeps them.
export function applyEvent(thread: Thread, event: ChatEvent): void {
  switch (event.type) {
    case 'delta': {
      const item = message(thread, event.messageId, 'assistant');
      item.text += event.text;
      item.streaming = true;
      break;
    }
    case 'message': {
      if (event.kind === 'event') {
        thread.items.push({ kind: 'event', id: event.messageId, text: event.text });
        break;
      }
      const item = message(thread, event.messageId, event.role);
      item.text = event.text;
      item.streaming = false;
      break;
    }
    case 'reasoning': {
      const item = message(thread, event.messageId, 'assistant');
      const duration = event.durationMs ?? null;
      item.reasoning = item.reasoning
        ? {
            text: `${item.reasoning.text}\n\n${event.text}`,
            durationMs:
              item.reasoning.durationMs === null && duration === null
                ? null
                : (item.reasoning.durationMs ?? 0) + (duration ?? 0),
          }
        : { text: event.text, durationMs: duration };
      break;
    }
    case 'tool': {
      const known = findTool(thread, event.id);
      if (known) {
        known.status = event.status;
        if (event.output !== undefined) known.output = event.output;
        if (event.input !== null && event.input !== undefined) known.input = event.input;
        if (event.name) known.name = event.name;
        break;
      }
      const call: ToolCall = {
        id: event.id,
        name: event.name,
        input: event.input,
        status: event.status,
        ...(event.output === undefined ? {} : { output: event.output }),
      };
      const last = thread.items.at(-1);
      if (last?.kind === 'tools') last.tools.push(call);
      else thread.items.push({ kind: 'tools', id: `tools-${event.id}`, tools: [call] });
      break;
    }
  }
}

// The turn ended: what was still streaming is final, and calls never answered stay as they were.
export function endTurn(thread: Thread): void {
  for (const item of thread.items) {
    if (item.kind === 'message') item.streaming = false;
  }
}

export function removeItem(thread: Thread, id: string): void {
  thread.items = thread.items.filter((item) => item.id !== id);
}

export function addUserMessage(
  thread: Thread,
  id: string,
  text: string,
  images: ChatImage[] = [],
): void {
  thread.items.push({
    kind: 'message',
    id,
    role: 'user',
    text,
    streaming: false,
    reasoning: null,
    ...(images.length > 0 ? { images } : {}),
  });
}

export function addAgentLine(
  thread: Thread,
  id: string,
  at: string,
  agent: string,
  text: string,
): void {
  thread.items.push({ kind: 'agent', id, at, agent, text });
}

export function addNotice(thread: Thread, id: string, text: string): void {
  thread.items.push({ kind: 'notice', id, text });
}

// Delivered with the human's message, the lines go before the message this client just sent.
export function addContext(
  thread: Thread,
  id: string,
  lines: string[],
  via: ContextItem['via'],
): void {
  const item: ContextItem = { kind: 'context', id, lines, via };
  const last = thread.items.at(-1);
  if (via === 'prompt' && last?.kind === 'message' && last.role === 'user') {
    thread.items.splice(-1, 0, item);
  } else thread.items.push(item);
}

const CONTEXT_BLOCK = /^<rucher-context>\n([\s\S]*?)\n<\/rucher-context>(?:\n\n)?/;

// A message to the main the server prefixed with its queued lines.
export function splitContext(text: string): { lines: string[]; text: string } | null {
  const match = CONTEXT_BLOCK.exec(text);
  if (!match) return null;
  return { lines: match[1]!.split('\n'), text: text.slice(match[0].length) };
}

// Each entry's items, keyed by role and text as the live stream shows them.
function historyItems(
  messages: MethodResult<'chat.history'>['messages'],
): { key: string; at: string | null; items: ThreadItem[] }[] {
  return messages
    .filter((entry) => entry.text !== '')
    .map((entry) => {
      const split =
        entry.role === 'user' && entry.kind !== 'event' ? splitContext(entry.text) : null;
      const text = split ? split.text : entry.text;
      const key = `${entry.role}\n${text}`;
      if (entry.kind === 'event') {
        return { key, at: entry.at, items: [{ kind: 'event', id: entry.id, text }] };
      }
      return {
        key,
        at: entry.at,
        items: [
          ...(split
            ? [
                {
                  kind: 'context',
                  id: `context-${entry.id}`,
                  lines: split.lines,
                  via: 'prompt',
                } as const,
              ]
            : []),
          {
            kind: 'message',
            id: entry.id,
            role: entry.role,
            text,
            streaming: false,
            reasoning: null,
          },
        ],
      };
    });
}

// History comes from the harness transcript, under other ids than the live stream: a live message
// already there is dropped from the history's tail. The agent lines logged before any live line go
// between the history entries by time.
export function loadHistory(
  thread: Thread,
  messages: MethodResult<'chat.history'>['messages'],
): void {
  const live = thread.items;
  const seen = new Set(
    live
      .filter((item): item is MessageItem => item.kind === 'message')
      .map((item) => `${item.role}\n${item.text}`),
  );
  const entries = historyItems(messages);
  let keep = entries.length;
  while (keep > 0 && seen.has(entries[keep - 1]!.key)) keep--;
  const lead = live.findIndex((item) => item.kind !== 'agent');
  const early = (lead < 0 ? live : live.slice(0, lead)) as AgentItem[];
  const items: ThreadItem[] = [];
  let next = 0;
  for (const entry of entries.slice(0, keep)) {
    while (next < early.length && entry.at !== null && early[next]!.at < entry.at) {
      items.push(early[next++]!);
    }
    items.push(...entry.items);
  }
  thread.items = [...items, ...live.slice(next)];
  thread.history = 'loaded';
}

// Events that land in the transcript after the first history load (agent finished, slash command).
export function appendHistoryEvents(
  thread: Thread,
  messages: MethodResult<'chat.history'>['messages'],
): void {
  const seen = new Set(thread.items.map((item) => item.id));
  for (const entry of messages) {
    if (entry.kind !== 'event' || seen.has(entry.id)) continue;
    thread.items.push({ kind: 'event', id: entry.id, text: entry.text });
    seen.add(entry.id);
  }
}

// A transcript read again: only the entries not shown yet are added.
export function appendHistory(
  thread: Thread,
  messages: MethodResult<'chat.history'>['messages'],
): void {
  const known = new Set(thread.items.map((item) => item.id));
  const added = historyItems(messages)
    .flatMap((entry) => entry.items)
    .filter((item) => !known.has(item.id));
  if (added.length > 0) thread.items.push(...added);
}

// What the messages view keeps: the text of each message.
export function visibleItems(thread: Thread): ThreadItem[] {
  if (thread.mode === 'full') return thread.items;
  return thread.items.filter(
    (item) =>
      item.kind !== 'tools' &&
      item.kind !== 'event' &&
      (item.kind !== 'message' || item.text !== '' || (item.images?.length ?? 0) > 0),
  );
}

export function runningTool(thread: Thread): ToolCall | undefined {
  for (let index = thread.items.length - 1; index >= 0; index--) {
    const item = thread.items[index]!;
    if (item.kind !== 'tools') continue;
    return item.tools.findLast((call) => call.status === 'started');
  }
  return undefined;
}

export function formatDuration(durationMs: number | null): string | null {
  if (durationMs === null) return null;
  if (durationMs < 1000) return '< 1 s';
  const seconds = Math.round(durationMs / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}
