import type { EventPayload, MethodResult } from '@rucher/protocol';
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

export type ThreadItem = MessageItem | ToolsItem | NoticeItem;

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

export function addUserMessage(thread: Thread, id: string, text: string): void {
  thread.items.push({ kind: 'message', id, role: 'user', text, streaming: false, reasoning: null });
}

export function addNotice(thread: Thread, id: string, text: string): void {
  thread.items.push({ kind: 'notice', id, text });
}

// History comes from the harness transcript, under other ids than the live stream: a live message
// already there is dropped from the history's tail.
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
  let keep = messages.length;
  while (keep > 0 && seen.has(`${messages[keep - 1]!.role}\n${messages[keep - 1]!.text}`)) keep--;
  thread.items = [
    ...messages.slice(0, keep).map((entry): MessageItem => ({
      kind: 'message',
      id: entry.id,
      role: entry.role,
      text: entry.text,
      streaming: false,
      reasoning: null,
    })),
    ...live,
  ];
  thread.history = 'loaded';
}

// What the messages view keeps: the text of each message.
export function visibleItems(thread: Thread): ThreadItem[] {
  if (thread.mode === 'full') return thread.items;
  return thread.items.filter(
    (item) => item.kind !== 'tools' && (item.kind !== 'message' || item.text !== ''),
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
