import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { CompactionRecord, SubagentTail, TranscriptUsage } from '@rucher/core';

const TAIL_BYTES = 512 * 1024;
const CHUNK_BYTES = 1024 * 1024;

interface Usage {
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function parsed(line: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(line) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function assistantUsage(
  line: string,
): { id: string; usage: Usage; model?: string | undefined } | undefined {
  const record = parsed(line);
  if (record?.type !== 'assistant') return undefined;
  const message = record.message as Record<string, unknown> | undefined;
  const usage = message?.usage as Record<string, unknown> | undefined;
  if (!usage) return undefined;
  const id =
    typeof message?.id === 'string'
      ? message.id
      : typeof record.uuid === 'string'
        ? record.uuid
        : '';
  return {
    id,
    model: typeof message?.model === 'string' ? message.model : undefined,
    usage: {
      input: count(usage.input_tokens),
      cacheRead: count(usage.cache_read_input_tokens),
      cacheCreation: count(usage.cache_creation_input_tokens),
      output: count(usage.output_tokens),
    },
  };
}

const contextOf = (usage: Usage) => usage.input + usage.cacheRead + usage.cacheCreation;

// A subagent transcript can hold tens of megabytes: it is read by chunks, never whole.
function* fileLines(path: string): Generator<string> {
  const descriptor = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    let rest = Buffer.alloc(0);
    for (;;) {
      const read = readSync(descriptor, buffer, 0, CHUNK_BYTES, null);
      if (read === 0) break;
      let data = Buffer.concat([rest, buffer.subarray(0, read)]);
      let newline = data.indexOf(10);
      while (newline !== -1) {
        yield data.subarray(0, newline).toString('utf8');
        data = data.subarray(newline + 1);
        newline = data.indexOf(10);
      }
      rest = Buffer.from(data);
    }
    if (rest.length) yield rest.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
}

// Claude Code writes one line per content block of a message, each repeating the message's usage,
// so a message counts once.
export function claudeTranscriptUsage(path: string): TranscriptUsage | undefined {
  const seen = new Set<string>();
  const total: TranscriptUsage = {
    turns: 0,
    input: 0,
    cacheRead: 0,
    cacheCreation: 0,
    output: 0,
    firstContext: 0,
    lastContext: 0,
  };
  try {
    for (const line of fileLines(path)) {
      const found = assistantUsage(line);
      if (!found) continue;
      if (found.id) {
        if (seen.has(found.id)) continue;
        seen.add(found.id);
      }
      total.turns += 1;
      total.input += found.usage.input;
      total.cacheRead += found.usage.cacheRead;
      total.cacheCreation += found.usage.cacheCreation;
      total.output += found.usage.output;
      if (total.turns === 1) total.firstContext = contextOf(found.usage);
      total.lastContext = contextOf(found.usage);
    }
  } catch {
    return undefined;
  }
  return total.turns ? total : undefined;
}

// Only the agent's own boundaries count: a transcript may carry copied ones.
function compactionRow(line: string, agentId: string): CompactionRecord | undefined {
  if (!line.includes('compact_boundary')) return undefined;
  const record = parsed(line);
  if (record?.type !== 'system' || record.subtype !== 'compact_boundary') return undefined;
  if (record.agentId !== agentId || typeof record.uuid !== 'string') return undefined;
  const metadata = (record.compactMetadata ?? {}) as Record<string, unknown>;
  const { trigger, preTokens, postTokens } = metadata;
  const at = Date.parse(String(record.timestamp));
  return {
    uuid: record.uuid,
    ...(trigger === 'manual' || trigger === 'auto' ? { trigger } : {}),
    ...(typeof preTokens === 'number' ? { preTokens } : {}),
    ...(typeof postTokens === 'number' ? { postTokens } : {}),
    ...(Number.isNaN(at) ? {} : { at: new Date(at).toISOString() }),
  };
}

// Only the tail is read: a transcript can hold megabytes.
function tailLines(path: string): string[] {
  const descriptor = openSync(path, 'r');
  try {
    const size = fstatSync(descriptor).size;
    const length = Math.min(TAIL_BYTES, size);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, size - length);
    return buffer.toString('utf8').split('\n');
  } finally {
    closeSync(descriptor);
  }
}

function compactionRows(lines: Iterable<string>, agentId: string): CompactionRecord[] {
  const found: CompactionRecord[] = [];
  for (const line of lines) {
    const compaction = compactionRow(line, agentId);
    if (compaction) found.push(compaction);
  }
  return found;
}

function contextIn(lines: string[]): number | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? '';
    const found = assistantUsage(line);
    if (found) return contextOf(found.usage);
    // What came before a compaction is no longer in the context.
    const record = line.includes('compact_boundary') ? parsed(line) : undefined;
    if (record?.type === 'system' && record.subtype === 'compact_boundary') {
      const metadata = record.compactMetadata as { postTokens?: unknown } | undefined;
      return typeof metadata?.postTokens === 'number' ? metadata.postTokens : undefined;
    }
  }
  return undefined;
}

export function claudeCompactions(path: string, agentId: string): CompactionRecord[] {
  try {
    return compactionRows(fileLines(path), agentId);
  } catch {
    return [];
  }
}

// Error messages Claude Code writes itself are not under a real model's name.
function modelIn(lines: string[]): string | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const model = assistantUsage(lines[index] ?? '')?.model;
    if (model && model !== '<synthetic>') return model;
  }
  return undefined;
}

export function claudeSubagentTail(path: string, agentId: string): SubagentTail {
  try {
    const lines = tailLines(path);
    return {
      compactions: compactionRows(lines, agentId),
      context: contextIn(lines),
      model: modelIn(lines),
    };
  } catch {
    return { compactions: [] };
  }
}

export function claudeLastContext(path: string): number | undefined {
  try {
    return contextIn(tailLines(path));
  } catch {
    return undefined;
  }
}
