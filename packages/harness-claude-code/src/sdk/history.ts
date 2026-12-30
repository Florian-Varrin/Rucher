import { compactedLabel, type Compaction, launchRequestLabel, wakeLabel } from '@rucher/core';
import type { ToolAct, ToolCategory } from '@rucher/protocol';
import { INJECTED_BLOCK, unmarkedImages, withoutImageLabels } from '../claude-code-transcript.ts';
import { describeTool } from './tool-line.ts';
import { messageIdOf } from './wire-uuid.ts';

export interface HistoryMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  kind?: 'event';
  // The lines the server gave the main with this message, out of their tag.
  context: string[];
  // On the event of a session woken up: what it read.
  received?: { at: string; text: string };
  // When the transcript recorded it, ISO.
  at?: string;
  // The message's id as the live stream gave it.
  ref?: string;
  reasoning?: string;
  reasoningMs?: number;
  tools?: HistoryTool[];
}

export interface HistoryTool {
  id: string;
  name: string;
  line: string;
  category: ToolCategory;
  target?: string;
  act?: ToolAct;
  args?: string;
  raw: unknown;
  status: 'started' | 'done' | 'failed';
  output?: unknown;
  error?: string;
}

export interface HistoryPage {
  messages: HistoryMessage[];
  start: number;
  total: number;
  restarted?: true;
}

export interface HistoryQuery {
  limit: number;
  // The most entries an `after` page returns; the limit when absent.
  afterMax?: number;
  before?: string;
  after?: string;
}

// What a record's entry needs from the rest of the transcript.
export interface EntryContext {
  results: Map<string, { failed: boolean; output: unknown; error?: string }>;
  thinkingMs: Map<string, number>;
  // By the summary's uuid: the boundary it follows, when that says what was compacted.
  compactions: Map<string, { id: string; compaction: Compaction }>;
}

// The SDK's typed SessionMessage omits these fields, which its transcript reader returns.
export interface HistoryRecord {
  type: 'user' | 'assistant' | 'system';
  uuid: string;
  // The uuid it was sent under, for a message read during a turn: its own row has another.
  sourceUuid?: string;
  timestamp?: string;
  parentUuid?: string | null;
  logicalParentUuid?: string | null;
  subtype?: string;
  compaction?: Compaction;
  thinkingDurationMs?: number;
  message?: unknown;
  is_meta?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isSidechain?: boolean;
  origin?: { kind?: string; name?: string; from?: string } | null;
}

const EVENT_MAX_CHARACTERS = 120;
const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;
const RUCHER_CONTEXT = /^<rucher-context>\n?([\s\S]*?)\n?<\/rucher-context>\s*/;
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

