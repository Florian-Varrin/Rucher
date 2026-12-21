import { launchRequestLabel } from '@rucher/core';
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
  parentUuid?: string | null;
  message?: unknown;
  is_meta?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isSidechain?: boolean;
  origin?: { kind?: string; name?: string; from?: string } | null;
}

const EVENT_MAX_CHARACTERS = 120;
const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;
const RUCHER_CONTEXT = /^<rucher-context>[\s\S]*?<\/rucher-context>\s*/;
const LAUNCH_REQUEST = /^Launch request \d+\./;
const PEER_PREFIX = /^\s*Another Claude session sent a message:/;

export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type: 'text'; text: string } => block?.type === 'text')
    .map((block) => block.text)
    .join('');
}

function imageMarkers(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'image')
    .map(() => '[image]')
    .join('\n');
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
  const content = (record.message as { content?: unknown } | undefined)?.content;
  const text = textOf(content);
  const origin = record.origin?.kind;
  const injected = origin !== undefined && origin !== 'human';
  const typed = text.replace(INJECTED_BLOCK, '').replace(PEER_PREFIX, '').trim();
  const human = injected ? typed : [typed, imageMarkers(content)].filter(Boolean).join('\n');
  if (!injected && INTERRUPTED.test(human)) return { text: 'Interrupted', kind: 'event' };
  const asked = typed.replace(RUCHER_CONTEXT, '');
  const request = !injected ? LAUNCH_REQUEST.exec(asked) : null;
  if (request)
    return {
      text: launchRequestLabel(Number(/\d+/.exec(request[0])![0]), asked.split('\n')[2] ?? ''),
      kind: 'event',
    };
  if (!injected && human !== '' && record.is_meta !== true && record.isMeta !== true)
    return { text: human };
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

// Rows other than user and assistant only carry the parent chain.
export function transcriptRecord(value: unknown): HistoryRecord | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.uuid !== 'string' || record.isSidechain === true) return null;
  const parentUuid = typeof record.parentUuid === 'string' ? record.parentUuid : null;
  if (record.type !== 'user' && record.type !== 'assistant') {
    return { type: 'system', uuid: record.uuid, parentUuid };
  }
  const mapped: HistoryRecord = {
    type: record.type,
    uuid: record.uuid,
    parentUuid,
    message: record.message,
    is_meta: record.isMeta === true || record.is_meta === true,
    isCompactSummary: record.isCompactSummary === true,
  };
  if (record.origin && typeof record.origin === 'object') {
    mapped.origin = record.origin as NonNullable<HistoryRecord['origin']>;
  }
  return mapped;
}

// The SDK drops some meta rows (peer hand-backs). Each goes back after the record its parent chain
// reaches first; one reaching none (before a compaction, on another branch) stays out.
export function withTranscriptEvents(
  sdk: HistoryRecord[],
  transcript: HistoryRecord[],
): HistoryRecord[] {
  const kept = new Set(sdk.map((record) => record.uuid));
  const parents = new Map(transcript.map((record) => [record.uuid, record.parentUuid ?? null]));
  const anchors = new Map<string, string | null>();
  function anchorOf(uuid: string): string | null {
    const path = new Set<string>();
    let current = parents.get(uuid) ?? null;
    let found: string | null = null;
    while (current !== null) {
      if (kept.has(current)) {
        found = current;
        break;
      }
      const known = anchors.get(current);
      if (known !== undefined) {
        found = known;
        break;
      }
      if (path.has(current)) break;
      path.add(current);
      current = parents.get(current) ?? null;
    }
    for (const step of path) anchors.set(step, found);
    return found;
  }
  const extras = new Map<string, HistoryRecord[]>();
  for (const record of transcript) {
    if (kept.has(record.uuid) || historyEntry(record)?.kind !== 'event') continue;
    const anchor = anchorOf(record.uuid);
    if (anchor === null) continue;
    extras.set(anchor, [...(extras.get(anchor) ?? []), record]);
  }
  if (extras.size === 0) return sdk;
  return sdk.flatMap((record) => [record, ...(extras.get(record.uuid) ?? [])]);
}
