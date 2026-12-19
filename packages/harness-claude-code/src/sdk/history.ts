import { INJECTED_BLOCK } from '../claude-code-transcript.ts';

export interface HistoryMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  kind?: 'event';
}

// The SDK's typed SessionMessage omits these fields, which its transcript reader returns.
export interface HistoryRecord {
  type: 'user' | 'assistant' | 'system';
  uuid: string;
  message?: unknown;
  is_meta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string; name?: string; from?: string } | null;
}

const EVENT_MAX_CHARACTERS = 120;
const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;
const PEER_PREFIX = /^\s*Another Claude session sent a message:/;

export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type: 'text'; text: string } => block?.type === 'text')
    .map((block) => block.text)
    .join('');
}

function tag(text: string, name: string): string | undefined {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(text);
  return match?.[1]?.trim() || undefined;
}

function short(line: string): string {
  const flat = line.replace(/\s+/g, ' ').trim();
  return flat.length > EVENT_MAX_CHARACTERS ? `${flat.slice(0, EVENT_MAX_CHARACTERS - 1)}…` : flat;
}

function eventLabel(text: string, record: HistoryRecord): string | undefined {
  const notification = tag(text, 'task-notification');
  if (notification !== undefined) {
    const summary = tag(notification, 'summary');
    return short(summary ?? `Task ${tag(notification, 'status') ?? 'update'}`);
  }
  if (text.includes('<agent-message')) {
    const from = /<agent-message\s+from="([^"]*)"/.exec(text)?.[1];
    const name = record.origin?.name ?? from;
    return name ? `${name} reported back` : 'A subagent reported back';
  }
  const command = tag(text, 'command-name');
  if (command !== undefined) {
    const args = tag(text, 'command-args');
    return short(args ? `${command} ${args}` : command);
  }
  return undefined;
}

// A user record is the human's own text, a one-line event for what the harness sent, or nothing.
function classifyUser(record: HistoryRecord): Omit<HistoryMessage, 'id' | 'role'> | null {
  if (record.isCompactSummary) return { text: 'Conversation compacted', kind: 'event' };
  const text = textOf((record.message as { content?: unknown } | undefined)?.content);
  const origin = record.origin?.kind;
  const injected = origin !== undefined && origin !== 'human';
  const human = text.replace(INJECTED_BLOCK, '').replace(PEER_PREFIX, '').trim();
  if (!injected && INTERRUPTED.test(human)) return { text: 'Interrupted', kind: 'event' };
  if (!injected && human !== '' && record.is_meta !== true) return { text: human };
  const label = eventLabel(text, record) ?? (injected ? `Message from ${origin}` : undefined);
  return label === undefined ? null : { text: label, kind: 'event' };
}

export function historyEntry(record: HistoryRecord): HistoryMessage | null {
  if (record.type === 'system') return null;
  if (record.type === 'user') {
    const classified = classifyUser(record);
    return classified ? { id: record.uuid, role: 'user', ...classified } : null;
  }
  const text = textOf((record.message as { content?: unknown } | undefined)?.content);
  return text === '' ? null : { id: record.uuid, role: 'assistant', text };
}