// A line for each image the text has no mark for.
function imageMarkers(content: unknown, text: string): string {
  return Array<string>(unmarkedImages(content, text)).fill('[image]').join('\n');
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

// The human's own command, as typed: Claude Code records its name and its arguments apart.
function typedCommand(text: string): string | undefined {
  // A record of its own: a message that quotes these tags is not one.
  if (!/^\s*<command-(?:name|message)>/.test(text)) return undefined;
  const name = tag(text, 'command-name');
  // Rucher compacts through its own action, never through a message.
  if (!name?.startsWith('/') || name === '/compact') return undefined;
  const args = /<command-args>([\s\S]*)<\/command-args>/.exec(text)?.[1];
  return args ? `${name} ${args}` : name;
}

// A user record is the human's own text, a one-line event for what the harness sent, or nothing.
function classifyUser(record: HistoryRecord): Omit<HistoryMessage, 'id' | 'role'> | null {
  if (record.isCompactSummary) {
    return { text: 'Chat context summarized', kind: 'event', context: [] };
  }
  const content = (record.message as { content?: unknown } | undefined)?.content;
  const text = textOf(withoutImageLabels(content));
  const origin = record.origin?.kind;
  const injected = origin !== undefined && origin !== 'human';
  const typed = text.replace(INJECTED_BLOCK, '').replace(PEER_PREFIX, '').trim();
  const human = injected
    ? typed
    : [typed, imageMarkers(content, typed.replace(RUCHER_CONTEXT, ''))].filter(Boolean).join('\n');
  if (!injected && INTERRUPTED.test(human)) {
    return { text: 'Interrupted', kind: 'event', context: [] };
  }
  if (!injected && record.is_meta !== true && record.isMeta !== true) {
    const command = typedCommand(text);
    if (command !== undefined) return { text: command, context: [] };
  }
  const asked = typed.replace(RUCHER_CONTEXT, '');
  const wake = !injected ? wakeLabel(asked) : undefined;
  if (wake !== undefined) {
    const context = RUCHER_CONTEXT.exec(typed);
    return {
      text: wake,
      kind: 'event',
      context: context ? context[1]!.split('\n') : [],
      received: { at: record.timestamp ?? '', text: asked },
    };
  }
  const request = !injected ? LAUNCH_REQUEST.exec(asked) : null;
  if (request)
    return {
      text: launchRequestLabel(Number(/\d+/.exec(request[0])![0]), asked.split('\n')[2] ?? ''),
      kind: 'event',
      context: [],
    };
  if (!injected && human !== '' && record.is_meta !== true && record.isMeta !== true) {
    const context = RUCHER_CONTEXT.exec(human);
    return {
      text: context ? human.slice(context[0].length) : human,
      context: context ? context[1]!.split('\n') : [],
    };
  }
  const label = eventLabel(text, record) ?? (injected ? `Message from ${origin}` : undefined);
  return label === undefined ? null : { text: label, kind: 'event', context: [] };
}

function blocksOf(record: HistoryRecord): Record<string, unknown>[] {
  const content = (record.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content)
    ? content.filter((block) => block && typeof block === 'object')
    : [];
}

export function entryContext(
  records: HistoryRecord[],
  transcript: HistoryRecord[] = records,
): EntryContext {
  const results: EntryContext['results'] = new Map();
  for (const record of records) {
    if (record.type !== 'user') continue;
    for (const block of blocksOf(record)) {
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const failed = block.is_error === true;
      const error = failed ? textOf(block.content) : '';
      results.set(block.tool_use_id, {
        failed,
        output: block.content,
        ...(error === '' ? {} : { error }),
      });
    }
  }
  const thinkingMs: EntryContext['thinkingMs'] = new Map();
  for (const record of transcript) {
    if (record.thinkingDurationMs !== undefined)
      thinkingMs.set(record.uuid, record.thinkingDurationMs);
  }
  const compactions: EntryContext['compactions'] = new Map();
  const boundaries = new Map<string, Compaction>();
  for (const { uuid, parentUuid, compaction, isCompactSummary } of transcript) {
    if (compaction) boundaries.set(uuid, compaction);
    const known = isCompactSummary && parentUuid ? boundaries.get(parentUuid) : undefined;
    if (known) compactions.set(uuid, { id: parentUuid!, compaction: known });
  }
  return { results, thinkingMs, compactions };
}

// Claude Code writes it to close a cut turn when it resumes; its other synthetic entries carry errors.
const RESUME_FILLER = 'No response requested.';

function assistantEntry(record: HistoryRecord, context?: EntryContext): HistoryMessage | null {
  const blocks = blocksOf(record);
  const message = record.message as
    | { id?: unknown; content?: unknown; model?: unknown }
    | undefined;
  const text = textOf(message?.content);
  if (message?.model === '<synthetic>' && text.trim() === RESUME_FILLER) return null;
  const reasoning = blocks
    .flatMap((block) =>
      block.type === 'thinking' && typeof block.thinking === 'string' ? [block.thinking] : [],
    )
    .join('\n\n')
    .trim();
  const tools: HistoryTool[] = blocks.flatMap((block) => {
    if (block.type !== 'tool_use' || typeof block.id !== 'string') return [];
    const result = context?.results.get(block.id);
    const name = typeof block.name === 'string' ? block.name : 'tool';
    return [
      {
        id: block.id,
        name,
        ...describeTool(name, block.input),
        raw: block.input,
        status: result === undefined ? 'started' : result.failed ? 'failed' : 'done',
        ...(result === undefined ? {} : { output: result.output }),
        ...(result?.error === undefined ? {} : { error: result.error }),
      } satisfies HistoryTool,
    ];
  });
  if (text === '' && reasoning === '' && tools.length === 0) return null;
  const entry: HistoryMessage = { id: record.uuid, role: 'assistant', text, context: [] };
  if (reasoning !== '') {
    entry.reasoning = reasoning;
    const duration = context?.thinkingMs.get(record.uuid);
    if (duration !== undefined) entry.reasoningMs = duration;
  }
  if (typeof message?.id === 'string') entry.ref = message.id;
  if (tools.length > 0) entry.tools = tools;
  return entry;
}

function userEntry(record: HistoryRecord, context?: EntryContext): HistoryMessage | null {
  const compacted = context?.compactions.get(record.uuid);
  if (compacted) {
    const text = compactedLabel(compacted.compaction);
    return { id: compacted.id, role: 'user', text, kind: 'event', context: [] };
  }
  const classified = classifyUser(record);
  return classified
    ? { id: messageIdOf(record.sourceUuid ?? record.uuid), role: 'user', ...classified }
    : null;
}

export function historyEntry(record: HistoryRecord, context?: EntryContext): HistoryMessage | null {
  if (record.type === 'system') return null;
  const entry =
    record.type === 'user' ? userEntry(record, context) : assistantEntry(record, context);
  return entry && record.timestamp ? { ...entry, at: record.timestamp } : entry;
}

export function historyEntries(
  records: HistoryRecord[],
  transcript: HistoryRecord[] = records,
): HistoryMessage[] {
  const context = entryContext(records, transcript);
  return records.flatMap((record) => historyEntry(record, context) ?? []);
}

// A message read during a turn is no user row: Claude Code records it as an attachment.
function readMidTurn(record: Record<string, unknown>): Partial<HistoryRecord> | null {
  const attachment = record.attachment as Record<string, unknown> | undefined;
  if (attachment?.type !== 'queued_command' || attachment.commandMode !== 'prompt') return null;
  return {
    ...(typeof attachment.source_uuid === 'string' ? { sourceUuid: attachment.source_uuid } : {}),
    message: { role: 'user', content: attachment.prompt },
    is_meta: attachment.isMeta === true,
    ...(attachment.origin && typeof attachment.origin === 'object'
      ? { origin: attachment.origin as NonNullable<HistoryRecord['origin']> }
      : {}),
  };
}

function compactionOf(metadata: unknown): Compaction | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const { trigger, preTokens, postTokens } = metadata as Record<string, unknown>;
  if (trigger !== 'manual' && trigger !== 'auto') return null;
  return {
    trigger,
    ...(typeof preTokens === 'number' ? { preTokens } : {}),
    ...(typeof postTokens === 'number' ? { postTokens } : {}),
  };
}

// Rows other than user and assistant only carry the parent chain.
export function transcriptRecord(value: unknown): HistoryRecord | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.uuid !== 'string' || record.isSidechain === true) return null;
  const parentUuid = typeof record.parentUuid === 'string' ? record.parentUuid : null;
  const duration =
    typeof record.thinkingDurationMs === 'number'
      ? { thinkingDurationMs: Math.round(record.thinkingDurationMs) }
      : {};
  const timestamp = typeof record.timestamp === 'string' ? { timestamp: record.timestamp } : {};
  const midTurn = readMidTurn(record);
  if (midTurn) return { type: 'user', uuid: record.uuid, parentUuid, ...timestamp, ...midTurn };
  if (record.type !== 'user' && record.type !== 'assistant') {
    const compaction =
      record.subtype === 'compact_boundary' ? compactionOf(record.compactMetadata) : null;
    return {
      type: 'system',
      uuid: record.uuid,
      parentUuid,
      ...(typeof record.logicalParentUuid === 'string'
        ? { logicalParentUuid: record.logicalParentUuid }
        : {}),
      ...(typeof record.subtype === 'string' ? { subtype: record.subtype } : {}),
      ...(compaction ? { compaction } : {}),
    };
  }
  const mapped: HistoryRecord = {
    type: record.type,
    uuid: record.uuid,
    parentUuid,
    ...duration,
    ...timestamp,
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
  // The SDK gives a message read during a turn under the uuid it was sent with.
  const aliases = new Map(
    transcript.flatMap(({ uuid, sourceUuid }) =>
      sourceUuid !== undefined && kept.has(sourceUuid) ? [[uuid, sourceUuid] as const] : [],
    ),
  );
  const parents = new Map(transcript.map((record) => [record.uuid, record.parentUuid ?? null]));
  const anchors = new Map<string, string | null>();
  function anchorOf(uuid: string): string | null {
    const path = new Set<string>();
    let current = parents.get(uuid) ?? null;
    let found: string | null = null;
    while (current !== null) {
      const shown = aliases.get(current) ?? current;
      if (kept.has(shown)) {
        found = shown;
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
    if (kept.has(record.uuid) || aliases.has(record.uuid)) continue;
    if (historyEntry(record)?.kind !== 'event' && record.sourceUuid === undefined) continue;
    const anchor = anchorOf(record.uuid);
    if (anchor === null) continue;
    extras.set(anchor, [...(extras.get(anchor) ?? []), record]);
  }
  if (extras.size === 0) return sdk;
  return sdk.flatMap((record) => [record, ...(extras.get(record.uuid) ?? [])]);
}

// The records before the last compaction, oldest first. The SDK reader stops at that boundary, whose
// parent link is null: the chain goes on through its logical parent.
export function olderSegments(records: HistoryRecord[]): HistoryRecord[] {
  const boundary = records.findLast((record) => record.subtype === 'compact_boundary');
  if (!boundary) return [];
  const byId = new Map(records.map((record) => [record.uuid, record]));
  const chain: HistoryRecord[] = [];
  const seen = new Set<string>();
  let next = boundary.logicalParentUuid ?? null;
  while (next !== null && !seen.has(next)) {
    const record = byId.get(next);
    if (!record) break;
    seen.add(next);
    chain.push(record);
    next =
      record.parentUuid ??
      (record.subtype === 'compact_boundary' ? (record.logicalParentUuid ?? null) : null);
  }
  return chain.reverse();
}

export function pageOf(entries: HistoryMessage[], query: HistoryQuery): HistoryPage {
  const total = entries.length;
  const newest = (restarted?: true): HistoryPage => {
    const start = Math.max(0, total - query.limit);
    return { messages: entries.slice(start), start, total, ...(restarted ? { restarted } : {}) };
  };
  const cursor = query.before ?? query.after;
  if (cursor === undefined) return newest();
  const index = entries.findIndex((entry) => entry.id === cursor);
  if (index < 0) return newest(true);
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
